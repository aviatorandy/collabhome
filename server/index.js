import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { extractListing, htmlToParts, sourceFromUrl } from './extract.js';
import { fetchPage, FetchError } from './fetcher.js';

export function createApp({ store = openDb(), fetcher = fetchPage } = {}) {
  const app = express();
  const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
  app.use(express.json({ limit: '2mb' }));

  // ---- live updates: one SSE stream per open board tab ----
  const streams = new Map(); // boardId -> Set<res>
  const notify = (boardId) => {
    for (const res of streams.get(boardId) || []) res.write(`event: change\ndata: ${Date.now()}\n\n`);
  };

  const headerUser = (req) => { try { return decodeURIComponent(req.get('x-user') || ''); } catch { return ''; } };
  const userOf = (req) => String(req.body?.user || headerUser(req)).trim().slice(0, 40);
  const requireUser = (req, res) => {
    const u = userOf(req);
    if (!u) res.status(400).json({ error: 'Pick a display name first.' });
    return u;
  };
  const boardOr404 = (req, res) => {
    const b = store.getBoardRow(req.params.boardId);
    if (!b) res.status(404).json({ error: 'Board not found' });
    return b;
  };
  const listingOr404 = (req, res) => {
    const l = store.getListing(Number(req.params.listingId));
    if (!l) res.status(404).json({ error: 'Listing not found' });
    return l;
  };

  app.post('/api/boards', (req, res) => {
    res.status(201).json(store.createBoard(req.body?.name));
  });

  app.get('/api/boards/:boardId', (req, res) => {
    const state = store.getBoardState(req.params.boardId);
    if (!state) return res.status(404).json({ error: 'Board not found' });
    res.json(state);
  });

  app.patch('/api/boards/:boardId', (req, res) => {
    if (!boardOr404(req, res)) return;
    if (req.body?.name) store.renameBoard(req.params.boardId, req.body.name);
    notify(req.params.boardId);
    res.json(store.getBoardRow(req.params.boardId));
  });

  app.get('/api/boards/:boardId/events', (req, res) => {
    if (!boardOr404(req, res)) return;
    res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    const id = req.params.boardId;
    if (!streams.has(id)) streams.set(id, new Set());
    streams.get(id).add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => { clearInterval(ping); streams.get(id)?.delete(res); });
  });

  // Manual add: goes straight on the board.
  app.post('/api/boards/:boardId/listings', (req, res) => {
    if (!boardOr404(req, res)) return;
    const user = requireUser(req, res); if (!user) return;
    const data = { ...req.body };
    if (data.url && !data.source) data.source = sourceFromUrl(data.url);
    const listing = store.createListing(req.params.boardId, data, { addedBy: user, status: 'approved' });
    notify(req.params.boardId);
    res.status(201).json(listing);
  });

  // Import: autofill from a URL, a bookmarklet capture, or pasted text/HTML.
  // Always creates a *pending* listing that a person must review and approve.
  app.post('/api/boards/:boardId/import', async (req, res) => {
    if (!boardOr404(req, res)) return;
    const user = requireUser(req, res); if (!user) return;
    const { url, capture, pasted } = req.body || {};
    let parts;
    let note = null;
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
    if (!autofilled.length) note = `${note || ''} We could not find any listing details, so fill them in below.`.trim();
    const listing = store.createListing(req.params.boardId, fields, { status: 'pending', addedBy: user, autofilled, importNote: note });
    notify(req.params.boardId);
    res.status(201).json(listing);
  });

  app.patch('/api/listings/:listingId', (req, res) => {
    const l = listingOr404(req, res); if (!l) return;
    const user = requireUser(req, res); if (!user) return;
    const updated = store.updateListing(l.id, req.body || {}, { user });
    notify(l.board_id);
    res.json(updated);
  });

  app.delete('/api/listings/:listingId', (req, res) => {
    const l = listingOr404(req, res); if (!l) return;
    store.deleteListing(l.id);
    notify(l.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/vote', (req, res) => {
    const l = listingOr404(req, res); if (!l) return;
    const user = requireUser(req, res); if (!user) return;
    const v = Number(req.body?.value);
    if (![-1, 0, 1].includes(v)) return res.status(400).json({ error: 'value must be -1, 0 or 1' });
    store.setVote(l.id, user, v);
    notify(l.board_id);
    res.status(204).end();
  });

  app.post('/api/listings/:listingId/comments', (req, res) => {
    const l = listingOr404(req, res); if (!l) return;
    const user = requireUser(req, res); if (!user) return;
    const body = String(req.body?.body || '').trim();
    if (!body) return res.status(400).json({ error: 'Comment is empty' });
    store.addComment(l.id, user, body);
    notify(l.board_id);
    res.status(201).end();
  });

  app.delete('/api/comments/:commentId', (req, res) => {
    const c = store.getComment(Number(req.params.commentId));
    if (!c) return res.status(404).json({ error: 'Comment not found' });
    if (c.user !== userOf(req)) return res.status(403).json({ error: 'You can only delete your own comments.' });
    store.deleteComment(c.id);
    notify(c.board_id);
    res.status(204).end();
  });

  app.put('/api/listings/:listingId/review', (req, res) => {
    const l = listingOr404(req, res); if (!l) return;
    const user = requireUser(req, res); if (!user) return;
    const rating = Number(req.body?.rating || 0);
    if (!(rating >= 0 && rating <= 5 && Number.isInteger(rating))) return res.status(400).json({ error: 'rating must be 1-5 (or 0 to remove)' });
    store.setReview(l.id, user, rating, req.body?.body);
    notify(l.board_id);
    res.status(204).end();
  });

  app.put('/api/boards/:boardId/rankings', (req, res) => {
    if (!boardOr404(req, res)) return;
    const user = requireUser(req, res); if (!user) return;
    if (!Array.isArray(req.body?.order)) return res.status(400).json({ error: 'order must be an array of listing ids' });
    store.setRanking(req.params.boardId, user, req.body.order);
    notify(req.params.boardId);
    res.status(204).end();
  });

  app.use(express.static(publicDir));
  app.get(['/', '/b/:boardId'], (_req, res) => res.sendFile(join(publicDir, 'index.html')));

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  createApp().listen(port, () => console.log(`CollabHome running at http://localhost:${port}`));
}
