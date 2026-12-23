// Turns a listing page (fetched HTML, bookmarklet capture, or pasted text) into
// draft listing fields. Every field it fills is reported in `autofilled` so a
// human can review it before the listing goes on the board.

const SOURCES = [
  [/streeteasy\.com$/, 'StreetEasy'],
  [/apartments\.com$/, 'Apartments.com'],
  [/zillow\.com$/, 'Zillow'],
  [/trulia\.com$/, 'Trulia'],
  [/redfin\.com$/, 'Redfin'],
  [/realtor\.com$/, 'Realtor.com'],
  [/craigslist\.org$/, 'Craigslist'],
  [/hotpads\.com$/, 'HotPads'],
  [/renthop\.com$/, 'RentHop'],
  [/housingconnect\.nyc\.gov$/, 'Housing Connect'],
  [/compass\.com$/, 'Compass'],
  [/corcoran\.com$/, 'Corcoran'],
  [/elliman\.com$/, 'Douglas Elliman'],
  [/airbnb\.[a-z.]+$/, 'Airbnb'],
  [/facebook\.com$/, 'Facebook'],
];

const AMENITIES = [
  ['In-unit laundry', /\b(washer\s*\/\s*dryer|w\/d)\s*(in[\s-]unit)?\b|in[\s-]unit (laundry|washer)/i],
  ['Laundry in building', /laundry (in|on-site|room|in building)|on-?site laundry|shared laundry/i],
  ['Dishwasher', /\bdishwasher\b/i],
  ['Doorman', /\bdoorman\b|\bconcierge\b/i],
  ['Elevator', /\belevator\b/i],
  ['Gym', /\b(gym|fitness (center|room))\b/i],
  ['Outdoor space', /\b(balcony|terrace|patio|private outdoor|outdoor space|backyard|(?:private|shared|common) garden|garden (?:access|apartment|unit))\b/i],
  ['Roof deck', /\broof\s?(deck|top|terrace)\b/i],
  ['No pets', /\bno pets\b|\bpets? (are )?not (allowed|permitted)\b/i],
  ['No dogs', /\bno dogs\b|\bdogs? (are )?not (allowed|permitted)\b|\bcats only\b/i],
  ['Dogs allowed', /\bdogs? (allowed|ok|welcome|friendly)\b|\bdog[\s-]friendly\b|\b(cats and dogs|dogs and cats)\b/i],
  ['Cats allowed', /\bcats? (allowed|ok|welcome|friendly)\b|\bcat[\s-]friendly\b|\bcats only\b|\b(cats and dogs|dogs and cats)\b|\bcats,?\s*(?:and\s+)?dogs (?:ok|allowed)\b/i],
  ['Pets allowed', /\bpets? (allowed|ok|friendly|welcome)\b|\bpet[\s-]friendly\b/i],
  ['Central A/C', /\bcentral (air|a\/?c)\b|\bair condition(?:er|ing),?\s*central\b/i],
  ['Parking', /\b(parking|garage)\b/i],
  ['Storage', /\bstorage\b/i],
  ['Pool', /\bpool\b/i],
  ['Furnished', /\bfurnished\b(?!\s*:\s*no)/i],
  ['Heat & hot water included', /\b(heat (and|&) hot water|heat\/hot water|heat) (is |are )?included\b|\bincludes heat\b/i],
  ['Gas included', /\b(cooking )?gas (is )?included\b/i],
  ['Electric included', /\b(electric(ity)?|electric bill) (is )?included\b/i],
  ['Internet included', /\b(internet|wi-?fi|wifi) (is )?included\b|\bfree (wi-?fi|internet)\b/i],
  ['Guarantor accepted', /\bguarantors? (are )?(accepted|welcome|ok|allowed)\b|\baccepts? (insurent|the ?guarantors|leap|rhino)\b/i],
  ['No guarantors', /\bno guarantors?\b|\bguarantors? (are )?not (accepted|allowed)\b/i],
  ['All utilities included', /\ball utilities (are )?included\b|\butilities (are )?included in (the )?rent\b/i],
];

const HOME_TYPES = /^(Apartment|Residence|SingleFamilyResidence|House|Accommodation|Room|Suite|ApartmentComplex|RealEstateListing|Product|Offer|Place|LodgingBusiness|Hotel)$/;

export function sourceFromUrl(url) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    for (const [re, name] of SOURCES) if (re.test(host)) return name;
    return host;
  } catch {
    return null;
  }
}

function decodeEntities(s) {
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

// Break raw HTML into the same parts the bookmarklet captures in the browser.
export function htmlToParts(html, url = null) {
  const meta = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i) || [])[1];
    const content = (tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
    if (key && content != null && !(key.toLowerCase() in meta)) meta[key.toLowerCase()] = decodeEntities(content);
  }
  const jsonld = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const title = decodeEntities(((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim());
  const text = decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|li|h\d|tr|section|br)\s*>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  ).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return { url, title, meta, jsonld, text };
}

function flattenLd(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { node.forEach((n) => flattenLd(n, out)); return out; }
  out.push(node);
  if (node['@graph']) flattenLd(node['@graph'], out);
  for (const k of ['mainEntity', 'itemOffered', 'about', 'containsPlace', 'object']) if (node[k]) flattenLd(node[k], out);
  return out;
}

const types = (n) => [].concat(n['@type'] || []).map(String);
const first = (v) => (Array.isArray(v) ? v[0] : v);
const num = (v) => {
  v = first(v);
  if (v && typeof v === 'object') v = v.value ?? v.maxValue ?? v.minValue;
  const n = Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return v != null && v !== '' && Number.isFinite(n) ? n : null;
};

function fromJsonLd(blocks) {
  const out = {};
  const nodes = [];
  for (const raw of blocks || []) {
    try { flattenLd(JSON.parse(raw), nodes); } catch { /* malformed JSON-LD is common; skip */ }
  }
  const homes = nodes.filter((n) => types(n).some((t) => HOME_TYPES.test(t)));
  for (const n of homes) {
    const addr = first(n.address);
    if (addr && typeof addr === 'object' && !out.address) {
      const street = addr.streetAddress;
      const rest = [addr.addressLocality, [addr.addressRegion, addr.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      out.address = [street, rest].filter(Boolean).join(', ') || null;
    } else if (typeof addr === 'string' && !out.address) {
      out.address = addr;
    }
    out.beds ??= num(n.numberOfBedrooms) ?? num(n.numberOfRooms);
    out.baths ??= num(n.numberOfBathroomsTotal) ?? num(n.numberOfFullBathrooms);
    out.sqft ??= num(n.floorSize);
    const offer = first(n.offers);
    if (offer && typeof offer === 'object') out.price ??= num(offer.price) ?? num(offer.lowPrice) ?? num(offer.priceSpecification?.price);
    out.price ??= num(n.price);
    const img = first(n.image);
    out.image ??= typeof img === 'string' ? img : img?.url || img?.contentUrl || null;
    if (!out.title && typeof n.name === 'string') out.title = n.name;
    if (!out.description && typeof n.description === 'string') out.description = n.description;
    const feats = [].concat(n.amenityFeature || []).map((a) => (typeof a === 'string' ? a : a?.name)).filter(Boolean);
    if (feats.length) out.amenityText = feats.join('\n');
  }
  for (const k of Object.keys(out)) if (out[k] == null || out[k] === '') delete out[k];
  return out;
}

// Regex heuristics over free text. Only the first plausible match is used,
// so callers pass the most specific text (title, meta description) first.
export function fromText(text) {
  const out = {};
  if (!text) return out;
  const t = text.replace(/ /g, ' ');

  const NUM = '\\$\\s?(\\d{1,3}(?:,\\d{3})+|\\d{3,6})(?:\\.\\d{2})?';
  const notRent = /(parking|garage|storage|pet|fee|deposit|amenit|gym|bike|utilit)[^$\n]{0,30}$/i;
  const firstRent = (re) => { for (const m of t.matchAll(re)) if (!notRent.test(t.slice(Math.max(0, m.index - 40), m.index))) return m; return null; };
  const forRent = firstRent(new RegExp(`${NUM}\\s*(?:for rent\\b|\\/\\s?mo(?:nth)?\\b|per month|a month)`, 'gi'));
  const monthly = forRent || firstRent(new RegExp(`${NUM}\\s*monthly`, 'gi'));
  const anyPrice = t.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{4,7})(?!\d)/);
  const price = monthly || anyPrice;
  if (price) out.price = Number(price[1].replace(/,/g, ''));

  if (/\bstudio\b/i.test(t) && !/\d+(?:\.\d)?\s*(?:beds?|bd|br|bedrooms?)\b/i.test(t.slice(0, 400))) out.beds = 0;
  const beds = t.match(/(\d+(?:\.\d)?)\s*(?:beds?|bd|br|bedrooms?)\b/i);
  const bedsLabel = t.match(/\bbedrooms?\s*:?\s*\n?\s*(\d+(?:\.\d)?)\s*(?:\n|$)/i);
  if (out.beds == null && bedsLabel) out.beds = Number(bedsLabel[1]);
  if (beds && out.beds == null) out.beds = Number(beds[1]);
  const baths = t.match(/(\d+(?:\.\d)?)\s*(?:baths?|ba|bathrooms?)\b/i);
  const bathsLabel = t.match(/\bbathrooms?\s*:?\s*\n?\s*(\d+(?:\.\d)?)\s*(?:\n|$)/i);
  if (baths) out.baths = Number(baths[1]);
  else if (bathsLabel) out.baths = Number(bathsLabel[1]);
  const sqft = t.match(/(\d{1,2},\d{3}|\d{3,5})\s*(?:ft²|ft2|sq\.?\s?ft\.?|square\s+feet|sqft|sf)(?![a-z0-9])/i);
  if (sqft) out.sqft = Number(sqft[1].replace(/,/g, ''));

  const feeText = t.replace(/[^.\n]*can'?t be charged\s+a broker fee[^.]*\.?/gi, ' ').replace(/[^.\n]*\bif you didn'?t hire a broker[^.]*\.?/gi, ' ');
  if (/\bno[\s-](?:broker(?:'s)?[\s-])?fees?\b/i.test(feeText)) out.no_fee = true;
  else if (/\bbroker(?:'s)?\s+fee\b(?!\s*:\s*(none|no|\$0))/i.test(feeText)) out.no_fee = false;

  const avail = t.match(/\bavailable\s*(?:on|from|:)?\s*(now|immediately|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)/i);
  if (avail) out.available = avail[1].replace(/^\w/, (c) => c.toUpperCase());
  return out;
}

function amenitiesFrom(text) {
  text = String(text).split('\n').filter((l) => !/\b(inquire|ask) about\b|\bpossibility of\b/i.test(l)).join('\n');
  const found = new Set(AMENITIES.filter(([, re]) => re.test(text)).map(([name]) => name));
  for (const [, list] of text.matchAll(/^([A-Za-z ,&/]{3,80}),?\s+included\s*$/gim)) {
    if (!/,|&|\band\b/.test(list)) continue;
    if (/\bgas\b/i.test(list)) found.add('Gas included');
    if (/\belectric/i.test(list)) found.add('Electric included');
    if (/\bheat/i.test(list)) found.add('Heat & hot water included');
    if (/\b(internet|wi-?fi)\b/i.test(list)) found.add('Internet included');
  }
  // An explicit "no" beats a generic "pets allowed" elsewhere on the page.
  if (found.has('No pets')) ['Pets allowed', 'Dogs allowed', 'Cats allowed', 'No dogs'].forEach((a) => found.delete(a));
  if (found.has('No dogs')) found.delete('Dogs allowed');
  return [...found];
}

// Site title conventions, e.g. "123 Main St #4B in East Village, Manhattan | StreetEasy"
function fromTitle(title, source) {
  const out = {};
  if (!title) return out;
  let t = title.split(/\s+[|]\s+/)[0].trim();
  t = t.replace(/\s+-\s+(StreetEasy|Zillow|Trulia|Redfin|Apartments\.com|Realtor\.com)$/i, '');
  t = t.replace(/\s+-\s+(?:[\w-]+\s+){0,3}for (?:rent|sale)\b.*$/i, '');
  // "1094 Madison St Unit 1094 Madison Street" repeats the address as a fake unit.
  t = t.replace(/^(\d+)\s+(\S+)(.*?)\s+unit\s+\1\s+\2\b[^,]*/i, '$1 $2$3');
  const se = t.match(/^(.*?)\s+in\s+([^,]+),\s*([A-Za-z .]+)$/);
  // RentHop: "Studio at Main Street for $2,705 by Asen Grigorov, LIC Rental Expert"
  const rh = t.match(/^(?:studio|\d+(?:\.\d)?\s*(?:bed(?:room)?s?|br)|room)\b.*?\s+at\s+(.+?)\s+for\s+\$[\d,]+/i);
  if (rh) {
    out.title = rh[1].trim();
    out.street = out.title;
  } else if (se) {
    out.title = se[1].trim();
    out.neighborhood = `${se[2].trim()}, ${se[3].trim()}`;
  } else {
    out.title = t;
  }
  out.full = out.title;
  // "1094 Madison St, Brooklyn, NY 11221": keep just the street as the title.
  if (/^\d+\s+\S+.*,\s*[A-Za-z .]+,\s*[A-Z]{2}\b/.test(out.title)) out.title = out.title.split(',')[0].trim();
  const unit = (out.title || '').match(/(?:#|\bunit\s+|\bapt\.?\s+)([A-Za-z0-9-]+)\b/i);
  if (unit) out.unit = unit[1];
  if (source === 'StreetEasy' && /^(rental unit|condo|co-op|townhouse|multi-family)/i.test(out.title)) delete out.title;
  return out;
}

const STREET = '(?:st|street|ave|avenue|rd|road|blvd|boulevard|pl|place|dr|drive|ln|lane|way|ct|court|pkwy|parkway|ter|terrace|sq|square|hwy|highway|cir|circle|plz|plaza|broadway)';
const STATE = '(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])';

// "240 E 55th St, Brooklyn, NY 11203" from free text.
export function addressFromText(text) {
  // [ \t] not \s: "1 of 20\n\nMain Street" (a photo counter) is not "20 Main Street".
  const re = new RegExp(`\\b(\\d{1,6}[A-Za-z]?(?:-\\d+)?[ \\t]+(?:[NSEW]\\.?[ \\t]+)?[A-Za-z0-9.' -]{1,40}?[ \\t]${STREET}\\b\\.?)(?:\\s*(?:#|apt\\.?|unit)\\s*[\\w-]+)?(,\\s*[A-Za-z .'-]{2,30},?\\s*${STATE}(?:\\s+\\d{5})?)?`, 'i');
  const m = String(text || '').slice(0, 5000).match(re);
  return m ? (m[1] + (m[2] || '')).replace(/\s+/g, ' ').trim() : null;
}

// Listing URLs usually carry the address: /240-e-55th-st-brooklyn-ny/abc/
export function addressFromUrl(url) {
  let path;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return null; }
  for (const seg of path.split('/')) {
    const words = seg.split(/[-_]+/).filter(Boolean);
    if (words.length < 3 || !/^\d/.test(words[0])) continue;
    const idx = words.findIndex((w, i) => i > 0 && new RegExp(`^${STREET}$`, 'i').test(w));
    if (idx < 0) continue;
    const cap = (w) => (/^\d/.test(w) ? w.toLowerCase() : w.length <= 1 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase());
    const street = words.slice(0, idx + 1).map(cap).join(' ');
    const rest = words.slice(idx + 1);
    const st = rest.length && new RegExp(`^${STATE}$`, 'i').test(rest.at(-1)) ? rest.pop().toUpperCase() : (rest.length > 1 && /^\d{5}$/.test(rest.at(-1)) && new RegExp(`^${STATE}$`, 'i').test(rest.at(-2)) ? (rest.pop(), rest.pop().toUpperCase()) : null);
    const city = rest.filter((w) => !/^\d/.test(w)).map(cap).join(' ');
    return [street, city, st].filter(Boolean).join(', ');
  }
  return null;
}

const cleanTitle = (s) => (s || '').replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * parts: { url?, title?, meta?, jsonld?: string[], text?, images?: string[] }
 * returns { fields, autofilled }
 */
// A listing that says there is nothing to rent right now.
function bodySaysGone(text) {
  return /\b(no (units?|apartments?|rentals?|homes?) (are )?(currently )?available|this (listing|rental|unit|apartment|home|property) is (no longer available|off[- ]market|currently unavailable)|this (listing|rental|unit|apartment|home) has been (rented|leased|taken|removed))\b/i.test(String(text || ''));
}
function looksUnavailable(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/\b(no (units?|apartments?|rentals?|homes?) (are )?(currently )?available|no availability|no longer available|currently unavailable|off[- ]market|(unit|listing|apartment|home) (is|has been) (rented|leased|taken))\b/i.test(t)) return true;
  return t.length < 40 && /^(not available|unavailable|none available)\b/i.test(t);
}

// A page saved with the browser's Print > Save as PDF has a header line
// ("12/13/26, 11:38 PM <page title>") and a footer with the page link on every page.
export function printedPage(text) {
  const t = String(text || '');
  const head = t.match(/^\s*\d{1,2}\/\d{1,2}\/\d{2,4},\s+\d{1,2}:\d{2}(?:\s*[AP]M)?[ \t]*(.*)$/im);
  if (!head) return null;
  let title = head[1].trim();
  if (!title) title = (t.slice(head.index + head[0].length).match(/^\s*(.+)$/m) || [])[1]?.trim() || '';
  let url = null;
  // The footer line ("https://site/page 1/2") names the page; a banner link may come first.
  const u = t.match(/(https?:\/\/[^\s…]+)[ \t]+\d+\/\d+[ \t]*$/m) || t.match(/https?:\/\/[^\s…]+/);
  if (u) { try { const x = new URL(u[1] || u[0]); x.search = ''; x.hash = ''; url = x.toString(); } catch {} }
  const body = t.split('\n').filter((l) => !/^\s*\d{1,2}\/\d{1,2}\/\d{2,4},\s+\d{1,2}:\d{2}/.test(l) && !/^\s*https?:\/\//.test(l) && l.trim() !== title).join('\n');
  return { title: title || null, url, text: body };
}

// Nearest subway/train stop from the listing's "Transportation" / "Nearby
// transit" section, e.g. Apartments.com "Morgan Avenue (L)  4 min walk  0.2 mi"
// or StreetEasy "L / Morgan Av / 0.22 miles". Returns { transit, transit_min }.
const LINE_TOKEN = /^(?:[A-Z]|[1-7]|SIR|PATH|LIRR)$/;
export function transitFrom(text) {
  const t = String(text || '');
  const HEAD = '(?:transportation|nearby (?:transit|stations?|subways?)|transit \\/ subway|subway stations?|public transit|transit)';
  // Prefer a heading on its own line over the word inside a description.
  const own = t.match(new RegExp(`(?:^|\\n)[ \\t]*${HEAD}[ \\t]*(?:\\n|$)`, 'i'));
  const head = own ? own.index : t.search(new RegExp(`\\b${HEAD}\\b`, 'i'));
  if (head < 0) return {};
  let win = t.slice(head, head + 2500);
  const stop = win.slice(20).search(/\b(?:commuter rail|airports?|shopping centers?|parks and recreation|points of interest|military bases?|colleges|schools)\b/i);
  if (stop >= 0) win = win.slice(0, stop + 20);
  const lines = win.split(/\n+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  let best = null;
  const busOps = new Set();
  lines.forEach((line, i) => {
    if (/\bdrive\b/i.test(line)) return;
    const mi = line.match(/(\d*\.?\d+)\s*(?:mi|miles?)\b/i);
    const walk = line.match(/(\d{1,2})\s*min(?:ute)?s?\.?\s*walk|walk\s*:?\s*(\d{1,2})\s*min/i);
    if (!mi && !walk) return;
    const min = walk ? Number(walk[1] || walk[2]) : Math.max(1, Math.round(Number(mi[1]) * 20));
    if (!(min > 0 && min <= 60)) return;
    // Name: this line before the distance, or the nearest line above that has words.
    let name = line.slice(0, Math.min(...[walk, mi].filter(Boolean).map((m) => m.index))).replace(/\((?:under|about|~)?[^()]*$/i, '').replace(/[\t|•·,-]+$/g, '').trim();
    // Buses aren't subway stops: RentHop puts the route name on the line above.
    // Skip printed-page noise (page numbers, dates, URLs, the page title) between them.
    let above = '';
    for (let j = i - 1; j >= Math.max(0, i - 8) && !above; j--) {
      if (!/^\d+\/\d+$|^https?:|^\d{1,2}\/\d{1,2}\/\d{2,4}\b|\s\|\s/.test(lines[j])) above = lines[j];
    }
    // The operator line under a bus stop marks every later stop it runs too.
    const operator = /\b(?:corporation|authority|transit|mta)\b/i.test(lines[i + 1] || '') ? lines[i + 1] : null;
    if (/\bbus\b/i.test(name) || /\bbus\b/i.test(above)) { if (operator) busOps.add(operator); return; }
    if (operator && busOps.has(operator)) return;
    let lineNames = (name.match(/\(([A-Z0-9, /]+)\)/) || [])[1] || '';
    name = name.replace(/\([^)]*\)/g, '').trim();
    for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
      const up = lines[j];
      if (/(?:mi|miles?|min)\b/i.test(up) || /^(?:transportation|transit|nearby|distance|walk)/i.test(up)) break;
      if (up.split(/[ ,]+/).every((x) => LINE_TOKEN.test(x))) { lineNames ||= up; continue; }
      if (!name) { name = up.replace(/\([^)]*\)/g, '').trim(); lineNames ||= (up.match(/\(([A-Z0-9, /]+)\)/) || [])[1] || ''; }
    }
    const tail = name.split(' ');
    const front = [];
    while (tail.length > 1 && LINE_TOKEN.test(tail[0])) front.push(tail.shift());
    const end = [];
    while (tail.length > 1 && LINE_TOKEN.test(tail[tail.length - 1])) end.unshift(tail.pop());
    lineNames ||= [...front, ...end].join(' ');
    // StreetEasy: "G L at Lorimer St 0.18 miles"
    name = tail.join(' ').replace(/^at\s+/i, '').replace(/\s*-?\s*(?:station|stop)$/i, '').trim();
    if (!name || name.length > 60 || !/[a-z]/i.test(name) || /^(?:walk|distance|transit|subway)/i.test(name)) return;
    const linesTxt = lineNames.replace(/[\s,/]+/g, ' ').trim();
    if (!best || min < best.transit_min) best = { transit: linesTxt ? `${linesTxt} · ${name}` : name, transit_min: min };
  });
  return best || {};
}

export function extractListing(parts) {
  const meta = Object.fromEntries(Object.entries(parts.meta || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const url = parts.url || meta['og:url'] || null;
  const source = url ? sourceFromUrl(url) : null;
  const ld = fromJsonLd(parts.jsonld);
  const pageTitle = parts.title || meta['og:title'] || meta['twitter:title'] || '';
  const titleBits = fromTitle(pageTitle, source);
  const metaDesc = meta['og:description'] || meta.description || meta['twitter:description'] || '';
  let body = String(parts.text || '').slice(0, 60000);
  // Zillow pages (and their PDFs) carry a sidebar of other buildings' cards:
  // "$3,576+ Total monthly price", "Eagle and West | 1 Eagle St", "Swimming pool • Rare in New York".
  if (source === 'Zillow') {
    body = body.split('\n').filter((x) => !/total monthly price|rare in new york|\$[\d, ]+\+|\$[\d,]+\s+(?:studio|\d+\s*bd)\b|^[^|\n]{2,60}\|\s*\d+\s+\w/i.test(x)).join('\n');
  }

  // Priority: structured data > title > meta description > page body.
  const textBits = { ...fromText(body), ...fromText(metaDesc), ...fromText(pageTitle) };
  const f = {};
  const set = (k, ...vals) => { for (const v of vals) if (v != null && v !== '' && !(typeof v === 'number' && Number.isNaN(v))) { f[k] = v; return; } };

  set('title', cleanTitle(ld.title && !/^(apartment|rental|home)$/i.test(ld.title) ? ld.title : null), cleanTitle(titleBits.title));
  // Street from the title, then its locality line on the page: "Main Street\nRoosevelt Island, Manhattan, 10044"
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const loc = titleBits.street && body.match(new RegExp(`${esc(titleBits.street)}[ \\t]*\\n\\s*([A-Z][A-Za-z .'-]+(?:,\\s*[A-Z][A-Za-z .'-]+)*,\\s*(?:${STATE}\\s+)?\\d{5})`));
  if (loc) {
    const placeBits = loc[1].split(/,\s*/).filter((x) => !/^\d{5}$/.test(x));
    if (placeBits.length >= 2) titleBits.neighborhood ||= placeBits.slice(0, 2).join(', ');
  }
  set('address', ld.address, addressFromText(titleBits.full), loc ? `${titleBits.street}, ${loc[1]}` : null, addressFromText(pageTitle), addressFromText(metaDesc), addressFromText(body), url ? addressFromUrl(url) : null);
  set('unit', titleBits.unit);
  // Apartments.com breadcrumb: "New York / Kings County / Brooklyn / Bushwick"
  const crumb = body.match(/\bNew York\s*\/\s*[\w .]+County\s*\/\s*([A-Z][A-Za-z .]*[A-Za-z])\s*\/\s*([A-Z][A-Za-z .'-]*[A-Za-z])/);
  set('neighborhood', titleBits.neighborhood && !/,\s*[A-Z]{2}$/.test(titleBits.neighborhood) ? titleBits.neighborhood : null, crumb ? `${crumb[2]}, ${crumb[1]}` : null, titleBits.neighborhood);
  set('price', ld.price, textBits.price);
  set('beds', ld.beds, textBits.beds);
  set('baths', ld.baths, textBits.baths);
  set('sqft', ld.sqft, textBits.sqft);
  set('no_fee', textBits.no_fee);
  set('available', textBits.available);
  set('image', meta['og:image'], meta['og:image:url'], meta['twitter:image'], ld.image, (parts.images || [])[0]);
  set('description', (ld.description || metaDesc || '').trim().slice(0, 1500) || null);
  if (url) set('url', url);
  if (source) set('source', source);

  // Sanity bounds: drop obvious mis-parses instead of showing them as facts.
  if (f.price != null && (f.price < 200 || f.price > 50_000_000)) delete f.price;
  if (f.beds != null && f.beds > 20) delete f.beds;
  if (f.baths != null && f.baths > 20) delete f.baths;
  if (f.sqft != null && (f.sqft < 80 || f.sqft > 50000)) delete f.sqft;
  if (f.image && !/^https?:\/\//i.test(f.image)) delete f.image;

  const amen = amenitiesFrom([ld.amenityText, metaDesc, body.slice(0, 20000)].filter(Boolean).join('\n'));
  if (amen.length) f.amenities = amen;

  // Terms: lease length, application fee, income rule.
  const terms = [metaDesc, body.slice(0, 30000)].join('\n');
  // "The advertised rate of $2,900/month is the lowest available price, based on a 3 month stay...
  //  If you're looking for a 1-year stay, the rate is $4,810/month." Use the 1-year rent.
  const yearRate = terms.match(/\b(?:1|one)[\s-]*year\s+(?:stay|lease|term)\b[^$\n]{0,40}\$\s?(\d{1,3}(?:,\d{3})+|\d{3,6})/i)
    || terms.match(/\b12[\s-]*month\s+(?:stay|lease|term)\b[^$\n]{0,40}\$\s?(\d{1,3}(?:,\d{3})+|\d{3,6})/i);
  if (yearRate) {
    const y = Number(yearRate[1].replace(/,/g, ''));
    if (y >= 200 && y !== f.price) {
      f.description = [`Advertised $${(f.price || 0).toLocaleString('en-US')}/mo is a short-stay rate; 1-year rent is $${y.toLocaleString('en-US')}/mo.`, f.description].filter(Boolean).join('\n\n').slice(0, 1500);
      f.price = y;
    }
  }
  const lease = terms.match(/\b(\d{1,2})[\s-]*(?:month|mo)s?\.?\s+lease\b|\blease (?:term|length)\s*:?\s*(\d{1,2})\s*(?:months|mo)\b/i);
  if (lease) f.lease_months = Number(lease[1] || lease[2]);
  else if (/\bmonth[\s-]to[\s-]month\b/i.test(terms)) f.lease_months = 0;
  const appFee = terms.match(/\bapplication fee\s*(?:is|of|:)?\s*\$\s?(\d{1,4})\b/i);
  if (appFee) f.app_fee = Number(appFee[1]);
  const incomeX = terms.match(/\b(\d{2})\s?x\s*(?:the\s+)?(?:monthly\s+)?rent\b/i);
  if (incomeX && +incomeX[1] >= 20 && +incomeX[1] <= 100) f.income_x = Number(incomeX[1]);
  if (f.lease_months != null && f.lease_months > 60) delete f.lease_months;
  const tr = transitFrom(body);
  if (tr.transit) Object.assign(f, tr);

  // The page body also holds price history and "similar listings" ("Off market",
  // "No longer available" for past rentals), so only a clear banner counts there.
  if (looksUnavailable(f.description) || looksUnavailable(pageTitle) || bodySaysGone(body.slice(0, 5000))) f.stage = 'unavailable';

  // Unit mentioned in the text, e.g. "Madison Street #3B".
  if (!f.unit && f.address) {
    const name = (f.address.match(/^\d+[A-Za-z]?\s+(?:[NSEW]\.?\s+)?([A-Za-z0-9]+)/) || [])[1];
    const m = name && body.match(new RegExp(`\\b${name}\\s+(?:[A-Za-z]+\\.?\\s+)?(?:#|apt\\.?\\s*|unit\\s+)([0-9][A-Za-z0-9-]{0,4}|[A-Za-z][0-9][A-Za-z0-9-]{0,3})\\b`, 'i'));
    if (m) { f.unit = m[1].toUpperCase(); }
  }
  if (source === 'Housing Connect') {
    const hc = housingConnect(body);
    if (!('beds' in hc)) delete f.beds; // the page's "1 Bedroom" heading isn't this place's size
    Object.assign(f, hc);
  }
  if (!f.title && f.address) f.title = f.address.split(',')[0];
  // Max people: few listings say. Read it when stated, else mark N/A so it
  // doesn't sit as a "Check" item on every import.
  const occ = terms.match(/\b(?:max(?:imum)?|up to|no more than)\s*(?:of\s*)?(\d{1,2})\s*(?:people|persons|occupants|tenants|adults|roommates)\b/i);
  const occDefault = !occ;
  f.max_occupants = occ && +occ[1] >= 1 ? Number(occ[1]) : 99;
  return { fields: f, autofilled: Object.keys(f).filter((k) => !['url', 'source', 'stage'].includes(k) && !(k === 'max_occupants' && occDefault)) };
}

// NYC Housing Connect lottery page: one building, many unit types, each with
// its own rent and household-size range. Price is the lowest rent; the full
// table goes in the description so the group can pick the unit type.
export function housingConnect(body) {
  const lines = body.split('\n').map((x) => x.trim()).filter(Boolean);
  const out = {};
  const addrAt = lines.findIndex((x) => new RegExp(`^\\d{1,6}[A-Za-z]?(?:-\\d+)?\\s+.*\\b${STREET}\\b`, 'i').test(x));
  if (addrAt >= 0) {
    out.address = lines[addrAt].replace(/\s+/g, ' ');
    const name = lines[addrAt - 1];
    if (name && !/housing connect|^nyc$/i.test(name) && name.length < 80) out.title = name;
  }
  const deadline = body.match(/application deadline\s*\n?\s*([A-Z][a-z]+ \d{1,2}, \d{4})/i);
  const tr = body.match(/nearby transit options:?\s*\n?\s*((?:[A-Z0-9]{1,4}[ \t]+)*[A-Z0-9]{1,4})[ \t]*$/im);
  if (tr) { out.transit = tr[1].replace(/\s+/g, ' '); delete out.transit_min; }
  if (/no application fee/i.test(body)) out.app_fee = 0;
  // "Studios / 1 Bedroom / 2 Bedrooms" sections; each row: sizes, income ranges, rent, units.
  const table = body.slice(body.search(/available units/i) >>> 0).replace(/\s+/g, ' ');
  const types = [];
  const secRe = /\b(Studios?|\d+ Bedrooms?)\b(.*?)(?=\b(?:Studios?|\d+ Bedrooms?)\b|$)/gi;
  for (const [, label, rows] of table.matchAll(secRe)) {
    const rowRe = /((?:\b\d\s+)+)((?:\$[\d,]+(?:\.\d\d)?\s*-\s*\$[\d,]+(?:\.\d\d)?\s+)+)\$?([\d,]{3,6})(?:\.\d\d)?\s+(\d{1,4})\b/g;
    const rs = [...rows.matchAll(rowRe)].map((m) => ({ sizes: m[1].trim().split(/\s+/).map(Number), rent: +m[3].replace(/,/g, ''), units: +m[4] }));
    if (!rs.length) continue;
    const beds = /studio/i.test(label) ? 0 : parseInt(label, 10);
    const rents = rs.map((r) => r.rent); const sizes = rs.flatMap((r) => r.sizes);
    types.push({ beds, lo: Math.min(...rents), hi: Math.max(...rents), sMin: Math.min(...sizes), sMax: Math.max(...sizes), units: rs.reduce((a, r) => a + r.units, 0) });
  }
  const money = (n) => `$${n.toLocaleString('en-US')}`;
  if (types.length) {
    out.price = Math.min(...types.map((t) => t.lo));
    if (types.length === 1) out.beds = types[0].beds; // several types: the group picks
  }
  const rows = types.map((t) => `${t.beds ? `${t.beds} BR` : 'Studio'}: ${money(t.lo)}${t.hi > t.lo ? `–${money(t.hi)}` : ''}/mo · household of ${t.sMin}${t.sMax > t.sMin ? `–${t.sMax}` : ''} · ${t.units} units`);
  out.description = [
    `Housing lottery${deadline ? `. Apply by ${deadline[1]}` : ''}. Income limits apply; rent depends on unit type and income band.`,
    rows.join('\n'),
    /tenant pays electricity/i.test(body) ? 'Tenant pays electricity.' : null,
  ].filter(Boolean).join('\n\n').slice(0, 1500);
  return out;
}
