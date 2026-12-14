// Ranking logic, shared by the browser and the tests (no DOM).
//
// Best match =
//   1. places you passed on, then places failing a must-have, go to the bottom
//   2. "Matches" (everyone on the board gave a thumbs up) go to the top
//   3. the rest by a 0-100 score: half criteria fit, half group opinion
//      (thumbs + everyone's drag rankings). If no criteria are set, opinion only.

const has = (l, ...names) => names.some((n) => (l.amenities || []).some((a) => a.toLowerCase() === n.toLowerCase()));
const avgRating = (l) => (l.reviews?.length ? l.reviews.reduce((s, r) => s + r.rating, 0) / l.reviews.length : null);

// Key amenities are stored as chips in l.amenities: a "yes" label, an explicit
// "no" label, or neither (unknown). Shared labels ("Pets allowed", "No pets")
// count for both dogs and cats.
export const KEY_AMENITIES = [
  { key: 'dogs', label: 'Dogs', icon: '🐶', yes: 'Dogs allowed', no: 'No dogs', yesAlso: ['Pets allowed'], noAlso: ['No pets'] },
  { key: 'cats', label: 'Cats', icon: '🐱', yes: 'Cats allowed', no: 'No cats', yesAlso: ['Pets allowed'], noAlso: ['No pets'] },
  { key: 'laundry', label: 'In-unit laundry', icon: '🧺', yes: 'In-unit laundry', no: 'No in-unit laundry' },
  { key: 'dishwasher', label: 'Dishwasher', icon: '🍽', yes: 'Dishwasher', no: 'No dishwasher' },
  { key: 'ac', label: 'Central A/C', icon: '❄️', yes: 'Central A/C', no: 'No central A/C' },
  { key: 'outdoor', label: 'Outdoor space', icon: '🌿', yes: 'Outdoor space', no: 'No outdoor space', yesAlso: ['Roof deck'] },
  { key: 'elevator', label: 'Elevator', icon: '🛗', yes: 'Elevator', no: 'Walk-up' },
  { key: 'doorman', label: 'Doorman', icon: '🛎', yes: 'Doorman', no: 'No doorman' },
  { key: 'gym', label: 'Gym', icon: '🏋️', yes: 'Gym', no: 'No gym' },
  { key: 'parking', label: 'Parking', icon: '🚗', yes: 'Parking', no: 'No parking' },
  // Included in rent. "All utilities included" counts as yes for each.
  { key: 'heat', group: 'included', label: 'Heat & hot water', icon: '🔥', yes: 'Heat & hot water included', no: 'Heat not included', yesAlso: ['All utilities included'] },
  { key: 'gas', group: 'included', label: 'Gas', icon: '🍳', yes: 'Gas included', no: 'Gas not included', yesAlso: ['All utilities included'] },
  { key: 'electric', group: 'included', label: 'Electric', icon: '💡', yes: 'Electric included', no: 'Electric not included', yesAlso: ['All utilities included'] },
  { key: 'guarantor', group: 'requirements', label: 'Guarantor OK', icon: '🤝', yes: 'Guarantor accepted', no: 'No guarantors' },
  { key: 'internet', group: 'included', label: 'Internet', icon: '📶', yes: 'Internet included', no: 'Internet not included', yesAlso: ['All utilities included'] },
];
const KA = Object.fromEntries(KEY_AMENITIES.map((a) => [a.key, a]));
const labelsOf = (a) => [a.yes, ...(a.yesAlso || []), a.no, ...(a.noAlso || [])];

// true / false / null (unknown) for one key amenity.
export function amenityState(l, key) {
  const a = KA[key];
  if (has(l, a.no)) return false;
  if (has(l, a.yes)) return true;
  if (has(l, ...(a.noAlso || []))) return false;
  if (has(l, ...(a.yesAlso || []))) return true;
  return null;
}

// Rewrite the amenity chips with new yes/no/unknown states for key amenities,
// keeping every other chip ("Laundry in building", "Pool"...) as is.
export function setAmenities(list, states) {
  const keyLabels = new Set(KEY_AMENITIES.flatMap(labelsOf).map((x) => x.toLowerCase()));
  const l = { amenities: list || [] };
  const out = l.amenities.filter((x) => !keyLabels.has(x.toLowerCase()));
  for (const a of KEY_AMENITIES) {
    const v = a.key in states ? states[a.key] : amenityState(l, a.key);
    if (v === true) out.push(a.yes);
    else if (v === false) out.push(a.no);
  }
  return out;
}

const amenity = (key) => (l) => amenityState(l, key);

// A listing that says there is nothing to rent right now.
export function looksUnavailable(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/\b(no (units?|apartments?|rentals?|homes?) (are )?(currently )?available|no availability|no longer available|currently unavailable|off[- ]market|(unit|listing|apartment|home) (is|has been) (rented|leased|taken))\b/i.test(t)) return true;
  return t.length < 40 && /^(not available|unavailable|none available)\b/i.test(t);
}

// "Available" is free text: "Now", "Jan 15", "2/1", "2027-02-01". Returns YYYYMMDD or null.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const dayNum = (d) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
export function availableDay(text, today = new Date()) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return null;
  if (/\b(now|immediate(ly)?|today|asap|vacant)\b/.test(t)) return dayNum(today);
  let y, m, d;
  let x = t.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (x) [y, m, d] = [+x[1], +x[2], +x[3]];
  else if ((x = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) [m, d, y] = [+x[1], +x[2], x[3] ? +x[3] : null];
  else if ((x = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/))) [m, d, y] = [MONTHS.indexOf(x[1]) + 1, +x[2], x[3] ? +x[3] : null];
  else return null;
  if (y != null && y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  if (y == null) {
    // No year: the next time that date comes around (allowing for listings a few weeks stale).
    y = today.getFullYear();
    if (new Date(y, m - 1, d) < new Date(today.getFullYear(), today.getMonth(), today.getDate() - 45)) y += 1;
  }
  return y * 10000 + m * 100 + d;
}
const fmtDay = (n) => new Date(Math.floor(n / 10000), Math.floor(n / 100) % 100 - 1, n % 100).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const money = (v) => `$${Math.round(v).toLocaleString()}`;
export const INCOME_X_DEFAULT = 40; // NYC landlords usually want 40x monthly rent per year

export const CRITERIA = [
  { key: 'price', label: 'Low price', kind: 'num', dir: -1, get: (l) => l.price, must: 'Max $/mo', fmt: (v) => `$${Math.round(v).toLocaleString()}` },
  { key: 'sqft', label: 'More space', kind: 'num', dir: 1, get: (l) => l.sqft, must: 'Min sq ft', fmt: (v) => `${Math.round(v).toLocaleString()} ft²` },
  { key: 'beds', label: 'Bedrooms', kind: 'num', dir: 1, get: (l) => l.beds, must: 'Min beds', fmt: (v) => (v === 0 ? 'Studio' : `${v} bd`) },
  { key: 'baths', label: 'Bathrooms', kind: 'num', dir: 1, get: (l) => l.baths, must: 'Min baths', fmt: (v) => `${v} ba` },
  { key: 'ppsf', label: 'Value ($/ft²)', kind: 'num', dir: -1, get: (l) => (l.price && l.sqft ? l.price / l.sqft : null), must: 'Max $/ft²', fmt: (v) => `$${v.toFixed(2)}/ft²` },
  // max_occupants: 0 = no max, 99 = N/A (both fine), 2 = "2+"
  { key: 'people', label: 'Max people allowed', kind: 'num', dir: 1, get: (l) => (l.max_occupants === 0 ? 99 : l.max_occupants === 2 ? 98 : l.max_occupants ?? null), must: 'Our group size', fmt: (v) => (v >= 99 ? 'No limit' : v === 98 ? '2+ people' : `${v} ${v === 1 ? 'person' : 'people'}`), failText: (v, need) => `Max ${v} ${v === 1 ? 'person' : 'people'} (we're ${need})` },
  { key: 'income', label: 'Income needed', kind: 'num', dir: -1, get: (l) => (l.price ? l.price * (l.income_x || INCOME_X_DEFAULT) : null), must: 'Our combined yearly income', fmt: money, failText: (v, have) => `Needs ${money(v)}/yr income (we have ${money(have)})` },
  { key: 'movein', label: 'Available by our move-in date', kind: 'num', dir: -1, get: (l) => availableDay(l.available), must: 'Our move-in date', fmt: fmtDay, failText: (v, want) => `Available ${fmtDay(v)} (we move ${fmtDay(want)})` },
  { key: 'lease', label: 'Lease length', kind: 'num', dir: -1, get: (l) => l.lease_months ?? null, must: 'Max months', fmt: (v) => (v === 0 ? 'Month-to-month' : `${v} mo`), failText: (v, max) => `${v}-month lease (max ${max})` },
  { key: 'move_in', label: 'Move-in cost', kind: 'num', dir: -1, get: (l) => l.move_in_cost ?? null, must: 'Max $ upfront', fmt: money, failText: (v, max) => `${money(v)} to move in (max ${money(max)})` },
  { key: 'subway', label: 'Close to subway', kind: 'num', dir: -1, get: (l) => l.transit_min ?? null, must: 'Max walk (min)', fmt: (v) => `${v} min walk`, failText: (v, max) => `${v} min to subway (max ${max})` },
  { key: 'rating', label: 'Our star reviews', kind: 'num', dir: 1, get: avgRating, must: 'Min stars', fmt: (v) => `${v.toFixed(1)}★` },
  { key: 'dogs', label: 'Dogs allowed', kind: 'bool', get: amenity('dogs') },
  { key: 'cats', label: 'Cats allowed', kind: 'bool', get: amenity('cats') },
  { key: 'no_fee', label: 'No broker fee', kind: 'bool', no: 'Broker fee', get: (l) => l.no_fee ?? null },
  { key: 'laundry', label: 'In-unit laundry', kind: 'bool', get: amenity('laundry') },
  { key: 'dishwasher', label: 'Dishwasher', kind: 'bool', get: amenity('dishwasher') },
  { key: 'ac', label: 'Central A/C', kind: 'bool', get: amenity('ac') },
  { key: 'outdoor', label: 'Outdoor space', kind: 'bool', get: amenity('outdoor') },
  { key: 'doorman', label: 'Doorman', kind: 'bool', get: amenity('doorman') },
  { key: 'elevator', label: 'Elevator', kind: 'bool', get: amenity('elevator') },
  { key: 'gym', label: 'Gym', kind: 'bool', get: amenity('gym') },
  { key: 'parking', label: 'Parking', kind: 'bool', get: amenity('parking') },
  { key: 'guarantor', label: 'Guarantor accepted', kind: 'bool', get: amenity('guarantor') },
  { key: 'heat', label: 'Heat & hot water included', kind: 'bool', get: amenity('heat') },
  { key: 'electric', label: 'Electric included', kind: 'bool', get: amenity('electric') },
];

// Score one listing 0-100 against the board's criteria.
// Numbers are scaled between the best and worst place on the board, with a
// floor on the spread so a $50 difference doesn't swing the score 100 points.
export function fitScore(l, criteria, all) {
  let wsum = 0;
  let total = 0;
  const parts = [];
  const fails = [];
  const unknown = [];
  const checks = []; // must-haves we don't know yet
  for (const c of CRITERIA) {
    const cfg = criteria?.[c.key];
    if (!cfg || (!cfg.weight && !cfg.must)) continue;
    const v = c.get(l);
    let s = null;
    if (v == null) {
      unknown.push(c.label);
      if (cfg.must && (c.kind === 'bool' || cfg.value != null)) checks.push(c.label);
    } else if (c.kind === 'bool') {
      s = v ? 100 : 0;
      if (cfg.must && !v) fails.push(c.no || (KA[c.key] && [KA[c.key].no, ...(KA[c.key].noAlso || [])].find((x) => has(l, x))) || c.label);
    } else {
      const vals = all.map(c.get).filter((x) => x != null);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const range = Math.max(hi - lo, Math.abs(hi) * 0.15, 1e-9);
      s = c.dir > 0 ? (100 * (v - lo)) / range : (100 * (hi - v)) / range;
      s = Math.max(0, Math.min(100, s));
      if (cfg.must && cfg.value != null && (c.dir > 0 ? v < cfg.value : v > cfg.value)) fails.push(c.failText ? c.failText(v, cfg.value) : `${c.fmt(v)} (${c.dir > 0 ? 'min' : 'max'} ${c.fmt(cfg.value)})`);
    }
    if (cfg.weight) {
      const used = s ?? 50; // unknown counts as neutral
      wsum += cfg.weight;
      total += cfg.weight * used;
      parts.push({ key: c.key, label: c.label, weight: cfg.weight, score: s, value: v == null ? '?' : c.kind === 'bool' ? (v ? 'Yes' : 'No') : c.fmt(v) });
    }
  }
  return { fit: wsum ? Math.round(total / wsum) : null, parts, fails, unknown, checks };
}

// Group opinion 0-100 from thumbs and everyone's drag rankings.
export function opinionScore(l, { members, rankings, approvedIds }) {
  const voters = new Set([...(members || []), ...l.votes.map((v) => v.user)]);
  const n = Math.max(voters.size, 1);
  const ups = l.votes.filter((v) => v.value > 0).map((v) => v.user);
  const downs = l.votes.filter((v) => v.value < 0).map((v) => v.user);
  const mehs = l.votes.filter((v) => v.value === 0).map((v) => v.user);
  const voteScore = l.votes.length ? 50 + (50 * (ups.length - downs.length)) / n : null;

  const N = approvedIds.length;
  const positions = [];
  for (const order of Object.values(rankings || {})) {
    const live = order.filter((id) => approvedIds.includes(id));
    const i = live.indexOf(l.id);
    if (i >= 0) positions.push(i + 1);
  }
  const avgPos = positions.length ? positions.reduce((a, b) => a + b, 0) / positions.length : null;
  const rankScore = avgPos == null ? null : N <= 1 ? 100 : 100 * (1 - (avgPos - 1) / (N - 1));

  const comps = [voteScore, rankScore].filter((x) => x != null);
  const match = voters.size >= 2 && [...voters].every((u) => ups.includes(u));
  return {
    opinion: comps.length ? Math.round(comps.reduce((a, b) => a + b, 0) / comps.length) : 50,
    match, ups, downs, mehs, avgPos, rankedBy: positions.length,
    waitingOn: [...voters].filter((u) => !l.votes.some((v) => v.user === u)),
  };
}

export function rankListings(listings, { criteria, members, rankings }) {
  const approvedIds = listings.map((l) => l.id);
  return listings.map((l) => {
    const f = fitScore(l, criteria, listings);
    const o = opinionScore(l, { members, rankings, approvedIds });
    const score = f.fit == null ? o.opinion : Math.round((f.fit + o.opinion) / 2);
    return { l, ...f, ...o, score };
  }).sort((a, b) =>
    (['passed', 'unavailable'].includes(a.l.stage)) - (['passed', 'unavailable'].includes(b.l.stage))
    || (a.fails.length > 0) - (b.fails.length > 0)
    || b.match - a.match
    || b.score - a.score
    || a.l.id - b.l.id);
}
