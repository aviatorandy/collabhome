import express from 'express';
import { extractListing, htmlToParts, sourceFromUrl } from './extract.js';
import { fetchPage, FetchError } from './fetcher.js';
import { readScreenshot, visionEnabled } from './vision.js';

// `getStore` returns a Promise<Store>; created lazily so a serverless cold
// start only connects when a request needs the database.
export function createApp({ getStore, fetcher = fetchPage, vision = visionEnabled() ? readScreenshot : null }) {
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

  const headerUser = (req) => { try { return decodeURIComponent(req.get('x-user') || ''); } catch { return ''; } };
  const userOf = (req) => String(req.body?.user || headerUser(req)).trim().slice(0, 40);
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
    if (userOf(req)) await req.store.joinBoard(board.id, userOf(req));
    res.status(201).json(board);
  });

  app.get('/api/boards/:boardId', async (req, res) => {
    const state = await req.store.getBoardState(req.params.boardId);
    if (!state) return res.status(404).json({ error: 'Board not found' });
    res.set('cache-control', 'no-store').json(state);
  });

  app.get('/api/boards/:boardId/version', async (req, res) => {
    const v = await req.store.getVersion(req.params.boardId);
    if (v == null) return res.status(404).json({ error: 'Board not found' });
    res.set('cache-control', 'no-store').json({ version: v });
  });

  app.patch('/api/boards/:boardId', loadBoard, async (req, res) => {
    await req.store.updateBoard(req.board.id, { name: req.body?.name, criteria: req.body?.criteria, fields: req.body?.fields });
    await changed(req, req.board.id);
    res.json(await req.store.getBoardRow(req.board.id));
  });

  app.post('/api/boards/:boardId/members', loadBoard, needUser, async (req, res) => {
    await req.store.joinBoard(req.board.id, req.user);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  app.delete('/api/boards/:boardId/members/:name', loadBoard, async (req, res) => {
    await req.store.leaveBoard(req.board.id, req.params.name);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  // Manual add (e.g. by address): goes straight on the board.
  app.post('/api/boards/:boardId/listings', loadBoard, needUser, async (req, res) => {
    const data = { ...req.body };
    if (data.url && !data.source) data.source = sourceFromUrl(data.url);
    const listing = await req.store.createListing(req.board.id, data, { addedBy: req.user, status: 'approved' });
    await changed(req, req.board.id);
    res.status(201).json(listing);
  });

  // Import: autofill from a URL, a bookmarklet capture, or pasted text/HTML.
  // Always creates a *pending* listing that a person must review and approve.
  app.post('/api/boards/:boardId/import', loadBoard, needUser, async (req, res) => {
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
        parts = /<\/?[a-z][\s\S]*>/i.test(s.slice(0, 5000)) ? htmlToParts(s, url || null) : { url: url || null, text: s };
        note = 'Parsed from pasted page content.';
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
    const listing = await req.store.createListing(req.board.id, fields, { status: 'pending', addedBy: req.user, autofilled, importNote: note });
    const photoUrls = [fields.image, ...(parts.images || [])].filter(Boolean);
    if (photoUrls.length) await req.store.addPhotoUrls(listing.id, req.user, photoUrls);
    await changed(req, req.board.id);
    res.status(201).json(listing);
  });

  // Screenshot import: the image becomes the place's reference photo, and
  // Claude reads the listing details from it when ANTHROPIC_API_KEY is set.
  app.post('/api/boards/:boardId/screenshot', express.raw({ type: 'image/*', limit: MAX_PHOTO }), loadBoard, needUser, async (req, res) => {
    const mime = req.get('content-type');
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Send an image.' });
    if (!/^image\/(jpeg|png|webp|gif)$/.test(mime)) return res.status(415).json({ error: 'Use a JPEG, PNG, WebP or GIF image.' });
    let fields = {};
    let autofilled = [];
    let note;
    if (!vision) {
      note = 'Screenshot saved as the photo. Reading details from screenshots is not set up yet, so fill them in below.';
    } else {
      try {
        const out = await vision(req.body, mime);
        ({ fields, autofilled } = out);
        note = out.isListing === false
          ? 'This image does not look like a listing. The photo is saved; fill in the details below.'
          : autofilled.length ? 'Read from your screenshot. Check the details before approving.' : 'Could not read details from the screenshot, so fill them in below.';
      } catch (e) {
        console.error('screenshot read failed', e);
        note = 'Could not read the screenshot right now. The photo is saved; fill in the details below.';
      }
    }
    const listing = await req.store.createListing(req.board.id, fields, { status: 'pending', addedBy: req.user, autofilled, importNote: note });
    await req.store.addPhotoData(listing.id, req.user, mime, req.body);
    await changed(req, req.board.id);
    res.status(201).json(listing);
  });

  app.patch('/api/listings/:listingId', loadListing, needUser, async (req, res) => {
    const updated = await req.store.updateListing(req.listing.id, req.body || {}, { user: req.user });
    await changed(req, req.listing.board_id);
    res.json(updated);
  });

  app.delete('/api/listings/:listingId', loadListing, async (req, res) => {
    await req.store.deleteListing(req.listing.id);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/vote', loadListing, needUser, async (req, res) => {
    const raw = req.body?.value;
    const v = raw === null || raw === 'clear' ? null : Number(raw);
    if (v !== null && ![-1, 0, 1].includes(v)) return res.status(400).json({ error: 'value must be 1 (up), 0 (meh), -1 (down) or null' });
    await req.store.setVote(req.listing.id, req.user, v);
    await req.store.joinBoard(req.listing.board_id, req.user);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  app.post('/api/listings/:listingId/comments', loadListing, needUser, async (req, res) => {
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
    await req.store.deleteComment(c.id);
    await changed(req, c.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/review', loadListing, needUser, async (req, res) => {
    const rating = Number(req.body?.rating || 0);
    if (!(Number.isInteger(rating) && rating >= 0 && rating <= 5)) return res.status(400).json({ error: 'rating must be 1-5 (or 0 to remove)' });
    await req.store.setReview(req.listing.id, req.user, rating, req.body?.body);
    await changed(req, req.listing.board_id);
    res.status(204).end();
  });

  // Photos: raw image body (already resized in the browser), or { urls: [...] }.
  app.post('/api/listings/:listingId/photos', express.raw({ type: 'image/*', limit: MAX_PHOTO }), loadListing, needUser, async (req, res) => {
    if (Buffer.isBuffer(req.body) && req.body.length) {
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
    await req.store.deletePhoto(p.id);
    await changed(req, p.board_id);
    res.status(204).end();
  });

  app.put('/api/boards/:boardId/rankings', loadBoard, needUser, async (req, res) => {
    if (!Array.isArray(req.body?.order)) return res.status(400).json({ error: 'order must be an array of listing ids' });
    await req.store.setRanking(req.board.id, req.user, req.body.order);
    await changed(req, req.board.id);
    res.status(204).end();
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });
  return app;
}
