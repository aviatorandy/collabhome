// Local dev server: API + static files. Uses DATABASE_URL if set, otherwise an
// embedded Postgres stored in ./data/pglite.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp } from './app.js';
import { openDb } from './db.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const store = openDb();
const app = createApp({ getStore: () => store });
app.use(express.static(publicDir));
app.get(['/', '/b/:boardId', '/feedback', '/login'], (_req, res) => res.sendFile(join(publicDir, 'index.html')));
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`AptPilot running at http://localhost:${port}`));
