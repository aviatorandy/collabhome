// Address -> map pin. Free services, no API key:
// OpenStreetMap's Nominatim (1 request/second, needs a real User-Agent),
// then the US Census geocoder as a fallback for full US street addresses.
// Results are stored on the listing, so each address is looked up once.

const UA = 'AptPilot/1.0 (apartment hunting board; https://aptpilot.vercel.app)';
const NYC_BOX = '-74.27,40.92,-73.68,40.49'; // bias, not a limit

// "210 Clarkson Avenue #231" + "Flatbush, Brooklyn" -> "210 Clarkson Avenue, Flatbush, Brooklyn"
export function geoQuery(l) {
  const raw = String(l.address || (/^\d/.test(l.title || '') ? l.title : '') || '').trim();
  if (!/^\d/.test(raw)) return null; // needs a street number to be worth a pin
  let q = raw.replace(/\s*(?:#|\bapt\.?|\bunit|\bsuite)\s*[\w-]+/gi, '').replace(/\s+,/g, ',').replace(/\s{2,}/g, ' ').trim();
  if (!q.includes(',')) q += l.neighborhood ? `, ${l.neighborhood}` : ', New York, NY';
  return q.slice(0, 200);
}

async function getJson(url, fetchImpl, ms = 4000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: ctl.signal });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally { clearTimeout(t); }
}

export async function geocode(q, fetchImpl = fetch) {
  const n = await getJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&viewbox=${NYC_BOX}&q=${encodeURIComponent(q)}`, fetchImpl);
  if (Array.isArray(n) && n[0]) return { lat: Number(n[0].lat), lng: Number(n[0].lon) };
  const c = await getJson(`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(q)}`, fetchImpl);
  const m = c?.result?.addressMatches?.[0]?.coordinates;
  if (m) return { lat: Number(m.y), lng: Number(m.x) };
  return null;
}
