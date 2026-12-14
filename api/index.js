// Vercel serverless entry. vercel.json rewrites /api/* here; Express routes on
// the original path. Storage needs DATABASE_URL (add Neon from the Vercel
// Marketplace: Project > Storage > Create Database > Neon).
import { createApp } from '../server/app.js';
import { openDb, databaseUrl } from '../server/db.js';

let storePromise = null;
function getStore() {
  if (!databaseUrl()) {
    const e = new Error('DATABASE_URL is not set');
    e.userMessage = 'This app has no database connected yet. In Vercel, open the project, go to Storage, and add a Neon Postgres database, then redeploy.';
    return Promise.reject(e);
  }
  storePromise ||= openDb().catch((e) => { storePromise = null; throw e; });
  return storePromise;
}

export default createApp({ getStore });
