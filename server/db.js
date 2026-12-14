import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

// Editable listing fields. Anything not in this list is ignored on create/update.
export const LISTING_FIELDS = [
  'title', 'address', 'unit', 'neighborhood', 'price', 'beds', 'baths', 'sqft',
  'url', 'image', 'source', 'description', 'available', 'no_fee', 'amenities', 'custom',
];
const JSON_FIELDS = new Set(['amenities', 'custom', 'autofilled']);
const NUM_FIELDS = new Set(['price', 'beds', 'baths', 'sqft']);

export function openDb(file = process.env.DB_FILE || 'data/collabhome.db') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS boards (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'approved', -- pending | approved | archived
      title TEXT, address TEXT, unit TEXT, neighborhood TEXT,
      price INTEGER, beds REAL, baths REAL, sqft INTEGER,
      url TEXT, image TEXT, source TEXT, description TEXT, available TEXT,
      no_fee INTEGER,
      amenities TEXT NOT NULL DEFAULT '[]',
      custom TEXT NOT NULL DEFAULT '[]',
      autofilled TEXT NOT NULL DEFAULT '[]',
      import_note TEXT,
      added_by TEXT,
      approved_by TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS votes (
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      user TEXT NOT NULL,
      value INTEGER NOT NULL CHECK (value IN (-1, 1)),
      PRIMARY KEY (listing_id, user)
    );
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      user TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS reviews (
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      user TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      body TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (listing_id, user)
    );
    CREATE TABLE IF NOT EXISTS rankings (
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      user TEXT NOT NULL,
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      PRIMARY KEY (board_id, user, listing_id)
    );
  `);
  return new Store(db);
}

function newId(len = 10) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(len);
  let s = '';
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s;
}

function cleanValue(field, v) {
  if (v === undefined) return undefined;
  if (v === '' || v === null) return JSON_FIELDS.has(field) ? '[]' : null;
  if (JSON_FIELDS.has(field)) return JSON.stringify(Array.isArray(v) ? v : []);
  if (NUM_FIELDS.has(field)) {
    const n = Number(String(v).replace(/[^\d.]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (field === 'no_fee') return v === true || v === 1 || v === '1' || v === 'true' ? 1 : v === false || v === 0 || v === '0' || v === 'false' ? 0 : null;
  if (field === 'url' || field === 'image') return /^https?:\/\//i.test(String(v)) ? String(v).slice(0, 2000) : null;
  return String(v).slice(0, field === 'description' ? 5000 : 500);
}

function rowToListing(r) {
  return {
    ...r,
    amenities: JSON.parse(r.amenities || '[]'),
    custom: JSON.parse(r.custom || '[]'),
    autofilled: JSON.parse(r.autofilled || '[]'),
    no_fee: r.no_fee === null ? null : !!r.no_fee,
  };
}

export class Store {
  constructor(db) { this.db = db; }

  createBoard(name) {
    const id = newId();
    this.db.prepare('INSERT INTO boards (id, name) VALUES (?, ?)').run(id, String(name || 'Our apartment hunt').slice(0, 120));
    return this.getBoardRow(id);
  }

  getBoardRow(id) {
    return this.db.prepare('SELECT * FROM boards WHERE id = ?').get(id);
  }

  renameBoard(id, name) {
    this.db.prepare('UPDATE boards SET name = ? WHERE id = ?').run(String(name).slice(0, 120), id);
  }

  createListing(boardId, data, { status = 'approved', addedBy = null, autofilled = [], importNote = null } = {}) {
    const cols = ['board_id', 'status', 'added_by', 'autofilled', 'import_note'];
    const vals = [boardId, status, addedBy, JSON.stringify(autofilled), importNote];
    for (const f of LISTING_FIELDS) {
      const v = cleanValue(f, data[f]);
      if (v !== undefined) { cols.push(f); vals.push(v); }
    }
    const sql = `INSERT INTO listings (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
    const { lastInsertRowid } = this.db.prepare(sql).run(...vals);
    return this.getListing(Number(lastInsertRowid));
  }

  getListing(id) {
    const r = this.db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
    return r ? rowToListing(r) : null;
  }

  updateListing(id, data, { user = null } = {}) {
    const sets = [];
    const vals = [];
    for (const f of LISTING_FIELDS) {
      const v = cleanValue(f, data[f]);
      if (v !== undefined) { sets.push(`${f} = ?`); vals.push(v); }
    }
    if (data.status && ['pending', 'approved', 'archived'].includes(data.status)) {
      sets.push('status = ?'); vals.push(data.status);
      if (data.status === 'approved') { sets.push('approved_by = COALESCE(approved_by, ?)'); vals.push(user); }
    }
    if (!sets.length) return this.getListing(id);
    sets.push("updated_at = datetime('now')");
    this.db.prepare(`UPDATE listings SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
    return this.getListing(id);
  }

  deleteListing(id) {
    this.db.prepare('DELETE FROM listings WHERE id = ?').run(id);
  }

  setVote(listingId, user, value) {
    if (value === 0) {
      this.db.prepare('DELETE FROM votes WHERE listing_id = ? AND user = ?').run(listingId, user);
    } else {
      this.db.prepare(`INSERT INTO votes (listing_id, user, value) VALUES (?, ?, ?)
        ON CONFLICT(listing_id, user) DO UPDATE SET value = excluded.value`).run(listingId, user, value > 0 ? 1 : -1);
    }
  }

  addComment(listingId, user, body) {
    const { lastInsertRowid } = this.db.prepare('INSERT INTO comments (listing_id, user, body) VALUES (?, ?, ?)')
      .run(listingId, user, String(body).slice(0, 4000));
    return Number(lastInsertRowid);
  }

  getComment(id) {
    return this.db.prepare('SELECT c.*, l.board_id FROM comments c JOIN listings l ON l.id = c.listing_id WHERE c.id = ?').get(id);
  }

  deleteComment(id) {
    this.db.prepare('DELETE FROM comments WHERE id = ?').run(id);
  }

  setReview(listingId, user, rating, body) {
    if (!rating) {
      this.db.prepare('DELETE FROM reviews WHERE listing_id = ? AND user = ?').run(listingId, user);
      return;
    }
    this.db.prepare(`INSERT INTO reviews (listing_id, user, rating, body) VALUES (?, ?, ?, ?)
      ON CONFLICT(listing_id, user) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = datetime('now')`)
      .run(listingId, user, rating, String(body || '').slice(0, 4000));
  }

  setRanking(boardId, user, order) {
    const valid = new Set(this.db.prepare('SELECT id FROM listings WHERE board_id = ?').all(boardId).map((r) => r.id));
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM rankings WHERE board_id = ? AND user = ?').run(boardId, user);
      const ins = this.db.prepare('INSERT INTO rankings (board_id, user, listing_id, position) VALUES (?, ?, ?, ?)');
      let pos = 0;
      for (const id of order) if (valid.has(Number(id))) ins.run(boardId, user, Number(id), pos++);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // Full board state, small enough to send whole on every change.
  getBoardState(boardId) {
    const board = this.getBoardRow(boardId);
    if (!board) return null;
    const listings = this.db.prepare("SELECT * FROM listings WHERE board_id = ? ORDER BY created_at, id").all(boardId).map(rowToListing);
    const ids = listings.map((l) => l.id);
    const byListing = (rows) => {
      const m = new Map(ids.map((id) => [id, []]));
      for (const r of rows) m.get(r.listing_id)?.push(r);
      return m;
    };
    const q = (sql) => this.db.prepare(sql).all(boardId);
    const votes = byListing(q('SELECT v.* FROM votes v JOIN listings l ON l.id = v.listing_id WHERE l.board_id = ?'));
    const comments = byListing(q('SELECT c.* FROM comments c JOIN listings l ON l.id = c.listing_id WHERE l.board_id = ? ORDER BY c.created_at, c.id'));
    const reviews = byListing(q('SELECT r.* FROM reviews r JOIN listings l ON l.id = r.listing_id WHERE l.board_id = ? ORDER BY r.updated_at'));
    const rankRows = q('SELECT user, listing_id, position FROM rankings WHERE board_id = ? ORDER BY user, position');
    const rankings = {};
    for (const r of rankRows) (rankings[r.user] ||= []).push(r.listing_id);

    const members = new Set();
    for (const l of listings) { if (l.added_by) members.add(l.added_by); }
    for (const m of [votes, comments, reviews]) for (const rows of m.values()) for (const r of rows) members.add(r.user);
    for (const u of Object.keys(rankings)) members.add(u);

    return {
      board,
      members: [...members].sort(),
      rankings,
      listings: listings.map((l) => ({
        ...l,
        votes: votes.get(l.id),
        comments: comments.get(l.id),
        reviews: reviews.get(l.id),
      })),
    };
  }
}
