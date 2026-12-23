// Local dev server: API + static files. Uses DATABASE_URL if set, otherwise an
// embedded Postgres stored in ./data/pglite.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp } from './app.js';
import { openDb } from './db.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const store = openDb();
// FAKE_GEO=1 puts pins near Bushwick without calling the real geocoder (offline dev/tests).
const fakeGeo = process.env.FAKE_GEO ? async (q) => { let n = 0; for (const c of q) n = (n * 31 + c.charCodeAt(0)) % 9973; return { lat: 40.69 + (n % 97) / 2000, lng: -73.94 + (n % 89) / 2000 }; } : undefined;
const app = createApp({ getStore: () => store, ...(fakeGeo && { geocoder: fakeGeo }) });
app.use(express.static(publicDir));
app.get(['/', '/b/:boardId', '/feedback', '/login', '/save'], (_req, res) => res.sendFile(join(publicDir, 'index.html')));
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`AptPilot running at http://localhost:${port}`));
