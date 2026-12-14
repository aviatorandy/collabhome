import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 12000;

const HEADERS = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'en-US,en;q=0.9',
};

function isPrivateIp(ip) {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v.startsWith('::ffff:')) return isPrivateIp(v.slice(7));
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new FetchError('That does not look like a valid link.'); }
  if (!/^https?:$/.test(u.protocol)) throw new FetchError('Only http(s) links can be imported.');
  const addrs = isIP(u.hostname) ? [{ address: u.hostname }] : await lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw new FetchError(`Could not resolve ${u.hostname}.`);
  if (addrs.some((a) => isPrivateIp(a.address))) throw new FetchError('Private network addresses cannot be imported.');
  return u;
}

export class FetchError extends Error {
  constructor(message, { blocked = false, status = null } = {}) {
    super(message);
    this.blocked = blocked;
    this.status = status;
  }
}

// Listing sites (StreetEasy, Zillow, Apartments.com) often serve a bot check
// instead of the page. Detect that so the UI can offer the bookmarklet.
function looksBlocked(status, html) {
  if ([401, 403, 405, 429, 503].includes(status)) return true;
  return /px-captcha|perimeterx|captcha-delivery|cf-challenge|Access to this page has been denied|are you a robot|Pardon Our Interruption|verify you are a human|Request unsuccessful\. Incapsula/i.test(html.slice(0, 20000));
}

export async function fetchPage(rawUrl) {
  let url = await assertPublicUrl(rawUrl);
  for (let hop = 0; hop < 5; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(url, { headers: HEADERS, redirect: 'manual', signal: ctrl.signal });
    } catch (e) {
      clearTimeout(timer);
      throw new FetchError(e.name === 'AbortError' ? 'The site took too long to respond.' : `Could not reach ${url.hostname}.`, { blocked: true });
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      clearTimeout(timer);
      url = await assertPublicUrl(new URL(res.headers.get('location'), url).toString());
      continue;
    }
    const reader = res.body?.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_BYTES) { await reader.cancel(); break; }
        chunks.push(value);
      }
    } finally {
      clearTimeout(timer);
    }
    const html = Buffer.concat(chunks).toString('utf8');
    if (looksBlocked(res.status, html)) {
      throw new FetchError(`${url.hostname} blocked our server from reading the page (HTTP ${res.status}).`, { blocked: true, status: res.status });
    }
    if (!res.ok) throw new FetchError(`${url.hostname} returned HTTP ${res.status}.`, { status: res.status });
    return { html, finalUrl: url.toString() };
  }
  throw new FetchError('Too many redirects.');
}
