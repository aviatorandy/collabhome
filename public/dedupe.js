// Spotting the same apartment saved twice. Shared by the browser and the tests.
//
// A place is one unit. Two places are the same when they share a listing link,
// or the same street address and unit. Same address with different units are
// "in this building" (kept apart, linked). Same address where a unit is missing
// on either side is "maybe": we ask the person.

const WORDS = {
  street: 'st', str: 'st', avenue: 'ave', av: 'ave', road: 'rd', place: 'pl', boulevard: 'blvd',
  drive: 'dr', lane: 'ln', court: 'ct', parkway: 'pkwy', terrace: 'ter', square: 'sq', highway: 'hwy',
  east: 'e', west: 'w', north: 'n', south: 's',
};
const UNIT_RE = /(?:#\s*|\b(?:apt|apartment|unit|suite|ste|fl|floor)\.?\s*#?\s*)([0-9]{1,4}[a-z]{0,2}|[a-z]{1,2}[0-9]{0,3}|ph[a-z0-9]*)\b/i;

export function linkKey(url) {
  try {
    const u = new URL(url);
    return (u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch { return null; }
}

// "206 Scholes Street, Apt 3B, Brooklyn" -> "206 scholes st"
export function buildingKey(text) {
  const first = String(text || '').split(',')[0].replace(UNIT_RE, ' ').toLowerCase();
  const m = first.match(/^\s*(\d+[a-z]?(?:-\d+)?)\s+(.+)$/);
  if (!m) return null;
  const words = m[2].replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).map((w) => WORDS[w] || w.replace(/^(\d+)(st|nd|rd|th)$/, '$1'));
  return words.length ? `${m[1]} ${words.join(' ')}` : null;
}

export function unitKey(l) {
  const raw = l.unit || (String(l.address || '').match(UNIT_RE) || String(l.title || '').match(UNIT_RE) || [])[1];
  const u = String(raw || '').toUpperCase().replace(/^(#|APT\.?|UNIT)\s*/, '').replace(/[^A-Z0-9]/g, '');
  return u || null;
}

const keysOf = (l) => ({ link: l.url ? linkKey(l.url) : null, building: buildingKey(l.address) || buildingKey(l.title), unit: unitKey(l) });

// Compare a place (saved or not yet saved) against the board.
// Returns { same, maybe, maybes, building }: same/maybe are a listing or null;
// maybes lists every place at the address when the unit can't be compared.
export function findDupes(candidate, listings, { exceptId = candidate.id } = {}) {
  const c = keysOf(candidate);
  const out = { same: null, maybe: null, maybes: [], building: [] };
  for (const l of listings) {
    if (l.id === exceptId) continue;
    const k = keysOf(l);
    if (c.link && k.link && c.link === k.link) { out.same ||= l; continue; }
    if (!c.building || c.building !== k.building) continue;
    if (c.unit && k.unit) {
      if (c.unit === k.unit) out.same ||= l;
      else out.building.push(l);
    } else out.maybes.push(l);
  }
  // No unit on the new place: every unit at this address is a candidate.
  if (!c.unit && out.maybes.length) { out.maybes.push(...out.building); out.building = []; }
  out.maybe = out.same ? null : out.maybes[0] || null;
  if (out.same) out.maybes = [];
  return out;
}

export const unitLabel = (l) => (unitKey(l) ? `#${unitKey(l)}` : 'no unit');
