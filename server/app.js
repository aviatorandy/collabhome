import express from 'express';
import { createDemoBoard } from './demo.js';
import { extractListing, htmlToParts, sourceFromUrl, printedPage } from './extract.js';
import { fetchPage, FetchError } from './fetcher.js';
import { MAX_PHOTOS, ROLES } from './db.js';
import { findDupes } from '../public/dedupe.js';
import { geocode as geocodeAddress, geoQuery } from './geo.js';
import { sendLoginEmail, mailConfigured, sendFeedbackAlert } from './mail.js';

// `getStore` returns a Promise<Store>; created lazily so a serverless cold
// start only connects when a request needs the database.
export function createApp({ getStore, fetcher = fetchPage, geocoder = geocodeAddress, feedbackAlert = sendFeedbackAlert }) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  const MAX_PHOTO = 4 * 1024 * 1024; // Vercel caps request bodies at 4.5 MB; the browser shrinks photos first.

  app.use('/api', async (req, res, next) => {
    try {
      req.store = await getStore();
      next();
    } catch (e) {
      console.error(e);
      res.status(503).json({ error: e.userMessage || 'Database is not reachable right now. Try again in a moment.' });
    }
  });

  // Signed-in people carry a session cookie; their account name is their name everywhere.
  const COOKIE = 'ap_session';
  const cookieOf = (req) => (req.get('cookie') || '').split(/;\s*/).map((c) => c.split('=')).find(([k]) => k === COOKIE)?.[1] || '';
  const isHttps = (req) => req.secure || req.get('x-forwarded-proto') === 'https';
  const setCookie = (req, res, value, maxAge) => res.append('set-cookie',
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`);
  app.use('/api', async (req, _res, next) => {
    try { req.account = await req.store.userForSession(cookieOf(req)); } catch { req.account = null; }
    next();
  });
  const baseUrl = (req) => `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;

  const headerUser = (req) => { try { return decodeURIComponent(req.get('x-user') || ''); } catch { return ''; } };
  const userOf = (req) => (req.account?.name || String(req.body?.user || headerUser(req)).trim()).slice(0, 40);

  // Boards without an owner work like before: anyone with the link can edit.
  // Once someone owns a board, only its owner and editors can change it.
  const accessFor = async (req, boardId) => {
    if (!(await req.store.hasOwner(boardId))) return { owned: false, role: 'editor' };
    const m = req.account ? await req.store.memberForUser(boardId, req.account.id) : null;
    return { owned: true, role: m?.role || null };
  };
  const denyEdit = (req, res, a) => res.status(403).json({
    error: !req.account ? 'Sign in to make changes on this board.'
      : a.role === 'viewer' ? 'You have view-only access to this board. Ask the owner to let you edit.'
        : 'Ask the owner for an invite link to edit this board.',
    needLogin: !req.account, viewOnly: true,
  });
  const canEdit = (boardOf) => async (req, res, next) => {
    const a = await accessFor(req, boardOf(req));
    if (a.role !== 'owner' && a.role !== 'editor') return denyEdit(req, res, a);
    if (a.owned && !req.account.name) return res.status(400).json({ error: 'Pick a display name first.', needName: true });
    next();
  };
  const editBoard = canEdit((req) => req.board.id);
  const editListing = canEdit((req) => req.listing.board_id);
  const ownerOnly = async (req, res, next) => {
    const a = await accessFor(req, req.board.id);
    if (!a.owned || a.role !== 'owner') return res.status(403).json({ error: 'Only the board owner can do that.' });
    next();
  };
  const joinBoardAs = (req, boardId) => (req.account?.name ? req.store.joinAs(boardId, req.account) : req.store.joinBoard(boardId, userOf(req)));
  const needAccount = (req, res, next) => {
    if (!req.account) return res.status(401).json({ error: 'Sign in first.', needLogin: true });
    if (!req.account.name) return res.status(400).json({ error: 'Pick a display name first.', needName: true });
    next();
  };

  // ----- sign in -----
  const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,}$/i;
  app.post('/api/auth/start', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) return res.status(400).json({ error: 'That email doesn’t look right.' });
    if (!mailConfigured() && process.env.VERCEL) return res.status(503).json({ error: 'Email sign-in isn’t set up yet.' });
    const login = await req.store.createLogin(email);
    if (!login) return res.status(429).json({ error: 'Too many sign-in emails. Try again in an hour.' });
    const next = /^\/[^/]/.test(String(req.body?.next || '')) ? String(req.body.next) : '/';
    const link = `${baseUrl(req)}/login?t=${login.token}&next=${encodeURIComponent(next)}`;
    try { await sendLoginEmail({ to: email, link, code: login.code }); } catch (e) {
      console.error(e);
      return res.status(502).json({ error: 'Couldn’t send the email. Try again in a minute.' });
    }
    res.json({ ok: true, ...(mailConfigured() || process.env.VERCEL ? {} : { dev: login }) });
  });
  app.post('/api/auth/verify', async (req, res) => {
    const email = await req.store.useLogin({ token: req.body?.token, email: String(req.body?.email || '').trim().toLowerCase(), code: String(req.body?.code || '').replace(/\D/g, '') });
    if (!email) return res.status(400).json({ error: 'That code or link is wrong or expired. Send a new one.' });
    const user = await req.store.userByEmail(email);
    setCookie(req, res, await req.store.createSession(user.id), 60 * 60 * 24 * 180);
    res.json({ user });
  });
  app.post('/api/auth/logout', async (req, res) => {
    if (cookieOf(req)) await req.store.endSession(cookieOf(req));
    setCookie(req, res, '', 0);
    res.status(204).end();
  });
  app.get('/api/me', async (req, res) => {
    res.set('cache-control', 'no-store');
    const signIn = mailConfigured() || !process.env.VERCEL;
    if (!req.account) return res.json({ user: null, boards: [], signIn });
    res.json({ user: req.account, boards: await req.store.boardsForUser(req.account.id), signIn });
  });
  app.patch('/api/me', async (req, res) => {
    if (!req.account) return res.status(401).json({ error: 'Sign in first.', needLogin: true });
    const name = String(req.body?.name || '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ error: 'Pick a name.' });
    try { res.json({ user: await req.store.renameUser(req.account, name) }); } catch (e) {
      if (e.status) return res.status(e.status).json({ error: e.message });
      throw e;
    }
  });
  const needUser = (req, res, next) => {
    req.user = userOf(req);
    if (!req.user) return res.status(400).json({ error: 'Pick a display name first.' });
    next();
  };
  const loadBoard = async (req, res, next) => {
    req.board = await req.store.getBoardRow(req.params.boardId);
    if (!req.board) return res.status(404).json({ error: 'Board not found' });
    next();
  };
  const loadListing = async (req, res, next) => {
    req.listing = await req.store.getListing(Number(req.params.listingId));
    if (!req.listing) return res.status(404).json({ error: 'Listing not found' });
    next();
  };
  // Every change bumps the board version; open tabs poll it and refetch.
  const changed = (req, boardId) => req.store.bump(boardId);

  app.post('/api/boards', async (req, res) => {
    const board = await req.store.createBoard(req.body?.name);
    if (req.account?.name) { await req.store.joinAs(board.id, req.account, 'owner'); await req.store.inviteToken(board.id); }
    else if (userOf(req)) await req.store.joinBoard(board.id, userOf(req));
    res.status(201).json(board);
  });

  app.post('/api/demo', async (req, res) => {
    const base = `${req.get('x-forwarded-proto') || req.protocol}://${req.get('host')}`;
    const board = await createDemoBoard(req.store, base, userOf(req));
    res.status(201).json(board);
  });

  app.get('/api/boards/:boardId', async (req, res) => {
    const state = await req.store.getBoardState(req.params.boardId);
    if (!state) return res.status(404).json({ error: 'Board not found' });
    const a = await accessFor(req, state.board.id);
    const rows = await req.store.memberRows(state.board.id);
    const { invite_token: invite, ...board } = state.board;
    state.board = board;
    state.access = {
      owned: a.owned, role: a.role,
      invite: a.owned && (a.role === 'owner' || a.role === 'editor') ? invite : null,
      people: rows.map((m) => ({ name: m.name, role: m.role, signedIn: !!m.user_id, me: !!req.account && m.user_id === req.account.id })),
    };
    res.set('cache-control', 'no-store').json(state);
  });

  app.get('/api/boards/:boardId/version', async (req, res) => {
    const v = await req.store.getVersion(req.params.boardId);
    if (v == null) return res.status(404).json({ error: 'Board not found' });
    res.set('cache-control', 'no-store').json({ version: v, build: process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || 'dev' });
  });

  app.patch('/api/boards/:boardId', loadBoard, editBoard, async (req, res) => {
    await req.store.updateBoard(req.board.id, { name: req.body?.name, criteria: req.body?.criteria, fields: req.body?.fields, docs: req.body?.docs });
    await changed(req, req.board.id);
    res.json(await req.store.getBoardRow(req.board.id));
  });

  // Feedback from the 💬 button. Readable only with the FEEDBACK_KEY.
  app.post('/api/feedback', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Write something first' });
    await req.store.addFeedback({ boardId: req.body?.boardId, user: userOf(req), page: req.body?.page, text });
    // Email the owner so feedback doesn't sit unseen. Never fail the post over it.
    try {
      const key = process.env.FEEDBACK_KEY;
      await feedbackAlert({ text: text.slice(0, 4000), user: userOf(req), page: req.body?.page, viewLink: key ? `${baseUrl(req)}/feedback#key=${key}` : null });
    } catch (e) { console.error('feedback alert failed', e.message); }
    res.status(201).json({ ok: true });
  });
  app.get('/api/feedback', async (req, res) => {
    const key = process.env.FEEDBACK_KEY;
    if (!key || req.query.key !== key) return res.status(404).json({ error: 'Not found' });
    res.set('cache-control', 'no-store').json(await req.store.listFeedback());
  });

  // Join a board. Owned boards need you to be invited (invite token) or already a member.
  app.post('/api/boards/:boardId/members', loadBoard, needUser, async (req, res) => {
    const a = await accessFor(req, req.board.id);
    if (a.owned) {
      if (!req.account) return res.status(401).json({ error: 'Sign in to join this board.', needLogin: true });
      if (!req.account.name) return res.status(400).json({ error: 'Pick a display name first.', needName: true });
      if (!a.role) {
        if (!req.body?.invite || req.body.invite !== req.board.invite_token) return res.status(403).json({ error: 'This invite link is old or wrong. Ask the owner for a new one.' });
        await req.store.joinAs(req.board.id, req.account, 'editor');
      }
    } else await joinBoardAs(req, req.board.id);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  // The first signed-in person to protect an open board becomes its owner.
  app.post('/api/boards/:boardId/claim', loadBoard, needAccount, async (req, res) => {
    if (await req.store.hasOwner(req.board.id)) return res.status(409).json({ error: 'This board already has an owner.' });
    await req.store.joinAs(req.board.id, req.account, 'owner');
    await req.store.setRole(req.board.id, req.account.name, 'owner');
    await req.store.inviteToken(req.board.id);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  app.patch('/api/boards/:boardId/members/:name', loadBoard, ownerOnly, async (req, res) => {
    const role = req.body?.role;
    if (!ROLES.includes(role)) return res.status(400).json({ error: 'role must be owner, editor or viewer' });
    const rows = await req.store.memberRows(req.board.id);
    const target = rows.find((m) => m.name === req.params.name);
    if (!target) return res.status(404).json({ error: 'Not on this board' });
    if (target.user_id === req.account.id) return res.status(400).json({ error: 'Make someone else the owner first.' });
    if (role === 'owner' && !target.user_id) return res.status(400).json({ error: `${target.name} needs to sign in before they can own the board.` });
    await req.store.setRole(req.board.id, target.name, role);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  app.post('/api/boards/:boardId/invite', loadBoard, ownerOnly, async (req, res) => {
    res.json({ invite: await req.store.inviteToken(req.board.id, { reset: true }) });
  });

  // Remove someone (owner), or leave a board yourself.
  app.delete('/api/boards/:boardId/members/:name', loadBoard, async (req, res) => {
    const a = await accessFor(req, req.board.id);
    if (a.owned) {
      const self = req.account && req.account.name === req.params.name;
      if (a.role !== 'owner' && !self) return res.status(403).json({ error: 'Only the board owner can remove people.' });
      if (self && a.role === 'owner') return res.status(400).json({ error: 'Make someone else the owner before you leave.' });
    }
    await req.store.leaveBoard(req.board.id, req.params.name);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  // Map pins: look up a few places that don't have one yet. The map view calls
  // this until nothing is left (Nominatim allows about one request a second).
  app.post('/api/boards/:boardId/geocode', loadBoard, async (req, res) => {
    const todo = (await req.store.q(`SELECT id, address, title, neighborhood FROM listings
      WHERE board_id = $1 AND geo_q IS NULL AND status <> 'archived' ORDER BY id LIMIT 4`, [req.board.id]));
    let found = 0;
    for (const [i, l] of todo.entries()) {
      const q = geoQuery(l);
      if (i && q) await new Promise((r) => setTimeout(r, 1100));
      const pos = q ? await geocoder(q) : null;
      if (pos) found++;
      await req.store.setGeo(l.id, q || '', pos);
    }
    if (todo.length) await changed(req, req.board.id);
    const left = await req.store.one(`SELECT count(*)::int AS n FROM listings WHERE board_id = $1 AND geo_q IS NULL AND status <> 'archived'`, [req.board.id]);
    res.json({ looked_up: todo.length, found, remaining: left.n });
  });

  // Manual add (e.g. by address): goes straight on the board.
  app.post('/api/boards/:boardId/listings', loadBoard, editBoard, needUser, async (req, res) => {
    const data = { ...req.body };
    if (data.url && !data.source) data.source = sourceFromUrl(data.url);
    const listing = await req.store.createListing(req.board.id, data, { addedBy: req.user, status: 'approved' });
    await changed(req, req.board.id);
    res.status(201).json(listing);
  });

  // Import: autofill from a URL, a bookmarklet capture, or pasted text/HTML.
  // Always creates a *pending* listing that a person must review and approve.
  app.post('/api/boards/:boardId/import', loadBoard, editBoard, needUser, async (req, res) => {
    const { url, capture, pasted } = req.body || {};
    let parts;
    let note;
    try {
      if (capture && typeof capture === 'object') {
        parts = {
          url: capture.url, title: capture.title, meta: capture.meta || {},
          jsonld: Array.isArray(capture.jsonld) ? capture.jsonld.slice(0, 20) : [],
          text: String(capture.text || ''), images: Array.isArray(capture.images) ? capture.images : [],
        };
        note = 'Captured from your browser with the bookmarklet.';
      } else if (pasted) {
        const s = String(pasted);
        const printed = /<\/?[a-z][\s\S]*>/i.test(s.slice(0, 5000)) ? null : printedPage(s);
        parts = printed ? { url: url || printed.url, title: printed.title, text: printed.text }
          : /<\/?[a-z][\s\S]*>/i.test(s.slice(0, 5000)) ? htmlToParts(s, url || null) : { url: url || null, text: s };
        note = req.body.from === 'pdf' ? 'Read from the PDF you added.' : 'Parsed from pasted page content.';
      } else if (url) {
        const { html, finalUrl } = await fetcher(String(url).trim());
        parts = htmlToParts(html, finalUrl);
        note = `Fetched from ${new URL(finalUrl).hostname}.`;
      } else {
        return res.status(400).json({ error: 'Send a url, a capture, or pasted content.' });
      }
    } catch (e) {
      if (e instanceof FetchError) return res.status(422).json({ error: e.message, blocked: e.blocked });
      throw e;
    }
    const { fields, autofilled } = extractListing(parts);
    if (url && !fields.url && /^https?:/i.test(url)) { fields.url = url; fields.source = sourceFromUrl(url); }
    if (!autofilled.length) note = `${note} We could not find any listing details, so fill them in below.`;
    // Same link, or same address and unit, already on the board: don't make a copy.
    const existing = await req.store.q('SELECT id, url, address, title, unit, status FROM listings WHERE board_id = $1', [req.board.id]);
    const same = findDupes(fields, existing, { exceptId: null }).same;
    if (same) return res.json({ duplicate: true, existing: same });
    const listing = await req.store.createListing(req.board.id, fields, { status: 'pending', addedBy: req.user, autofilled, importNote: note });
    const photoUrls = [fields.image, ...(parts.images || [])].filter(Boolean);
    if (photoUrls.length) await req.store.addPhotoUrls(listing.id, req.user, photoUrls);
    await changed(req, req.board.id);
    res.status(201).json(listing);
  });

  app.patch('/api/listings/:listingId', loadListing, editListing, needUser, async (req, res) => {
    const updated = await req.store.updateListing(req.listing.id, req.body || {}, { user: req.user });
    await changed(req, req.listing.board_id);
    res.json(updated);
  });

  app.delete('/api/listings/:listingId', loadListing, editListing, async (req, res) => {
    await req.store.deleteListing(req.listing.id);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/vote', loadListing, editListing, needUser, async (req, res) => {
    const raw = req.body?.value;
    const v = raw === null || raw === 'clear' ? null : Number(raw);
    if (v !== null && ![-1, 0, 1].includes(v)) return res.status(400).json({ error: 'value must be 1 (up), 0 (meh), -1 (down) or null' });
    await req.store.setVote(req.listing.id, req.user, v);
    await joinBoardAs(req, req.listing.board_id);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  app.post('/api/listings/:listingId/comments', loadListing, editListing, needUser, async (req, res) => {
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Note is empty' });
    await req.store.addComment(req.listing.id, req.user, body);
    await changed(req, req.listing.board_id);
    res.status(201).end();
  });

  app.delete('/api/comments/:commentId', async (req, res) => {
    const c = await req.store.getComment(Number(req.params.commentId));
    if (!c) return res.status(404).json({ error: 'Note not found' });
    if (c.user !== userOf(req)) return res.status(403).json({ error: 'You can only delete your own notes.' });
    const ca = await accessFor(req, c.board_id);
    if (ca.role !== 'owner' && ca.role !== 'editor') return denyEdit(req, res, ca);
    await req.store.deleteComment(c.id);
    await changed(req, c.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/review', loadListing, editListing, needUser, async (req, res) => {
    const rating = Number(req.body?.rating || 0);
    if (!(Number.isInteger(rating) && rating >= 0 && rating <= 5)) return res.status(400).json({ error: 'rating must be 1-5 (or 0 to remove)' });
    await req.store.setReview(req.listing.id, req.user, rating, req.body?.body);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  // Photos: raw image body (already resized in the browser), or { urls: [...] }.
  app.post('/api/listings/:listingId/photos', express.raw({ type: 'image/*', limit: MAX_PHOTO }), loadListing, editListing, needUser, async (req, res) => {
    if (Buffer.isBuffer(req.body) && req.body.length) {
      if (await req.store.photoCount(req.listing.id) >= MAX_PHOTOS) return res.status(409).json({ error: `Each place can have up to ${MAX_PHOTOS} photos. Delete one first.` });
      const mime = req.get('content-type');
      if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) return res.status(415).json({ error: 'Use a JPEG, PNG, WebP or GIF image.' });
      const row = await req.store.addPhotoData(req.listing.id, req.user, mime, req.body);
      await changed(req, req.listing.board_id);
      return res.status(201).json({ id: row.id, src: `/api/photos/${row.id}` });
    }
    if (Array.isArray(req.body?.urls)) {
      const added = await req.store.addPhotoUrls(req.listing.id, req.user, req.body.urls.map(String));
      await changed(req, req.listing.board_id);
      return res.status(201).json({ added });
    }
    res.status(400).json({ error: 'Send an image or { urls: [...] }.' });
  });

  app.get('/api/photos/:photoId', async (req, res) => {
    const p = await req.store.getPhoto(Number(req.params.photoId));
    if (!p) return res.status(404).end();
    if (p.url) return res.redirect(p.url);
    // Photos never change once uploaded, so let the CDN keep them.
    res.set({ 'content-type': p.mime, 'cache-control': 'public, max-age=31536000, immutable' }).send(Buffer.from(p.data));
  });

  app.delete('/api/photos/:photoId', async (req, res) => {
    const p = await req.store.getPhoto(Number(req.params.photoId));
    if (!p) return res.status(404).json({ error: 'Photo not found' });
    const pa = await accessFor(req, p.board_id);
    if (pa.role !== 'owner' && pa.role !== 'editor') return denyEdit(req, res, pa);
    await req.store.deletePhoto(p.id);
    await changed(req, p.board_id);
    res.status(204).end();
  });

  app.put('/api/boards/:boardId/rankings', loadBoard, editBoard, needUser, async (req, res) => {
    if (!Array.isArray(req.body?.order)) return res.status(400).json({ error: 'order must be an array of listing ids' });
    await req.store.setRanking(req.board.id, req.user, req.body.order);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, _req, res, _next) => {
    if (err.status === 409) return res.status(409).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });
  return app;
}
