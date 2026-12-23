// AptPilot client: plain DOM, no build step.
import { findDupes, unitLabel } from './dedupe.js';
import { CRITERIA, KEY_AMENITIES, amenityState, setAmenities, rankListings, looksUnavailable, INCOME_X_DEFAULT, dayNum } from './score.js';

// ---------- tiny helpers ----------
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $app = () => document.getElementById('app');
const fmtMoney = (n) => (n == null ? '' : '$' + Math.round(n).toLocaleString());
const fmtNum = (n) => (n == null ? '' : Number(n).toLocaleString());
const bedsLabel = (b) => (b == null ? null : b === 0 ? 'Studio' : `${fmtNum(b)} bd`);
const safeUrl = (u) => (u && /^https?:\/\//i.test(u) ? u : null);
const timeAgo = (iso) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

// Signed-in account (from /api/me), or null. A signed-in person's name is their account name.
let account = null;
let signInReady = true; // false until email sending is set up on the server
const me = {
  get name() { return account?.name || localStorage.getItem('ch:name') || ''; },
  set name(v) { localStorage.setItem('ch:name', v); },
};
async function loadMe() {
  try { const r = await fetch('/api/me'); const d = await r.json(); signInReady = d.signIn !== false; account = d.user; account && (account.boards = d.boards); } catch { account = null; }
  if (account?.name) localStorage.setItem('ch:name', account.name);
  return account;
}
function rememberBoard(board) {
  if (/^Example · /.test(board.name || '')) return;
  const list = JSON.parse(localStorage.getItem('ch:boards') || '[]').filter((b) => b.id !== board.id);
  list.unshift({ id: board.id, name: board.name });
  localStorage.setItem('ch:boards', JSON.stringify(list.slice(0, 12)));
}

async function api(method, path, body) {
  const raw = body instanceof Blob;
  const res = await fetch(path, {
    method,
    headers: { 'content-type': raw ? body.type : 'application/json', 'x-user': encodeURIComponent(me.name) },
    body: raw ? body : body ? JSON.stringify({ user: me.name, ...body }) : undefined,
  });
  // Show your own changes right away instead of waiting for the next poll.
  if (method !== 'GET' && state.boardId && res.ok) { clearTimeout(api.t); api.t = setTimeout(() => refresh().catch(() => {}), 60); }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `Request failed (${res.status})`); Object.assign(e, data);
    if (data.needLogin && method !== 'GET') showSignIn({ why: data.error });
    else if (data.needName) askName();
    else if (data.viewOnly) toast(data.error);
    throw e;
  }
  return data;
}

// ---------- modal plumbing ----------
let openModal = null;
function showModal(content, { drawer = false, onClose } = {}) {
  closeModal();
  const box = h('div', { class: 'modal', role: 'dialog' }, content);
  const ov = h('div', { class: 'overlay' + (drawer ? ' drawer' : ''), onmousedown: (e) => { if (e.target === ov) closeModal(); } }, box);
  document.body.append(ov);
  document.body.style.overflow = 'hidden';
  openModal = { ov, onClose };
  const first = box.querySelector('input, textarea');
  if (first && !drawer) first.focus();
  return box;
}
function closeModal() {
  if (!openModal) return;
  const { ov, onClose } = openModal;
  openModal = null;
  ov.remove();
  document.body.style.overflow = '';
  onClose?.();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function askName() {
  return new Promise((resolve) => {
    const input = h('input', { placeholder: 'E.g. Andy', value: me.name, maxlength: 40 });
    const save = async () => {
      const v = input.value.trim();
      if (!v) return input.focus();
      if (account) {
        try { account = { ...account, ...(await api('PATCH', '/api/me', { name: v })).user }; } catch (e) { return toast(e.message); }
      }
      me.name = v;
      closeModal();
      resolve(v);
      if (state.board) joinBoard().then(refresh);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    showModal([
      h('h2', {}, 'What should we call you?'),
      h('p', { class: 'muted small' }, account ? 'Your name shows on your votes, notes and reviews on every board.' : 'Your name shows on your votes, comments, reviews and ranking. No account needed.'),
      input,
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: save }, 'Continue')),
    ]);
  });
}
async function ensureName() {
  if (account) return account.name || askName();
  return me.name || askName();
}

// ---------- sign in ----------
function showSignIn({ why } = {}) {
  return new Promise((resolve) => {
    const email = h('input', { type: 'email', placeholder: 'you@email.com', autocomplete: 'email', inputmode: 'email' });
    const code = h('input', { placeholder: '6-digit code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, class: 'code-input' });
    const msg = h('p', { class: 'muted small' });
    const body = h('div', {});
    const step1 = () => body.replaceChildren(
      h('h2', {}, 'Sign in'),
      h('p', { class: 'muted small' }, why || 'Your boards on every device, and only people you invite can edit.'),
      email,
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), h('button', { class: 'primary', onclick: send }, 'Email me a code')));
    const send = async () => {
      const v = email.value.trim();
      if (!v) return email.focus();
      try {
        const r = await api('POST', '/api/auth/start', { email: v, next: location.pathname + location.search });
        if (r.dev) console.log('dev sign-in code', r.dev.code);
      } catch (e) { return toast(e.message); }
      body.replaceChildren(
        h('h2', {}, 'Check your email'),
        h('p', { class: 'muted small' }, `We sent a code to ${v}. Type it here, or tap the link in the email.`),
        code, msg,
        h('div', { class: 'row', style: 'margin-top:14px;justify-content:space-between' }, h('button', { onclick: step1 }, '← Different email'), h('button', { class: 'primary', onclick: verify }, 'Sign in')));
      code.focus();
    };
    const verify = async () => {
      try { await api('POST', '/api/auth/verify', { email: email.value.trim(), code: code.value }); } catch (e) { msg.textContent = e.message; return; }
      closeModal();
      await afterSignIn();
      resolve(account);
    };
    email.addEventListener('keydown', (e) => { if (e.key === 'Enter') send(); });
    code.addEventListener('input', () => { if (code.value.replace(/\D/g, '').length === 6) verify(); });
    step1();
    showModal(body);
  });
}
async function afterSignIn() {
  await loadMe();
  if (account && !account.name) await askName();
  toast(`Signed in as ${account?.name || account?.email}`);
  if (state.boardId) { await joinBoard().catch(() => {}); await refresh(); } else loadMe().finally(route);
}
async function signOut() {
  await api('POST', '/api/auth/logout');
  account = null;
  toast('Signed out');
  route();
}
function accountButton() {
  return account
    ? h('button', { class: 'pill acct', title: account.email, onclick: () => showModal([
      h('h2', {}, account.name || 'Your account'), h('p', { class: 'muted small' }, `Signed in as ${account.email}`),
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:space-between' },
        h('button', { onclick: () => { closeModal(); askName(); } }, 'Change name'),
        h('button', { onclick: () => { closeModal(); signOut(); } }, 'Sign out'))]) }, account.name || 'Account')
    : signInReady ? h('button', { class: 'pill', onclick: () => showSignIn() }, 'Sign in') : null;
}
async function renderLogin() {
  const q = new URLSearchParams(location.search);
  $app().replaceChildren(h('div', { class: 'landing' }, h('div', { class: 'logo' }, 'aptpilot'), h('p', { style: 'margin-top:40px' }, 'Signing you in…')));
  try {
    await api('POST', '/api/auth/verify', { token: q.get('t') });
  } catch (e) {
    $app().replaceChildren(h('div', { class: 'landing' }, h('div', { class: 'logo' }, 'aptpilot'), h('h2', {}, 'That link expired'), h('p', {}, e.message), h('button', { class: 'primary pill', onclick: () => { history.replaceState({}, '', '/'); showSignIn(); route(); } }, 'Send a new one')));
    return;
  }
  const next = /^\/[^/]/.test(q.get('next') || '') ? q.get('next') : '/';
  history.replaceState({}, '', next);
  await loadMe();
  if (account && !account.name) await askName();
  route();
}

// ---------- app state ----------
const state = { boardId: null, board: null, listings: [], rankings: {}, members: [], tab: ['board', 'table'].includes(localStorage.getItem('ch:tab')) ? 'rank' : localStorage.getItem('ch:tab') || 'rank', sort: localStorage.getItem('ch:sort') || 'best', openId: null, version: null };

function route() {
  const m = location.pathname.match(/^\/b\/([a-z0-9]+)/);
  if (m) loadBoard(m[1]);
  else if (location.pathname === '/save') {
    // From the general 1-click button: send the page to the board opened last.
    const last = JSON.parse(localStorage.getItem('ch:boards') || '[]')[0] || (account?.boards || [])[0];
    if (last) { history.replaceState({}, '', `/b/${last.id}${location.hash}`); loadBoard(last.id); }
    else { history.replaceState({}, '', '/'); renderHome(); toast('Start a board first, then save listings to it.'); }
  } else if (location.pathname === '/login') renderLogin();
  else if (location.pathname === '/feedback') renderFeedbackPage();
  else renderHome();
}

// ---------- home ----------
// Home page: the 1-click save button, front and center. Saves to the board opened last.
function homeSaveBox() {
  saveGeneral = true;
  const code = bookmarkletCode();
  const iphone = isIphone();
  return h('div', { class: 'home-save' },
    h('div', { class: 'hs-head' }, h('span', { class: 'hs-i' }, '🔖'),
      h('div', {}, h('b', {}, 'Bookmark this to add any apartment automatically'),
        h('p', { class: 'muted small' }, 'On StreetEasy, Zillow, Apartments.com, RentHop and more: one tap saves the price, beds, photos and address to your board.'))),
    h('div', { class: 'hs-actions' },
      iphone ? null : h('a', { class: 'bookmarklet', href: code, title: 'Drag me to your bookmarks bar', onclick: (e) => { e.preventDefault(); showBookmarklet({ general: true }); } }, '＋ AptPilot'),
      iphone ? null : h('span', { class: 'muted small' }, '← drag to your bookmarks bar'),
      h('button', { class: iphone ? 'pill' : 'pill small', onclick: () => showBookmarklet({ general: true }) }, iphone ? 'Add to my Share menu →' : 'How it works')));
}

function renderHome() {
  const name = h('input', { placeholder: 'Name your search, e.g. Brooklyn 1BR', maxlength: 500, 'aria-label': 'Name your search' });
  const create = async () => {
    await ensureName();
    const v = name.value.trim();
    // Someone pasting a listing link here wants to add it, not name the board after it.
    if (isLink(v)) sessionStorage.setItem('ch:pendingAdd', v);
    const b = await api('POST', '/api/boards', { name: !v || isLink(v) ? 'Our apartment hunt' : v });
    history.pushState({}, '', `/b/${b.id}`);
    route();
  };
  const example = async (e) => {
    e.preventDefault();
    e.target.textContent = 'Opening…';
    const b = await api('POST', '/api/demo', {});
    history.pushState({}, '', `/b/${b.id}`);
    route();
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  const mine = (account?.boards || []).map((b) => ({ id: b.id, name: b.name }));
  const recent = [...mine, ...JSON.parse(localStorage.getItem('ch:boards') || '[]').filter((b) => !mine.some((m) => m.id === b.id))].filter((b) => !isExample(b.name));
  const boardsBox = h('div', { class: 'home-boards' });

  const mini = (img, title, meta, badge, color) => h('div', { class: 'mini' },
    h('div', { class: 'mini-img', style: `background-image:url(${img})` }, badge ? h('span', { class: 'mini-badge', style: `background:${color}` }, badge) : null),
    h('div', {}, h('b', {}, title), h('div', { class: 'muted small' }, meta)));

  $app().replaceChildren(h('div', { class: 'landing' },
    h('div', { class: 'topbar' }, h('div', { class: 'logo' }, 'aptpilot'), accountButton()),
    h('section', { class: 'hero' },
      h('div', { class: 'hero-copy' },
        h('h1', {}, 'Your apartment search on autopilot.'),
        h('p', { class: 'lede' }, 'Save listings from anywhere, automatically rank them by your must-haves, and track every apartment together.'),
        h('div', { class: 'start' }, name, h('button', { class: 'primary pill', onclick: create }, 'Start a board →')),
        h('a', { class: 'example-link', href: '#', onclick: example }, 'See an example board ↗'),
        homeSaveBox(),
        boardsBox),
      h('div', { class: 'hero-art', 'aria-hidden': 'true' },
        mini('/demo/1.svg', '418 Bergen St', '$3,150 · 1 bd · Park Slope', '🗓 Tour Sat 11 AM', '#0d0d0f'),
        mini('/demo/2.svg', '77 Clinton Ave', '$2,890 · 1 bd · Clinton Hill', '👀 Toured', '#0d0d0f'),
        mini('/demo/4.svg', '55 Wythe Ave', '$3,600 · 1 bd · Williamsburg', '📝 Applied', '#0d0d0f'),
        h('div', { class: 'bubble b1' }, h('span', { class: 'avatar' }, 'J'), 'laundry in the unit!! 😍'),
        h('div', { class: 'bubble b2 me' }, 'booking a tour for sat', h('span', { class: 'avatar me' }, 'S')))),
    h('section', { class: 'explain' },
      [['🔗', 'Save from anywhere', 'Paste a listing link from any rental site, or a PDF from your phone.'],
        ['💘', 'Find your matches', 'Set your must-haves once. Every place gets ranked against them.'],
        ['🔑', 'Get the keys', 'Track tours, applications and decisions together.']]
        .map(([i, t, d]) => h('div', {}, h('div', { class: 'explain-i' }, i), h('b', {}, t), h('p', { class: 'muted small' }, d)))),
    h('p', { class: 'muted small foot' }, '📱 On iPhone: Share → Add to Home Screen to use AptPilot like an app.'),
  ));
  if (recent.length) loadHomeBoards(recent, boardsBox);
}
const isExample = (n) => /^Example · /.test(n || '');

function daysUntil(ymd) {
  if (!ymd) return null;
  const s = String(ymd);
  const d = new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((d - t) / 86400000);
}

async function loadHomeBoards(recent, boardsBox) {
  const states = (await Promise.all(recent.map((b) => fetch(`/api/boards/${b.id}`, { headers: { 'x-user': encodeURIComponent(me.name) } })
    .then((r) => (r.ok ? r.json() : null)).catch(() => null)))).filter(Boolean);
  const now = Date.now();
  const icons = ['🏡', '🗽', '🌇', '🌳', '🏙', '🌉'];
  const rows = states.map((s, i) => {
    const b = s.board;
    const live = s.listings.filter((l) => l.status === 'approved' && !['passed', 'unavailable'].includes(l.stage));
    const tours = live.filter((l) => l.tour_at && new Date(l.tour_at).getTime() > now).length;
    const applied = live.filter((l) => ['applied', 'approved', 'signed'].includes(l.stage)).length;
    const bits = [`${live.length} saved`, tours ? `${tours} tour${tours > 1 ? 's' : ''}` : null, applied ? `${applied} applied` : null].filter(Boolean);
    return h('a', { class: 'board-row', href: `/b/${b.id}` },
      h('span', { class: 'board-ico' }, icons[i % icons.length]),
      h('b', { class: 'board-name-cell' }, b.name),
      h('span', { class: 'muted small' }, bits.join(' · ')),
      h('span', { class: 'board-go' }, '→'));
  });
  boardsBox.replaceChildren(...(states.length ? [h('h4', {}, 'Your boards'), h('div', { class: 'board-rows' }, rows)] : []));
}

// ---------- rental documents ----------
const DOC_LIST = [['paystubs', 'Last 2 pay stubs'], ['taxes', 'Last tax return or W-2'], ['bank', 'Last 2 bank statements'], ['id', 'Photo ID'], ['employer', 'Employment or offer letter'], ['guarantor', 'Guarantor docs (if using one)']];
function showDocs() {
  const docs = state.board.docs || {};
  const people = [...new Set([...state.members, me.name].filter(Boolean))];
  const body = h('div', {});
  const draw = () => body.replaceChildren(...people.map((p) => {
    const have = new Set(docs[p] || []);
    const mine = p === me.name;
    return h('div', { class: 'doc-person' },
      h('h4', {}, mine ? `${p} (you)` : p, h('span', { class: 'muted small' }, ` · ${have.size}/${DOC_LIST.length} ready`)),
      DOC_LIST.map(([k, label]) => h('label', { class: 'doc-row' + (mine ? '' : ' ro') },
        h('input', { type: 'checkbox', checked: have.has(k), disabled: !mine, onchange: async (e) => {
          e.target.checked ? have.add(k) : have.delete(k);
          docs[p] = [...have];
          draw();
          await api('PATCH', `/api/boards/${state.boardId}`, { docs: { [p]: docs[p] } }).catch((err) => toast(err.message));
        } }), label)));
  }));
  draw();
  showModal([
    h('h2', {}, '📄 Rental documents'),
    h('p', { class: 'muted small' }, 'Good places go fast. Have these ready before you tour so you can apply the same day. Tick yours off; everyone sees who is ready.'),
    body,
    h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: closeModal }, 'Done')),
  ]);
}

// ---------- board ----------
// Serverless hosts can't hold live connections, so open tabs poll a tiny
// version number and only refetch the board when it changes.
let pollTimer = null;
let seenBuild = null;
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (document.hidden || !state.boardId) return;
    try {
      const { version, build } = await api('GET', `/api/boards/${state.boardId}/version`);
      // A new version of the app was deployed: reload so nobody keeps using old screens.
      // Wait until no form or panel is open so nothing being typed is lost.
      if (build && seenBuild && build !== seenBuild && !openModal) { location.reload(); return; }
      seenBuild ||= build;
      if (version !== state.version) await refresh();
    } catch { /* offline for a moment; try again next tick */ }
  }, 4000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.boardId) refresh().catch(() => {}); });

const access = () => state.access || { owned: false, role: 'editor', people: [] };
const canEditBoard = () => ['owner', 'editor'].includes(access().role);
const inviteKey = () => `ch:invite:${state.boardId}`;
async function joinBoard() {
  if (!state.boardId) return;
  const a = access();
  if (a.owned) {
    const invite = sessionStorage.getItem(inviteKey());
    if (a.role || !invite || !account?.name) return;
    try { await api('POST', `/api/boards/${state.boardId}/members`, { invite }); toast('You joined this board'); } catch {}
    sessionStorage.removeItem(inviteKey());
    return;
  }
  if (me.name && !state.members.includes(me.name)) await api('POST', `/api/boards/${state.boardId}/members`, {});
}

async function loadBoard(id) {
  state.boardId = id;
  const inv = new URLSearchParams(location.search).get('invite');
  if (inv) { sessionStorage.setItem(`ch:invite:${id}`, inv); history.replaceState({}, '', location.pathname + location.hash); }
  try {
    await refresh();
  } catch (e) {
    const msg = e.message?.includes('database') || e.message?.includes('Database') ? e.message : 'This board doesn’t exist, or the link was copied incompletely.';
    $app().replaceChildren(h('div', { class: 'hero-home' }, h('h1', {}, 'Can’t open this board'), h('p', {}, msg), h('p', {}, h('a', { href: '/' }, 'Go home'))));
    return;
  }
  rememberBoard(state.board);
  markSeen(id);
  if (!isExample(state.board.name)) {
    if (!access().owned) await ensureName();
    else if (!access().role && sessionStorage.getItem(inviteKey()) && !account) await showSignIn({ why: 'You were invited to this board. Sign in to join.' });
    await joinBoard();
  }
  await refresh();
  startPolling();
  handleImportHash();
  const jump = location.hash.match(/^#(l(\d+)|docs|review)$/);
  if (jump) {
    history.replaceState({}, '', location.pathname);
    if (jump[2]) openDetail(+jump[2]);
    else if (jump[1] === 'docs') showDocs();
    else { state.tab = 'review'; render(); }
  }
  const pendingAdd = sessionStorage.getItem('ch:pendingAdd');
  if (pendingAdd) { sessionStorage.removeItem('ch:pendingAdd'); showAdd(pendingAdd); }
}

async function refresh() {
  const data = await api('GET', `/api/boards/${state.boardId}`);
  Object.assign(state, { board: data.board, listings: data.listings, rankings: data.rankings, members: data.members, access: data.access, version: data.board.version });
  document.title = `${data.board.name} · AptPilot`;
  render();
}

// ---------- what's new since your last visit ----------
// The last visit time lives on this device. Within one tab session we keep the
// previous visit's time, so reloading doesn't wipe the dots.
function markSeen(id) {
  const k = `ch:seen:${id}`;
  const prev = sessionStorage.getItem(k + ':before') ?? localStorage.getItem(k) ?? '';
  sessionStorage.setItem(k + ':before', prev);
  state.seenBefore = prev ? new Date(prev) : null;
  const save = () => localStorage.setItem(k, new Date().toISOString());
  save();
  if (!markSeen.bound) { markSeen.bound = true; addEventListener('pagehide', () => state.boardId && localStorage.setItem(`ch:seen:${state.boardId}`, new Date().toISOString())); }
}
const openedKey = () => `ch:opened:${state.boardId}`;
const opened = () => new Set(JSON.parse(sessionStorage.getItem(openedKey()) || '[]'));
function markOpened(id) { const s = opened(); s.add(id); sessionStorage.setItem(openedKey(), JSON.stringify([...s])); }
function whatsNew(l) {
  const since = state.seenBefore;
  if (!since || isExample(state.board?.name) || opened().has(l.id)) return [];
  const fresh = (t, who) => t && new Date(t) > since && who !== me.name;
  const out = [];
  if (fresh(l.created_at, l.added_by)) out.push(`New place from ${l.added_by || 'someone'}`);
  else if (fresh(l.stage_at, l.stage_by)) out.push(`${l.stage_by || 'Someone'} moved it to ${stageLabel(l.stage)}`);
  const cs = (l.comments || []).filter((c) => fresh(c.created_at, c.user));
  if (cs.length) out.push(`${[...new Set(cs.map((c) => c.user))].join(', ')} commented`);
  const rs = (l.reviews || []).filter((r) => fresh(r.updated_at, r.user));
  if (rs.length) out.push(`${[...new Set(rs.map((r) => r.user))].join(', ')} reviewed`);
  if (!fresh(l.created_at, l.added_by) && (l.photos || []).some((p) => fresh(p.created_at, p.user))) out.push('New photo');
  return out;
}
const newDot = (l) => { const n = whatsNew(l); return n.length ? h('span', { class: 'new-dot', title: n.join('\n') }) : null; };

const approved = () => state.listings.filter((l) => l.status === 'approved');
const pending = () => state.listings.filter((l) => l.status === 'pending');
const archived = () => state.listings.filter((l) => l.status === 'archived');

function myOrder() {
  const live = approved();
  const ids = new Set(live.map((l) => l.id));
  const mine = (state.rankings[me.name] || []).filter((id) => ids.has(id));
  const seen = new Set(mine);
  const rest = live.filter((l) => !seen.has(l.id)).map((l) => l.id);
  return { ranked: mine, unranked: rest, all: [...mine, ...rest] };
}

function ranked() {
  return rankListings(approved(), { criteria: state.board.criteria || {}, members: state.members, rankings: state.rankings });
}

// For "Furthest along": later pipeline stage first; within a stage the group's
// thumbs decide: mostly 👍, then no votes yet, then even/😐, then mostly 👎.
const stageRank = (l) => Math.max(0, PIPE.findIndex(([k]) => k === (l.stage || 'interested')));
const netVotes = (l) => l.votes.reduce((n, v) => n + Math.sign(v.value), 0);
const voteRank = (l) => (!l.votes.length ? 1 : netVotes(l) > 0 ? 0 : netVotes(l) < 0 ? 3 : 2);
const SORTS = {
  best: ['Best match', null],
  progress: ['Furthest along, then 👍', (a, b) => stageRank(b.l) - stageRank(a.l) || voteRank(a.l) - voteRank(b.l) || netVotes(b.l) - netVotes(a.l)],
  fit: ['Criteria fit', (a, b) => (a.fails.length > 0) - (b.fails.length > 0) || (b.fit ?? -1) - (a.fit ?? -1)],
  votes: ['Group drag ranking', (a, b) => (a.avgPos ?? 1e9) - (b.avgPos ?? 1e9) || b.opinion - a.opinion],
  price: ['Price, low to high', (a, b) => (a.l.price ?? 1e12) - (b.l.price ?? 1e12)],
  sqft: ['Size, largest first', (a, b) => (b.l.sqft ?? -1) - (a.l.sqft ?? -1)],
  newest: ['Newest first', (a, b) => b.l.id - a.l.id],
};

// Everything that isn't "add a place" sits in one menu, so the header stays calm.
function boardMenu() {
  const go = (fn) => () => { menu.open = false; fn(); };
  const archivedN = state.listings.filter((l) => l.status === 'archived').length;
  const item = (label, fn, extra) => h('button', { class: 'menu-item', onclick: go(fn) }, label, extra ? h('span', { class: 'muted small' }, extra) : null);
  const menu = h('details', { class: 'board-menu' },
    h('summary', { class: 'pill', title: 'More', 'aria-label': 'More' }, '•••'),
    h('div', { class: 'menu-pop' },
      item('People & sharing', shareBoard),
      item('Criteria', showCriteria),
      item('Docs checklist', showDocs),
      canEditBoard() ? item('1-click save button', showBookmarklet) : null,
      item('Archived', () => { state.tab = 'archived'; render(); }, archivedN ? String(archivedN) : null),
      h('div', { class: 'menu-sep' }),
      account ? item(account.name || 'Your account', () => accountButton().click(), account.email) : signInReady ? item('Sign in', () => showSignIn()) : null,
      item('All boards', () => { location.href = '/'; })));
  return menu;
}
document.addEventListener('click', (e) => document.querySelectorAll('.board-menu[open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; }));
const backToPicks = (title) => h('div', { class: 'row', style: 'margin-bottom:12px;gap:12px' },
  h('button', { class: 'small ghost', onclick: () => { state.tab = 'rank'; localStorage.setItem('ch:tab', 'rank'); render(); } }, '← Top picks'),
  h('b', {}, title));

function render() {
  if (!state.board) return;
  const nameInput = h('input', { class: 'board-name', value: isLink(state.board.name) ? '' : state.board.name, placeholder: 'Name this board', maxlength: 120, title: 'Rename board' });
  nameInput.addEventListener('change', () => api('PATCH', `/api/boards/${state.boardId}`, { name: nameInput.value.trim() || state.board.name }));

  if (state.tab === 'review' && !pending().length) state.tab = 'rank';
  const tabs = [
    ['rank', 'Top picks'],
    ['pipeline', 'Pipeline'],
    ['map', 'Map'],
    pending().length ? ['review', 'Check imports', pending().length] : null,
  ];
  // "My order" lives inside Top picks; Archived is in the ⋯ menu.
  const activeTab = state.tab === 'mine' ? 'rank' : state.tab;
  const tabEl = h('div', { class: 'tabs' }, tabs.filter(Boolean).map(([k, label, count]) => h('button', {
    class: activeTab === k ? 'active' : '', onclick: () => { state.tab = k; localStorage.setItem('ch:tab', k); render(); },
  }, label, count ? h('span', { class: 'count' }, count) : null)));

  const hadFocus = document.activeElement === searchBox;
  const body = h('div', { id: 'tabbody' }, searchQ() ? renderSearch() : renderTab());
  $app().replaceChildren(
    h('header', { class: 'top' }, h('div', { class: 'inner' },
      h('a', { class: 'brand', href: '/' }, '🏠'),
      nameInput,
      h('div', { class: 'members', title: 'People on this board', onclick: shareBoard, style: 'cursor:pointer' }, state.members.map((m) => h('span', { class: 'avatar' + (m === me.name ? ' me' : ''), title: m }, m.slice(0, 1).toUpperCase()))),
      h('span', { class: 'spacer' }),
      account || !signInReady ? null : h('span', { class: 'hide-sm' }, accountButton()),
      boardMenu(),
      canEditBoard() ? h('button', { class: 'primary pill', onclick: () => showAdd() }, '+ Add place') : null,
    )),
    h('main', {}, access().owned && !canEditBoard() ? h('div', { class: 'example-bar' },
      h('span', {}, access().role === 'viewer' ? '👀 You can view this board. The owner can give you edit access.' : account ? '👀 View only. Ask the owner for an invite link to edit.' : '👀 View only. Sign in if you’re on this board.'),
      account ? null : h('button', { class: 'primary pill', onclick: () => showSignIn() }, 'Sign in')) : null,
      isExample(state.board.name) ? h('div', { class: 'example-bar' }, h('span', {}, '👀 This is an example board. Click around, vote, move places along.'), h('a', { class: 'primary pill', href: '/' }, 'Start your own →')) : null, h('div', { class: 'tabs-row' }, searchWrap, tabEl), body),
  );
  if (hadFocus) { searchBox.focus(); }
  if (state.openId) {
    const l = state.listings.find((x) => x.id === state.openId);
    if (l && openModal?.listingId === l.id) openModal.refresh?.(l);
  }
}

// A live Google map of one place, inside its detail view. Kept per address so
// the board's refreshes don't reload it while someone is panning around.
const placeMaps = new Map();
// Hidden until someone taps "Show map"; that choice is remembered on this device.
function placeMap(l) {
  if (!l.address) return null;
  const street = l.address.replace(/\s*(#|\b(apt|unit|suite)\b\.?)\s*[\w-]+\s*$/i, '').replace(/\s*(#|\b(apt|unit|suite)\b\.?)\s*[\w-]+\s*,/i, ',');
  const q = /,/.test(street) ? street : `${street}, ${l.neighborhood || 'New York, NY'}`;
  const key = `${l.id}|${q}`;
  if (placeMaps.has(key)) return placeMaps.get(key);
  const frame = h('div', { class: 'place-map-frame' });
  const toggle = h('button', { class: 'small ghost' });
  const show = (on) => {
    localStorage.setItem('ch:placeMap', on ? '1' : '0');
    toggle.textContent = on ? 'Hide map' : 'Show map';
    if (on && !frame.firstChild) frame.append(h('iframe', { src: `https://www.google.com/maps?q=${encodeURIComponent(q)}&z=15&output=embed`, loading: 'lazy', referrerpolicy: 'no-referrer-when-downgrade', title: `Map of ${l.address}`, allowfullscreen: '' }));
    frame.hidden = !on;
  };
  toggle.onclick = () => show(frame.hidden);
  show(localStorage.getItem('ch:placeMap') === '1');
  const el = h('div', { class: 'place-map' },
    h('div', { class: 'row', style: 'gap:12px' }, toggle,
      h('a', { class: 'small', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Google Maps ↗')),
    frame);
  placeMaps.set(key, el);
  return el;
}

// ---------- map view: list on the left, price pins on the right ----------
// The map element and Leaflet instance survive re-renders (the board refreshes
// every few seconds), so zoom and position don't reset while you look around.
const mapEl = h('div', { class: 'map' });
const mapState = { map: null, pins: new Map(), fitted: '', geocoding: false, selected: null, loading: null };
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  return (mapState.loading ||= new Promise((ok, fail) => {
    document.head.append(h('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' }));
    const sc = h('script', { src: '/vendor/leaflet/leaflet.js' });
    sc.onload = () => ok(window.L); sc.onerror = fail;
    document.head.append(sc);
  }));
}
const shortPrice = (p) => (p >= 10000 ? `$${Math.round(p / 1000)}k` : p >= 1000 ? `$${(p / 1000).toFixed(1).replace(/\.0$/, '')}k` : `$${p}`);
function showOnMap(id) { state.tab = 'map'; mapState.selected = id; render(); }
async function geocodeMissing() {
  if (mapState.geocoding || !state.listings.some((l) => l.status !== 'archived' && l.geo_q == null)) return;
  mapState.geocoding = true;
  try {
    for (let i = 0; i < 10; i++) {
      const r = await api('POST', `/api/boards/${state.boardId}/geocode`);
      await refresh();
      if (!r?.remaining || !r.looked_up) break;
    }
  } catch {} finally { mapState.geocoding = false; }
}
function selectPin(id, { pan = false } = {}) {
  mapState.selected = id;
  for (const [pid, m] of mapState.pins) m.getElement()?.classList.toggle('on', pid === id);
  const m = mapState.pins.get(id);
  if (m) { m.setZIndexOffset(1000); if (pan) mapState.map.panTo(m.getLatLng()); }
  document.querySelectorAll('.mapview .card').forEach((c) => c.classList.toggle('hl', +c.dataset.id === id));
}
function renderMap() {
  const rows = ranked();
  const OUT = new Set(['passed', 'unavailable']);
  const live = rows.filter((r) => !r.fails.length && !OUT.has(r.l.stage));
  const placed = live.filter((r) => r.l.lat != null);
  const waiting = live.filter((r) => r.l.lat == null && r.l.geo_q == null && r.l.address).length;
  const noPin = live.filter((r) => r.l.lat == null && r.l.geo_q != null);
  const list = h('div', { class: 'list' }, live.map((r, i) => {
    const el = card(r.l, { rank: i + 1, info: r });
    el.addEventListener('mouseenter', () => { if (r.l.lat != null) selectPin(r.l.id); });
    return el;
  }));
  setTimeout(() => drawPins(placed), 0);
  geocodeMissing();
  return h('div', {},
    h('p', { class: 'muted small', style: 'margin-top:0' },
      placed.length ? `${placed.length} of ${live.length} places on the map. Tap a pin to find its card. ` : '',
      waiting ? `Finding ${waiting} address${waiting > 1 ? 'es' : ''}… ` : '',
      noPin.length ? `Not on the map (no full address): ${noPin.map((r) => r.l.title || 'untitled').join(', ')}.` : ''),
    h('div', { class: 'mapview' }, h('div', { class: 'map-list' }, list), h('div', { class: 'map-side' }, mapEl)));
}
// ---------- subway stations (MTA list, bundled) ----------
const ROUTE_COLOR = { 1: '#EE352E', 2: '#EE352E', 3: '#EE352E', 4: '#00933C', 5: '#00933C', 6: '#00933C', 7: '#B933AD',
  A: '#0039A6', C: '#0039A6', E: '#0039A6', B: '#FF6319', D: '#FF6319', F: '#FF6319', M: '#FF6319', G: '#6CBE45',
  J: '#996633', Z: '#996633', L: '#A7A9AC', N: '#FCCC0A', Q: '#FCCC0A', R: '#FCCC0A', W: '#FCCC0A', S: '#808183', SIR: '#0039A6' };
const bullets = (routes) => routes.split(' ').map((r) => `<i class="bullet${'NQRW'.includes(r) && r.length === 1 ? ' dark' : ''}" style="background:${ROUTE_COLOR[r] || '#808183'}">${r === 'SIR' ? 'SI' : r}</i>`).join('');
let stationsP = null;
const loadStations = () => (stationsP ||= fetch('/vendor/nyc-subway.json').then((r) => r.json()).catch(() => []));
const metersBetween = (a, b) => {
  const R = 6371000, rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLng = (b[1] - a[1]) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
// Walking minutes: straight-line distance padded 30% for streets, at 80 m a minute.
const walkMin = (m) => Math.max(1, Math.round((m * 1.3) / 80));
function nearestStations(stations, lat, lng, n = 2) {
  return stations.map(([name, sl, sg, routes]) => ({ name, routes, m: metersBetween([lat, lng], [sl, sg]) }))
    .sort((a, b) => a.m - b.m).slice(0, n);
}
async function drawStations(L) {
  const stations = await loadStations();
  mapState.stations = stations;
  const layer = L.layerGroup(stations.map(([name, lat, lng, routes]) =>
    L.circleMarker([lat, lng], { radius: 6, color: '#fff', weight: 2, fillColor: ROUTE_COLOR[routes.split(' ')[0]] || '#808183', fillOpacity: 1 })
      .bindTooltip(`<b>${name}</b><br>${bullets(routes)}`, { direction: 'top', className: 'station-tip' })));
  // Stations appear once you zoom into a neighborhood, so the city view stays clean.
  const sync = () => { if (mapState.map.getZoom() >= 13) layer.addTo(mapState.map); else layer.remove(); };
  mapState.map.on('zoomend', sync); sync();
}
function pinPopup(l) {
  const near = mapState.stations?.length ? nearestStations(mapState.stations, l.lat, l.lng) : [];
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const el = document.createElement('div');
  el.innerHTML = `<b>${esc(l.title || l.address || 'Untitled place')}</b>
    <div class="muted">${[l.price ? fmtMoney(l.price) : null, bedsLabel(l.beds)].filter(Boolean).map(esc).join(' · ')}</div>
    ${near.map((st) => `<div class="near">${bullets(st.routes)} <span>${esc(st.name)} · ${walkMin(st.m)} min walk</span></div>`).join('')}`;
  el.append(h('button', { class: 'small primary', onclick: () => openDetail(l.id) }, 'Open'));
  return el;
}

async function drawPins(placed) {
  if (!mapEl.isConnected) return;
  const L = await loadLeaflet().catch(() => null);
  if (!L) { mapEl.replaceChildren(h('div', { class: 'hint' }, 'The map couldn’t load. Check your connection.')); return; }
  if (!mapState.map) {
    mapState.map = L.map(mapEl, { scrollWheelZoom: true }).setView([40.7128, -73.95], 11);
    // Esri World Street Map: clean, Google-like, no key. If its tiles fail, fall back to OpenStreetMap.
    const esri = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19,
      attribution: 'Tiles &copy; <a href="https://www.esri.com">Esri</a>, HERE, Garmin, &copy; OpenStreetMap contributors' }).addTo(mapState.map);
    let failed = 0;
    esri.on('tileerror', () => {
      if (++failed !== 4) return;
      mapState.map.removeLayer(esri);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(mapState.map);
    });
    drawStations(L);
  }
  mapState.map.invalidateSize();
  const want = new Set(placed.map((r) => r.l.id));
  for (const [id, m] of [...mapState.pins]) if (!want.has(id)) { mapState.map.removeLayer(m); mapState.pins.delete(id); }
  placed.forEach((r, i) => {
    const l = r.l;
    const html = `<span>${l.price ? shortPrice(l.price) : '#' + (i + 1)}</span>`;
    const icon = L.divIcon({ className: 'price-pin' + (r.match ? ' match' : ''), html, iconSize: null });
    let m = mapState.pins.get(l.id);
    if (!m) {
      m = L.marker([l.lat, l.lng], { icon, title: l.title || l.address || '' }).addTo(mapState.map);
      m.bindPopup(() => pinPopup(l), { closeButton: false, offset: [0, -30], className: 'pin-pop' });
      m.on('click', () => {
        selectPin(l.id);
        document.querySelector(`.mapview .card[data-id="${l.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      mapState.pins.set(l.id, m);
    } else { m.setLatLng([l.lat, l.lng]); m.setIcon(icon); }
  });
  // Fit to the pins when the set of places changes, not on every refresh.
  const key = placed.map((r) => `${r.l.id}:${r.l.lat}`).sort().join(',');
  if (key && key !== mapState.fitted) {
    mapState.fitted = key;
    const pts = placed.map((r) => [r.l.lat, r.l.lng]);
    if (pts.length === 1) mapState.map.setView(pts[0], 15); else mapState.map.fitBounds(pts, { padding: [40, 40], maxZoom: 15 });
  }
  if (mapState.selected) selectPin(mapState.selected, { pan: true });
}

// ---------- search (address, unit, notes, comments… across every tab) ----------
const searchBox = h('input', { type: 'search', class: 'search', placeholder: '🔍 Search places', 'aria-label': 'Search places' });
const searchWrap = h('div', { class: 'search-wrap' }, searchBox);
const searchQ = () => searchBox.value.trim().toLowerCase();
searchBox.addEventListener('input', () => document.getElementById('tabbody')?.replaceChildren(searchQ() ? renderSearch() : renderTab()));
searchBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') { searchBox.value = ''; searchBox.dispatchEvent(new Event('input')); } });
function searchText(l) {
  return [l.title, l.address, l.unit && `#${l.unit} ${l.unit}`, l.neighborhood, l.transit, l.source, l.added_by, l.description, l.tour_note,
    ...(l.amenities || []), ...(l.comments || []).map((c) => `${c.user} ${c.body}`), ...(l.reviews || []).map((r) => r.body)]
    .filter(Boolean).join(' \n ').toLowerCase();
}
function renderSearch() {
  const q = searchQ();
  const words = q.split(/\s+/).filter(Boolean);
  const hits = state.listings.filter((l) => { const t = searchText(l); return words.every((w) => t.includes(w)); });
  const where = (l) => (l.status === 'archived' ? 'Archived' : null);
  // When the hit isn't in the name or address, show the bit of text that matched.
  const snippet = (l) => {
    const head = [l.title, l.address, l.unit && `#${l.unit}`].filter(Boolean).join(' ').toLowerCase();
    if (words.every((w) => head.includes(w))) return null;
    const w = words.find((x) => !head.includes(x));
    const extra = [l.description, l.tour_note, ...(l.comments || []).map((c) => `${c.user}: ${c.body}`), ...(l.reviews || []).map((r) => r.body),
      l.neighborhood, l.transit, ...(l.amenities || []), l.source, l.added_by].filter(Boolean).map((x) => String(x).replace(/\s+/g, ' '));
    const t = extra.find((x) => x.toLowerCase().includes(w)); if (!t) return null;
    const i = t.toLowerCase().indexOf(w);
    return (i > 40 ? '…' : '') + t.slice(Math.max(0, i - 40), i + 60).trim() + (i + 60 < t.length ? '…' : '');
  };
  const clear = h('button', { class: 'small ghost', onclick: () => { searchBox.value = ''; searchBox.dispatchEvent(new Event('input')); } }, 'Clear');
  if (!hits.length) return h('div', { class: 'hint' }, `No places match “${searchBox.value.trim()}”. `, clear);
  return h('div', { class: 'list' },
    h('p', { class: 'muted small' }, `${hits.length} ${hits.length === 1 ? 'place matches' : 'places match'} “${searchBox.value.trim()}” `, clear),
    hits.map((l) => {
      const el = card(l, { pending: l.status === 'pending' });
      const w = where(l);
      if (w) el.querySelector('.meta')?.prepend(h('span', { class: 'chip' }, w));
      const sn = snippet(l);
      if (sn) el.querySelector('.meta')?.after(h('div', { class: 'trail' }, `Found in: ${sn}`));
      return el;
    }));
}

function renderTab() {
  if (state.tab === 'review') {
    const p = pending();
    return p.length
      ? h('div', { class: 'list' }, h('p', { class: 'muted small' }, 'Imported places wait here until someone checks the autofilled details and approves them.'),
        p.map((l) => card(l, { pending: true })))
      : h('div', { class: 'hint' }, 'Nothing to review. Imported listings land here for a quick human check before they join the ranking.');
  }
  if (state.tab === 'archived') {
    const a = archived();
    return h('div', {}, backToPicks(`Archived (${a.length})`),
      a.length ? h('div', { class: 'list' }, a.map((l) => card(l, {}))) : h('div', { class: 'hint' }, 'Archived places (rented, ruled out) show up here.'));
  }
  if (!approved().length) {
    return h('div', { class: 'hint' },
      h('p', { style: 'margin-top:0' }, h('b', {}, 'No places yet. '), 'Click ', h('b', {}, '+ Add place'), ' and paste a StreetEasy, Apartments.com or Zillow link.'),
      h('p', { style: 'margin-bottom:0' }, 'Invite your roommates or partner with ', h('b', {}, '🔗 Invite'), '. Everyone votes and drags their own order; set 🎯 Criteria to score places automatically.'));
  }
  if (state.tab === 'pipeline') return renderPipeline();
  if (state.tab === 'map') return renderMap();
  if (state.tab === 'mine') {
    const { ranked, unranked } = myOrder();
    const byId = new Map(approved().map((l) => [l.id, l]));
    const all = [...ranked, ...unranked];
    const list = h('div', { class: 'list' }, all.map((id, i) => card(byId.get(id), { rank: i + 1, draggable: true, isNew: i >= ranked.length })));
    enableDrag(list);
    return h('div', {},
      backToPicks('My order'),
      h('p', { class: 'muted small' }, 'Drag cards (or use the arrows) into your personal order. Everyone’s order feeds the group opinion in Ranking.'),
      unranked.length && ranked.length ? h('p', { class: 'small note ok' }, `${unranked.length} new place${unranked.length > 1 ? 's are' : ' is'} at the bottom. Drag ${unranked.length > 1 ? 'them' : 'it'} into place.`) : null,
      list);
  }
  const rows = ranked();
  if (!SORTS[state.sort]) state.sort = 'best';
  const cmp = SORTS[state.sort]?.[1];
  if (cmp) rows.sort((a, b) => cmp(a, b) || a.l.id - b.l.id);
  const active = Object.values(state.board.criteria || {}).filter((c) => c.weight || c.must).length;
  const sel = h('select', { style: 'width:auto', onchange: (e) => { state.sort = e.target.value; localStorage.setItem('ch:sort', state.sort); render(); } },
    Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k, selected: state.sort === k }, label)));
  const OUT_REASON = { passed: 'We passed', unavailable: 'No units available' };
  const isOut = (r) => r.fails.length > 0 || !!OUT_REASON[r.l.stage];
  const live = rows.filter((r) => !isOut(r));
  const outWhy = (l) => (l.stage === 'passed' && l.out_reason) || OUT_REASON[l.stage];
  const out = rows.filter(isOut).map((r) => (OUT_REASON[r.l.stage] ? { ...r, fails: [outWhy(r.l), ...r.fails] } : r));
  const matches = live.filter((r) => r.match).length;
  return h('div', {},
    upcomingTours(),
    h('div', { class: 'row wrap', style: 'margin-bottom:10px' },
      h('span', { class: 'small muted' }, 'Sort by'), sel,
      h('span', { class: 'spacer' }),
      h('button', { class: 'small', title: 'Drag places into your own order. It feeds the group opinion.', onclick: () => { state.tab = 'mine'; render(); } }, 'My order'),
      h('button', { class: 'small', onclick: showCriteria }, active ? `${active} criteria set` : 'Set criteria')),
    state.sort === 'best' ? h('p', { class: 'muted small', style: 'margin-top:0' },
      matches ? `${matches} Match${matches > 1 ? 'es' : ''} (everyone gave a 👍) on top. ` : 'When everyone gives a place a 👍 it becomes a Match and jumps to the top. ',
      active ? 'Then half criteria fit, half group opinion. Places that fail a must-have move to Ruled out.' : 'Set criteria (price, size, dogs…) to score places automatically.') : null,
    live.length ? h('div', { class: 'list' }, live.map((r, i) => card(r.l, { rank: i + 1, info: r })))
      : h('div', { class: 'hint' }, 'Every place is ruled out. See why below.'),
    out.length ? h('div', { class: 'ruled-out' },
      h('h3', { class: 'section-title' }, `Ruled out (${out.length})`),
      h('p', { class: 'muted small', style: 'margin-top:0' }, 'Each place shows why. Fix wrong info in the place, or change 🎯 criteria.'),
      h('div', { class: 'list' }, out.map((r) => card(r.l, { info: r })))) : null);
}

function stars(avg) {
  const full = Math.round(avg);
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

function voteButtons(l) {
  const mine = l.votes.find((v) => v.user === me.name)?.value;
  const vote = async (e, v) => {
    e.stopPropagation();
    await ensureName();
    await api('PUT', `/api/listings/${l.id}/vote`, { value: mine === v ? null : v });
  };
  const btn = (v, icon, cls, label) => {
    const who = l.votes.filter((x) => x.value === v).map((x) => x.user);
    return h('button', { class: `vote ${cls}` + (mine === v ? ' on' : ''), title: who.length ? `${label}: ${who.join(', ')}` : label, onclick: (e) => vote(e, v) }, `${icon} `, who.length);
  };
  return h('div', { class: 'votes' }, btn(1, '👍', 'up', 'Love it'), btn(0, '😐', 'meh', 'Meh'), btn(-1, '👎', 'down', 'Nope'));
}

const STAGES = [
  ['interested', 'Saved'], ['tour_requested', 'Tour requested'], ['tour_scheduled', 'Tour booked'],
  ['toured', 'Toured'], ['applied', 'Applied'], ['approved', 'Approved'], ['signed', 'Lease signed 🎉'], ['unavailable', 'No units available'], ['passed', 'Passed'],
];
// The pipeline: what's next at each stage.
const PIPE = [
  ['interested', 'Saved', 'Request a tour'],
  ['tour_requested', 'Tour requested', 'Get a time'],
  ['tour_scheduled', 'Tour booked', 'Go see it'],
  ['toured', 'Toured', 'Everyone review, then decide'],
  ['applied', 'Applied', 'Wait on the landlord'],
  ['approved', 'Approved', 'Review and sign the lease'],
  ['signed', 'Signed 🎉', 'Done'],
];
const stageLabel = (k) => (STAGES.find(([v]) => v === k) || STAGES[0])[1];
// ---------- duplicates ----------
const placeName = (l) => (l.title || l.address || 'this place') + unitText(l);
const whoAdded = (l) => (l.added_by && l.added_by !== me.name ? l.added_by : l.added_by ? 'You' : 'Someone');
// Banner for a place that may already be on the board. `onOpen` drops the new
// copy and opens the existing one; `onKeep` hides the banner.
function dupeNote(d, { onOpen, onKeep }) {
  if (!d.same && !d.maybe) return null;
  const status = (x) => (x.status === 'archived' ? ' (archived)' : x.status === 'pending' ? ' (waiting for approval)' : x.stage && x.stage !== 'interested' ? ` (${stageLabel(x.stage)})` : '');
  const street = (x) => (x.address || x.title || '').split(',')[0].replace(/\s*(#|apt\.?|unit)\s*\S+$/i, '');
  const opts = d.same ? [d.same] : d.maybes;
  const box = h('div', { class: 'note dupe' },
    d.same ? h('b', {}, `${whoAdded(d.same)} already added ${placeName(d.same)}${status(d.same)}.`)
      : opts.length === 1 ? h('b', {}, `There’s already a place at ${street(opts[0])} (${unitLabel(opts[0])})${status(opts[0])}. Same unit?`)
        : h('b', {}, `You already have ${opts.length} places at ${street(opts[0])}: ${opts.map(unitLabel).join(', ')}. Is this one of them?`),
    h('div', { class: 'row wrap', style: 'margin-top:8px' },
      ...opts.map((x) => h('button', { class: 'small primary', onclick: () => onOpen(x) }, d.same ? 'Open it' : `Yes, open ${unitLabel(x)}`)),
      h('button', { class: 'small', onclick: () => { box.remove(); onKeep?.(); } }, d.same ? 'Add anyway' : 'It’s a different unit')));
  return box;
}
// An import that matched a place already on the board.
function openExisting(x) {
  toast('Already on the board. Opened it instead of adding a copy.');
  x.status === 'pending' ? openReview(x.id) : openDetail(x.id);
}
async function rejectImport(l) {
  if (!confirm(`Reject ${placeName(l)}? It will be removed.`)) return;
  await api('DELETE', `/api/listings/${l.id}`);
  toast('Rejected');
  await refresh();
}
// "🏢 Also in this building: #5A · #7C" (clickable)
function buildingLine(l, { chip = false } = {}) {
  const dd = findDupes(l, state.listings);
  const sibs = [...dd.building, ...dd.maybes].filter((x) => x.status !== 'pending');
  if (!sibs.length) return null;
  const open = (x) => (e) => { e.stopPropagation(); e.preventDefault(); closeModal(); openDetail(x.id); };
  if (chip) return h('span', { class: 'chip', title: 'Other units you saved in this building', onclick: open(sibs[0]), style: 'cursor:pointer' }, `🏢 Also ${sibs.map(unitLabel).join(', ')}`);
  return h('div', { class: 'small muted', style: 'margin-top:6px' }, '🏢 Also in this building: ', ...sibs.flatMap((x, i) => [i ? ' · ' : '', h('a', { href: '#', onclick: open(x) }, `${unitLabel(x)}${x.price ? ` (${fmtMoney(x.price)})` : ''}`)]));
}

// On an import waiting for approval: "⚠ Duplicate" or "⚠ Maybe a duplicate".
function dupeChip(l) {
  const d = findDupes(l, state.listings);
  // Two pending copies: flag only the newer one.
  const older = (x) => x && (x.status !== 'pending' || new Date(x.created_at) < new Date(l.created_at) || (x.created_at === l.created_at && x.id < l.id));
  if (older(d.same)) return h('span', { class: 'chip bad', title: `${placeName(d.same)} is already ${d.same.status === 'pending' ? 'waiting here' : 'on the board'}` }, `⚠ Duplicate`);
  if (d.maybes.some(older)) return h('span', { class: 'chip warn', title: 'Same address, unit unknown. Open Review to compare.' }, '⚠ Maybe a duplicate');
  return null;
}

// "Added by Andy · 3d ago · Tour requested by Dana · 1h ago"
function trail(l) {
  const bits = [];
  if (l.added_by || l.created_at) bits.push(['Added', l.added_by ? ` by ${l.added_by}` : '', l.created_at ? ` · ${timeAgo(l.created_at)}` : ''].join(''));
  if (l.stage && l.stage !== 'interested' && l.stage_at) bits.push(`${stageLabel(l.stage)}${l.stage_by ? ` by ${l.stage_by}` : ''} · ${timeAgo(l.stage_at)}`);
  return bits.join('  ·  ');
}
const fmtTour = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };

// Each stage has its own color, icon and stamp text.
const STAGE_LOOK = {
  interested: ['📌', 'Saved', '#8a8a94'],
  tour_requested: ['✉️', 'Tour requested', '#0d0d0f'],
  tour_scheduled: ['🗓', 'Tour booked', '#0d0d0f'],
  toured: ['👀', 'Toured', '#0d0d0f'],
  applied: ['📝', 'Applied', '#0d0d0f'],
  approved: ['✅', 'Approved', '#15803d'],
  signed: ['🔑', 'Signed', '#db2777'],
  passed: ['✋', 'Ruled out', '#dc2626'],
  unavailable: ['🚫', 'Gone', '#dc2626'],
};
const stageKey = (l) => l.stage || 'interested';
const stageColor = (l) => STAGE_LOOK[stageKey(l)][2];
const nextStage = (k) => { const i = PIPE.findIndex(([x]) => x === k); return i >= 0 && i < PIPE.length - 1 ? PIPE[i + 1][0] : null; };
const shortTour = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

async function setStage(l, stage) {
  await ensureName();
  await api('PATCH', `/api/listings/${l.id}`, { stage });
  toast(`${STAGE_LOOK[stage][0]} ${stageLabel(stage)}`);
}

// The stamp on a card's photo. Tap it to move the place to the next stage.
function stageStamp(l) {
  const k = stageKey(l);
  if (k === 'interested') return null;
  const [icon, text] = STAGE_LOOK[k];
  const label = k === 'tour_scheduled' && l.tour_at ? `${icon} ${shortTour(l.tour_at)}` : `${icon} ${text}`;
  const next = nextStage(k);
  return h('button', {
    type: 'button', class: `stamp stamp-${k}`, style: `--stage:${STAGE_LOOK[k][2]}`,
    title: next ? `Tap to move to ${stageLabel(next)}` : stageLabel(k),
    onclick: (e) => {
      e.stopPropagation();
      if (!next) return openDetail(l.id);
      if (confirm(`Move “${l.title || l.address || 'this place'}” to ${stageLabel(next)}?`)) setStage(l, next);
    },
  }, label);
}

function stageChip(l) {
  if (!l.stage || l.stage === 'interested') return null;
  const cls = { tour_scheduled: 'good', approved: 'good', signed: 'match', passed: 'bad', tour_requested: 'warn' }[l.stage] || '';
  return h('span', { class: `chip ${cls}` }, l.stage === 'tour_scheduled' && l.tour_at ? `🗓 ${fmtTour(l.tour_at)}` : stageLabel(l.stage));
}

// Pipeline: one column per stage (stacked on phones). Drag a card or use its menu to move it.
function renderPipeline() {
  const ls = approved();
  const ruled = ls.filter((l) => ['passed', 'unavailable'].includes(l.stage));
  const by = (k) => ls.filter((l) => (l.stage || 'interested') === k);
  const move = async (id, stage) => {
    await ensureName();
    await api('PATCH', `/api/listings/${id}`, { stage });
    toast(`Moved to ${stageLabel(stage)}`);
  };
  const pipeCard = (l) => {
    const sel = h('select', { class: 'pipe-move', title: 'Move to', onclick: (e) => e.stopPropagation(), onchange: (e) => move(l.id, e.target.value) },
      [...PIPE.map(([k, label]) => [k, label]), ['passed', 'Passed'], ['unavailable', 'No units available']]
        .map(([k, label]) => h('option', { value: k, selected: (l.stage || 'interested') === k }, label)));
    const step = (PIPE.find(([k]) => k === (l.stage || 'interested')) || [])[2];
    const img = coverOf(l);
    return h('div', { class: 'pcard' + (img ? ' has-img' : ''), draggable: true, 'data-id': l.id,
      ondragstart: (e) => { e.dataTransfer.setData('text/plain', String(l.id)); e.dataTransfer.effectAllowed = 'move'; },
      onclick: () => openDetail(l.id) },
      img ? h('img', { src: img, alt: '', loading: 'lazy' }) : null,
      h('div', { class: 'pc-body' },
        h('b', {}, l.title || l.address || 'Untitled place', unitText(l)),
        h('div', { class: 'small muted' }, [fmtMoney(l.price), bedsLabel(l.beds)].filter(Boolean).join(' · ')),
        l.tour_at && ['tour_scheduled', 'tour_requested'].includes(l.stage) ? h('div', { class: 'small' }, `🗓 ${fmtTour(l.tour_at)}`) : null,
        ['passed', 'unavailable'].includes(l.stage)
          ? h('div', { class: 'small muted' }, l.stage === 'passed' ? (l.out_reason || 'We passed') : 'No units available')
          : step && step !== 'Done' ? h('div', { class: 'small next' }, `Next: ${step}`) : null,
        sel));
  };
  const col = (k, label, items, extra = '') => h('section', { class: `pcol ${extra}` + (items.length ? '' : ' empty'), 'data-stage': k,
    ondragover: (e) => { e.preventDefault(); e.currentTarget.classList.add('over'); },
    ondragleave: (e) => e.currentTarget.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); const id = e.dataTransfer.getData('text/plain'); const l = ls.find((x) => String(x.id) === id); if (l && (l.stage || 'interested') !== k) move(l.id, k); } },
    h('h4', {}, label, h('span', { class: 'count' }, items.length)),
    items.map(pipeCard));
  const counts = PIPE.map(([k, label]) => [label, by(k).length]).filter(([, n]) => n);
  return h('div', {},
    h('div', { class: 'pipe-summary small' }, counts.length ? counts.map(([label, n]) => h('span', { class: 'chip' }, `${label} ${n}`)) : null,
      ruled.length ? h('span', { class: 'chip bad' }, `Ruled out ${ruled.length}`) : null),
    h('p', { class: 'muted small' }, 'Drag a place to the next stage, or use the menu on each card.'),
    h('div', { class: 'pipeline' },
      PIPE.map(([k, label]) => col(k, label, by(k))),
      col('passed', 'Ruled out', ruled, 'out')));
}

// One-tap stage buttons at the top of a place.
function stageStepper(l) {
  const cur = stageKey(l);
  return h('div', { class: 'stepper', role: 'group', 'aria-label': 'Stage' },
    PIPE.map(([k, label]) => {
      const [icon] = STAGE_LOOK[k];
      return h('button', { type: 'button', class: 'step' + (k === cur ? ' on' : ''), style: `--stage:${STAGE_LOOK[k][2]}`,
        onclick: () => { if (k !== cur) setStage(l, k); } }, `${icon} ${label}`);
    }));
}

// Tour time and note. Shown once a tour is requested or booked (or a time is set).
function statusSection(l) {
  if (!['tour_requested', 'tour_scheduled'].includes(stageKey(l)) && !l.tour_at && !l.tour_note) return null;
  const when = h('input', { type: 'datetime-local', value: toLocalInput(l.tour_at) });
  const note = h('input', { placeholder: 'e.g. Meet broker Jen in lobby, bring ID', value: l.tour_note || '' });
  const save = async (extra = {}) => {
    await api('PATCH', `/api/listings/${l.id}`, { tour_at: when.value ? new Date(when.value).toISOString() : null, tour_note: note.value.trim() || null, ...extra });
  };
  when.onchange = () => {
    // Picking a time means the tour is booked.
    const extra = when.value && ['interested', 'tour_requested'].includes(stageKey(l)) ? { stage: 'tour_scheduled' } : {};
    save(extra).then(() => toast(when.value ? 'Tour time saved' : 'Tour time cleared'));
  };
  note.onchange = () => save();
  return h('div', { class: 'section' },
    h('h4', {}, '🗓 Tour'),
    h('div', { class: 'grid3' }, h('label', {}, 'Tour time', when), h('label', { class: 'span2' }, 'Tour note', note)));
}

function upcomingTours() {
  const now = Date.now() - 2 * 3600e3;
  const tours = approved().filter((l) => l.tour_at && new Date(l.tour_at).getTime() > now && !['passed', 'unavailable'].includes(l.stage))
    .sort((a, b) => new Date(a.tour_at) - new Date(b.tour_at));
  if (!tours.length) return null;
  return h('div', { class: 'tours' }, h('b', {}, '🗓 Upcoming tours'),
    tours.map((l) => h('button', { class: 'tour', onclick: () => openDetail(l.id) }, h('span', { class: 'when' }, fmtTour(l.tour_at)), ' ', l.title || l.address || 'Untitled', l.tour_note ? h('span', { class: 'muted small' }, ` · ${l.tour_note}`) : '')));
}

// Yes / No / ? toggles for the amenities that decide most apartment hunts.
function amenityPicker(list, onChange) {
  const l = { amenities: list };
  const grid = (items) => h('div', { class: 'amen-grid' }, items.map((a) => {
    const v = amenityState(l, a.key);
    const opt = (val, text) => h('button', {
      type: 'button', class: (v === val ? 'on ' : '') + (val === true ? 'yes' : val === false ? 'no' : 'unk'),
      onclick: (e) => { e.stopPropagation(); onChange(setAmenities(list, { [a.key]: val })); },
    }, text);
    return h('div', { class: 'amen' + (v === true ? ' is-yes' : v === false ? ' is-no' : '') },
      h('span', { class: 'amen-name' }, `${a.icon} ${a.label}`),
      h('div', { class: 'seg' }, opt(true, 'Yes'), opt(false, 'No'), opt(null, '?')));
  }));
  return h('div', {},
    grid(KEY_AMENITIES.filter((a) => !a.group)),
    h('div', { class: 'amen-sub' }, 'Included in rent'),
    grid(KEY_AMENITIES.filter((a) => a.group === 'included')),
    h('div', { class: 'amen-sub' }, 'Requirements'),
    grid(KEY_AMENITIES.filter((a) => a.group === 'requirements')));
}
const KEY_LABELS = new Set(KEY_AMENITIES.flatMap((a) => [a.yes, a.no, ...(a.yesAlso || []), ...(a.noAlso || [])]).map((x) => x.toLowerCase()));
const otherAmenities = (list) => (list || []).filter((x) => !KEY_LABELS.has(x.toLowerCase()));

function petChips(l) {
  return ['dogs', 'cats'].map((k) => {
    const v = amenityState(l, k);
    if (v == null) return null;
    const a = KEY_AMENITIES.find((x) => x.key === k);
    return h('span', { class: 'chip ' + (v ? 'good' : 'bad'), title: v ? a.yes : a.no }, `${a.icon} ${v ? 'OK' : 'No'}`);
  });
}

function factsLine(l) {
  const bits = [bedsLabel(l.beds), l.baths != null ? `${fmtNum(l.baths)} ba` : null, l.sqft ? `${fmtNum(l.sqft)} ft²` : null, peopleText(l.max_occupants, '👥 ')].filter(Boolean);
  return h('div', { class: 'facts' },
    l.price ? h('span', { class: 'price' }, fmtMoney(l.price)) : h('span', { class: 'muted' }, 'No price'),
    bits.length ? ` · ${bits.join(' · ')}` : '',
    l.price && l.sqft ? h('span', { class: 'muted small' }, ` · $${(l.price / l.sqft).toFixed(2)}/ft²`) : '');
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const street = (s) => norm(String(s || '').split(',')[0]);
const sameStreet = (a, b) => !!a && !!b && (norm(a).includes(street(b)) || norm(b).includes(street(a)));
const unitText = (l) => { const u = String(l.unit || '').replace(/^#\s*/, '').trim(); return u && !norm(l.title || l.address).includes(norm(u)) ? ` #${u}` : ''; };

const hasCriteria = () => Object.values(state.board?.criteria || {}).some((c) => c.weight || c.must);
// Cards show at most 3 chips: anything that needs action first, then the most
// useful facts. Everything else is one tap away in the place itself.
function cardChips(l, info, { isPending, isNew }) {
  const chip = (cls, text, title) => h('span', { class: `chip ${cls}`, title }, text);
  const must = [
    info?.match ? chip('match', 'MATCH', 'Everyone gave this a thumbs up') : null,
    info?.fails.length ? chip('bad', `✗ ${info.fails.join(', ')}`, 'Fails a must-have') : null,
    isPending ? dupeChip(l) : null,
    isPending ? chip('warn', 'Needs approval') : null,
    isNew ? chip('warn', 'Not ranked yet') : null,
  ].filter(Boolean);
  const nice = [
    info?.checks?.length && !info.fails.length ? chip('warn', `? Check ${info.checks.join(', ').toLowerCase()}`, 'Must-have we have no info on yet. Open the place and set it.') : null,
    l.transit ? chip('', `🚇 ${l.transit}${l.transit_min ? ` · ${l.transit_min} min` : ''}`, 'Nearest subway, from the listing') : null,
    l.no_fee === true ? chip('good', 'No fee') : l.no_fee === false ? chip('warn', 'Broker fee') : null,
    l.available ? chip('', `Avail. ${l.available}`) : null,
    isPending ? null : buildingLine(l, { chip: true }),
    info && !info.match && info.ups.length && info.waitingOn.length ? chip('', `Waiting on ${info.waitingOn.join(', ')}`) : null,
    ...petChips(l),
  ].filter(Boolean);
  return [...must, ...nice.slice(0, Math.max(0, 3 - must.length))];
}

function card(l, { rank, info, draggable, isNew, pending: isPending }) {
  const avgRating = l.reviews.length ? l.reviews.reduce((s, r) => s + r.rating, 0) / l.reviews.length : null;
  const el = h('div', {
    class: 'card' + (isPending ? ' pending' : stageKey(l) === 'interested' ? '' : ' staged'), style: isPending ? null : `--stage:${stageColor(l)}`, 'data-id': l.id, draggable: draggable ? 'true' : null,
    onclick: () => (isPending ? openReview(l.id) : openDetail(l.id)),
  },
    h('div', { class: 'rank' },
      draggable ? h('div', { class: 'handle', title: 'Drag to reorder' }, '⋮⋮') : null,
      rank ? `#${rank}` : isPending ? '📝' : '',
      info && hasCriteria() ? h('span', { class: 'sub', title: 'Overall score' }, `${info.score}`) : null),
    h('div', { class: 'thumbwrap' }, thumbCycler(l), isPending ? null : stageStamp(l)),
    h('div', {},
      h('h3', {}, newDot(l), l.title || l.address || 'Untitled place', unitText(l)),
      whatsNew(l).length ? h('div', { class: 'new-what' }, whatsNew(l).join(' · ')) : null,
      h('div', { class: 'sub' }, [l.neighborhood, l.title && l.address && !sameStreet(l.title, l.address) ? l.address : null].filter(Boolean).join(' · ')),
      factsLine(l),
      h('div', { class: 'meta' }, cardChips(l, info, { isPending, isNew })),
      trail(l) ? h('div', { class: 'trail' }, trail(l)) : null),
    h('div', { class: 'side' },
      isPending ? h('div', { class: 'review-btns' },
        h('button', { class: 'primary', onclick: (e) => { e.stopPropagation(); openReview(l.id); } }, 'Review'),
        h('button', { class: 'small ghost danger', onclick: (e) => { e.stopPropagation(); rejectImport(l); } }, '✕ Reject')) : voteButtons(l),
      !isPending ? h('div', { class: 'small muted' },
        avgRating ? h('span', { class: 'stars', title: `${avgRating.toFixed(1)} from ${l.reviews.length} review(s)` }, stars(avgRating)) : null,
        avgRating ? ` ${l.reviews.length}  ` : '',
        l.photos.length ? `📷 ${l.photos.length}  ` : '',
        commentPeek(l)) : null,
      draggable ? h('div', { class: 'move' },
        h('button', { title: 'Move up', onclick: (e) => { e.stopPropagation(); moveMine(l.id, -1); } }, '▲'),
        h('button', { title: 'Move down', onclick: (e) => { e.stopPropagation(); moveMine(l.id, 1); } }, '▼')) : null),
  );
  return el;
}

// "💬 3": hover to read the latest comments without opening the place.
function commentPeek(l) {
  const n = l.comments.length;
  const jump = (e) => { e.stopPropagation(); openComments(l.id); };
  if (!n) return h('span', { class: 'cmt-peek', title: 'Add a note', onclick: jump }, '💬 0');
  const last = l.comments.slice(-3);
  return h('span', { class: 'cmt-peek has', tabindex: '0', onclick: jump }, `💬 ${n}`,
    h('div', { class: 'cmt-pop', onclick: (e) => e.stopPropagation() },
      n > 3 ? h('div', { class: 'small muted' }, `Latest 3 of ${n}`) : null,
      last.map((c) => h('div', { class: 'cmt-line' }, h('b', {}, c.user), ' ', c.body.length > 140 ? c.body.slice(0, 140) + '…' : c.body, h('span', { class: 'when' }, ` · ${timeAgo(c.created_at)}`))),
      h('a', { href: '#', class: 'small', onclick: (e) => { e.preventDefault(); e.stopPropagation(); openComments(l.id); } }, 'Open to reply')));
}

// Open a place scrolled to its comments.
function openComments(id) {
  openDetail(id);
  setTimeout(() => document.querySelector('.comments-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
}

async function saveMyOrder(order) {
  await ensureName();
  state.rankings[me.name] = order; // optimistic
  render();
  await api('PUT', `/api/boards/${state.boardId}/rankings`, { order });
}
function moveMine(id, delta) {
  const order = myOrder().all;
  const i = order.indexOf(id);
  const j = i + delta;
  if (j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  saveMyOrder(order);
}
function enableDrag(list) {
  let dragId = null;
  list.addEventListener('dragstart', (e) => {
    const c = e.target.closest('.card');
    dragId = Number(c.dataset.id);
    c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  const clear = () => list.querySelectorAll('.drop-before,.drop-after').forEach((c) => c.classList.remove('drop-before', 'drop-after'));
  list.addEventListener('dragover', (e) => {
    const c = e.target.closest('.card');
    if (!c || dragId == null) return;
    e.preventDefault();
    clear();
    const r = c.getBoundingClientRect();
    c.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
  });
  list.addEventListener('dragend', () => { clear(); list.querySelector('.dragging')?.classList.remove('dragging'); dragId = null; });
  list.addEventListener('drop', (e) => {
    e.preventDefault();
    const c = e.target.closest('.card');
    if (!c || dragId == null) return;
    const before = c.classList.contains('drop-before');
    const target = Number(c.dataset.id);
    const order = myOrder().all.filter((id) => id !== dragId);
    if (target === dragId) return;
    order.splice(order.indexOf(target) + (before ? 0 : 1), 0, dragId);
    saveMyOrder(order);
  });
}

// ---------- custom columns ----------
const FIELD_TYPES = [['text', 'Text'], ['number', 'Number'], ['yesno', 'Yes / No'], ['link', 'Link'], ['date', 'Date']];
const boardFields = () => state.board.fields || [];

function showFieldEditor(field = null, after = null) {
  const label = h('input', { value: field?.label || '', placeholder: 'e.g. Commute (min), Laundry, Broker contact', maxlength: 40 });
  const type = h('select', {}, FIELD_TYPES.map(([v, t]) => h('option', { value: v, selected: (field?.type || 'text') === v }, t)));
  const save = async () => {
    const v = label.value.trim();
    if (!v) return label.focus();
    const list = boardFields().map((f) => (f.id === field?.id ? { ...f, label: v, type: type.value } : f));
    if (!field) list.push({ id: Math.random().toString(36).slice(2, 8), label: v, type: type.value });
    await api('PATCH', `/api/boards/${state.boardId}`, { fields: list });
    closeModal();
    toast(field ? 'Field updated' : `Added “${v}” to every place`);
    if (after) { await refresh(); after(); }
  };
  label.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
  showModal([
    h('h2', {}, field ? 'Edit field' : 'Add a field to every place'),
    h('p', { class: 'muted small' }, 'Shared fields show on every place for everyone, e.g. commute time or laundry. Fill them in under ✎ Edit details.'),
    h('div', { class: 'grid2' }, h('label', {}, 'Name', label), h('label', {}, 'Type', type)),
    h('div', { class: 'row', style: 'margin-top:14px' },
      field ? h('button', { class: 'ghost danger', onclick: async () => {
        if (!confirm(`Delete the “${field.label}” field and its values on every place?`)) return;
        await api('PATCH', `/api/boards/${state.boardId}`, { fields: boardFields().filter((f) => f.id !== field.id) });
        closeModal();
        if (after) { await refresh(); after(); }
      } }, 'Delete field') : null,
      h('span', { class: 'spacer' }), h('button', { onclick: closeModal }, 'Cancel'), h('button', { class: 'primary', onclick: save }, field ? 'Save' : 'Add field')),
  ]);
}

function fmtExtra(f, v) {
  if (v == null || v === '') return '';
  if (f.type === 'yesno') return v === true || v === 'true' ? 'Yes' : 'No';
  if (f.type === 'date') return new Date(v + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  if (f.type === 'number') return fmtNum(v);
  return String(v);
}

const WEIGHTS = [[0, 'Off'], [1, 'Nice'], [2, 'Important'], [3, 'Top priority']];

function showCriteria() {
  const draft = JSON.parse(JSON.stringify(state.board.criteria || {}));
  const rowsEl = h('div', { class: 'crit-list' });
  const household = h('input', {
    type: 'number', min: 1, max: 20, step: 1, class: 'thresh', placeholder: 'e.g. 2', value: draft.people?.value ?? '',
    oninput: (e) => { const n = Math.round(Number(e.target.value)); if (e.target.value === '' || !(n >= 1)) delete draft.people; else draft.people = { weight: 0, must: true, value: n }; },
  });
  const income = h('input', {
    type: 'number', min: 0, step: 1000, class: 'thresh', placeholder: 'e.g. 120000', value: draft.income?.value ?? '',
    oninput: (e) => { const n = Math.round(Number(e.target.value)); if (!(n > 0)) delete draft.income; else draft.income = { weight: 0, must: true, value: n }; },
  });
  const ymd = (n) => (n ? `${Math.floor(n / 10000)}-${String(Math.floor(n / 100) % 100).padStart(2, '0')}-${String(n % 100).padStart(2, '0')}` : '');
  const movein = h('input', {
    type: 'date', class: 'thresh', value: ymd(draft.movein?.value),
    onchange: (e) => { const [y, m, d] = e.target.value.split('-').map(Number); if (!y) delete draft.movein; else draft.movein = { weight: 0, must: true, value: dayNum(new Date(y, m - 1, d)) }; },
  });
  const ABOUT = new Set(['people', 'income', 'movein']);
  const draw = () => rowsEl.replaceChildren(...CRITERIA.filter((c) => !ABOUT.has(c.key)).map((c) => {
    const cfg = (draft[c.key] ||= { weight: 0, must: false, value: null });
    const seg = h('div', { class: 'seg' }, WEIGHTS.map(([w, label]) => h('button', {
      // A must-have works on its own, so don't light up "Off" next to it.
      type: 'button', class: cfg.weight === w && !(w === 0 && cfg.must) ? 'on' : '', onclick: () => { cfg.weight = w; draw(); },
    }, label)));
    const must = h('label', { class: 'must' }, h('input', { type: 'checkbox', checked: cfg.must, onchange: (e) => { cfg.must = e.target.checked; draw(); } }), ' Must-have');
    const threshold = c.kind === 'num' && cfg.must
      ? h('input', { type: 'number', step: 'any', class: 'thresh', placeholder: c.must, value: cfg.value ?? '', oninput: (e) => { cfg.value = e.target.value === '' ? null : Number(e.target.value); } })
      : null;
    const hint = !cfg.must ? null : c.kind === 'num'
      ? h('div', { class: 'crit-hint muted small' }, `${c.must}. Places ${c.dir > 0 ? 'below' : 'above'} it are ruled out.`)
      : h('span', { class: 'muted small' }, 'Rules out places without it');
    return h('div', { class: 'crit' + (cfg.weight || cfg.must ? ' active' : '') }, h('div', { class: 'crit-name' }, c.label), seg, must, threshold, hint);
  }));
  draw();
  const save = async () => {
    for (const [k, v] of Object.entries(draft)) if (!v.weight && !v.must) delete draft[k];
    await api('PATCH', `/api/boards/${state.boardId}`, { criteria: draft });
    closeModal();
    state.tab = 'rank';
    state.sort = 'best';
    await refresh();
    toast('Criteria saved for everyone on this board');
  };
  showModal([
    h('h2', {}, '🎯 What matters to us?'),
    h('p', { class: 'muted small' }, 'Shared by everyone on the board. Must-have filters: places that fail move to Ruled out, with the reason (e.g. “No dogs”). Nice / Important / Top priority rank the rest. A must-have works without a rank. Unknown details get a “Check” tag, so set them on each place.'),
    h('div', { class: 'about-us' },
      h('h4', {}, 'About us'),
      h('div', { class: 'crit household' }, h('div', { class: 'crit-name' }, '👥 People in our household'), household,
        h('span', { class: 'small muted' }, 'Places that allow fewer people are ruled out.')),
      h('div', { class: 'crit household' }, h('div', { class: 'crit-name' }, '💵 Combined yearly income'), income,
        h('span', { class: 'small muted' }, `Ruled out if rent × ${INCOME_X_DEFAULT} (or the listing’s rule) is more.`)),
      h('div', { class: 'crit household' }, h('div', { class: 'crit-name' }, '📅 Our move-in date'), movein,
        h('span', { class: 'small muted' }, 'Ruled out if available later than this.'))),
    rowsEl,
    h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), h('button', { class: 'primary', onclick: save }, 'Save criteria')),
  ]).classList.add('wide');
}

function whySection(l) {
  if (l.status !== 'approved') return null;
  const rows = ranked();
  const i = rows.findIndex((r) => r.l.id === l.id);
  const r = rows[i];
  if (!r) return null;
  const who = state.members.map((m) => {
    const v = l.votes.find((x) => x.user === m)?.value;
    return h('span', { class: 'chip' + (v > 0 ? ' good' : v < 0 ? ' bad' : '') }, `${v > 0 ? '👍' : v < 0 ? '👎' : v === 0 ? '😐' : '…'} ${m}`);
  });
  return h('div', { class: 'section' },
    h('h4', {}, `Why it’s #${i + 1} (score ${r.score})`),
    r.match ? h('div', { class: 'note ok' }, '✨ Match: everyone gave this a thumbs up, so it sits above non-matches.') : null,
    r.fails.length ? h('div', { class: 'note' }, `✗ Fails must-have: ${r.fails.join(', ')}. Ranked below places that pass.`) : null,
    h('div', { class: 'row wrap' }, who),
    h('p', { class: 'small muted' }, `Group opinion ${r.opinion}/100`, r.avgPos ? ` · average drag position #${r.avgPos.toFixed(1)} from ${r.rankedBy} ${r.rankedBy > 1 ? 'people' : 'person'}` : ''),
    r.parts.length ? h('dl', { class: 'facts-table' }, r.parts.flatMap((p) => [
      h('dt', {}, p.label), h('dd', {}, p.value, h('span', { class: 'muted small' }, p.score == null ? ' · unknown, counted as neutral' : ` · ${Math.round(p.score)}/100`))])) : h('p', { class: 'small muted' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showCriteria(); } }, 'Set criteria'), ' to score places on price, size, dogs and more.'));
}

// ---------- invite & bookmarklet ----------
const ROLE_LABEL = { owner: 'Owner', editor: 'Can edit', viewer: 'View only' };
function shareBoard() {
  const a = access();
  const viewLink = `${location.origin}/b/${state.boardId}`;
  const editLink = a.invite ? `${viewLink}?invite=${a.invite}` : null;
  const copyRow = (label, hint, link) => h('div', { class: 'share-row' },
    h('div', {}, h('b', {}, label), h('div', { class: 'muted small' }, hint)),
    h('button', { class: 'pill', onclick: () => navigator.clipboard?.writeText(link).then(() => toast('Link copied'), () => prompt('Copy this link', link)) }, 'Copy link'));
  const isOwner = a.role === 'owner';
  const people = (a.people || []).map((p) => h('div', { class: 'person' },
    h('span', { class: 'avatar' + (p.me ? ' me' : '') }, p.name.slice(0, 1).toUpperCase()),
    h('div', { style: 'flex:1;min-width:0' }, h('b', {}, p.name, p.me ? ' (you)' : ''), a.owned && !p.signedIn ? h('div', { class: 'muted small' }, 'Not signed in') : null),
    !a.owned ? null
      : isOwner && !p.me ? h('select', { onchange: async (e) => {
        const v = e.target.value;
        try {
          if (v === 'remove') { if (!confirm(`Remove ${p.name} from this board?`)) return shareBoard(); await api('DELETE', `/api/boards/${state.boardId}/members/${encodeURIComponent(p.name)}`); }
          else { if (v === 'owner' && !confirm(`Make ${p.name} the owner? You'll become an editor.`)) return shareBoard(); await api('PATCH', `/api/boards/${state.boardId}/members/${encodeURIComponent(p.name)}`, { role: v }); }
          await refresh(); shareBoard();
        } catch (err) { toast(err.message); shareBoard(); }
      } }, ['owner', 'editor', 'viewer'].map((r) => h('option', { value: r, selected: p.role === r }, ROLE_LABEL[r])), h('option', { value: 'remove' }, 'Remove'))
        : h('span', { class: 'muted small' }, ROLE_LABEL[p.role] || '')));
  const protect = async () => {
    if (!account) { closeModal(); await showSignIn({ why: 'Sign in to become this board’s owner.' }); if (!account) return; }
    await ensureName();
    try { await api('POST', `/api/boards/${state.boardId}/claim`); await refresh(); toast('You own this board now'); shareBoard(); } catch (e) { toast(e.message); }
  };
  showModal([
    h('h2', {}, 'People'),
    a.owned
      ? [editLink ? copyRow('Invite to edit', 'They sign in and can add, vote and comment.', editLink) : null,
        copyRow('View-only link', 'Anyone with it can look, not change.', viewLink)]
      : [copyRow('Board link', 'Anyone with this link can view and edit.', viewLink),
        isExample(state.board.name) || !signInReady ? null : h('div', { class: 'protect' },
          h('div', {}, h('b', {}, '🔒 Protect this board'), h('div', { class: 'muted small' }, 'Become the owner. Only people you invite can edit; you choose who can edit or just view.')),
          h('button', { class: 'primary pill', onclick: protect }, 'Protect'))],
    h('h4', { style: 'margin:18px 0 6px' }, 'On this board'),
    h('div', { class: 'people' }, people),
    isOwner ? h('p', { class: 'muted small' }, 'Only you, the owner, can change roles. ', h('a', { href: '#', onclick: async (e) => { e.preventDefault(); if (!confirm('Make a new invite link? The old one stops working.')) return; await api('POST', `/api/boards/${state.boardId}/invite`); await refresh(); shareBoard(); toast('New invite link made'); } }, 'Reset invite link')) : null,
    h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: closeModal }, 'Done')),
  ]);
}

// Reads the listing page in the person's own browser, so bot walls don't apply.
// `finish` gets b, the page packed as base64, and sends it to the board.
function captureJs(finish) {
  return `(()=>{const m={};document.querySelectorAll('meta[property],meta[name],meta[itemprop]').forEach(e=>{const k=(e.getAttribute('property')||e.getAttribute('name')||e.getAttribute('itemprop')||'').toLowerCase();if(/^(og:|twitter:|description$|price)/.test(k)&&!(k in m))m[k]=(e.content||'').slice(0,2000)});const j=[...document.querySelectorAll('script[type="application/ld+json"]')].map(s=>s.textContent.slice(0,30000)).slice(0,8);const im=[...new Set([...document.images].filter(i=>i.naturalWidth>=500&&i.naturalHeight>=300).map(i=>i.currentSrc||i.src).filter(s=>/^https?:/.test(s)))].slice(0,2);const d={url:location.href,title:document.title,meta:m,jsonld:j,images:im,text:(document.querySelector('main')||document.body).innerText.slice(0,20000)};const b=btoa(unescape(encodeURIComponent(JSON.stringify(d))));${finish}})()`;
}
let saveGeneral = false; // true when opened from the home page
const boardTarget = () => (!saveGeneral && state.board ? `${location.origin}/b/${state.boardId}` : `${location.origin}/save`);
const saveTo = () => (!saveGeneral && state.board ? `“${state.board.name}”` : 'the board you opened last');
function bookmarkletCode() {
  return 'javascript:' + encodeURIComponent(captureJs(`window.open(${JSON.stringify(boardTarget())}+'#import='+b,'_blank')`));
}
// For the iPhone Shortcut's "Run JavaScript on Web Page" step: hands back the
// board link with the page attached; the next step ("Open URLs") opens it.
function shortcutCode() {
  return captureJs(`completion(${JSON.stringify(boardTarget())}+'#import='+encodeURIComponent(b))`) + ';';
}

// iPhone: Safari Share → "Save to AptPilot" (a Shortcut each group sets up once).
function iphoneSteps() {
  const code = shortcutCode();
  const copy = h('button', { class: 'primary small', onclick: async () => {
    try { await navigator.clipboard.writeText(code); copy.textContent = '✓ Copied'; } catch { prompt('Copy this', code); }
  } }, 'Copy the script');
  const li = (...kids) => h('li', {}, ...kids);
  return h('div', { class: 'iphone-steps' },
    h('h3', { class: 'section-title' }, '📱 iPhone: Share → Save to AptPilot'),
    h('p', { class: 'muted small', style: 'margin-top:0' }, 'One person sets it up once (about 2 minutes), then sends the group the link. After that, saving is 2 taps from Safari.'),
    h('ol', { class: 'steps' },
      li(copy, h('span', { class: 'muted small' }, ` It saves to ${saveTo()}.`)),
      li('Open the ', h('b', {}, 'Shortcuts'), ' app → ', h('b', {}, '+'), '. Name it ', h('b', {}, 'Save to AptPilot'), '.'),
      li('Add the action ', h('b', {}, 'Run JavaScript on Web Page'), '. Delete the sample code and paste the script.'),
      li('Add the action ', h('b', {}, 'Open URLs'), '. It uses the JavaScript Result on its own.'),
      li('Tap ', h('b', {}, 'ⓘ'), ' (or the name at the top) → turn on ', h('b', {}, 'Show in Share Sheet'), '. Tap Done.'),
      li(h('b', {}, 'Share it with your group: '), 'long-press the Shortcut → Share → Copy iCloud Link, and text it. Friends tap it → Add Shortcut.')),
    h('p', { class: 'small', style: 'margin-bottom:0' }, h('b', {}, 'To save a listing: '), 'open it in Safari → Share → ', h('b', {}, 'Save to AptPilot'), '. The first time, tap Allow. In the StreetEasy or Zillow app, first tap Share → Open in Safari (or copy the link into Safari).'),
    h('p', { class: 'muted small' }, 'Use AptPilot in Safari at least once and sign in, so saves land under your name.'));
}

const isIphone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function showBookmarklet(opts) {
  saveGeneral = opts?.general === true;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const iphone = isIphone();
  if (iphone) {
    return showModal([h('h2', {}, 'Save listings in 2 taps'), iphoneSteps(), h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Done'))]);
  }
  const browser = (bar, body) => h('div', { class: 'bm-browser' },
    h('div', { class: 'bm-chrome' }, h('i'), h('i'), h('i'), h('span', { class: 'bm-url' })),
    h('div', { class: 'bm-bar' }, bar), h('div', { class: 'bm-body' }, body));
  const pill = (cls = '') => h('span', { class: 'bm-pill ' + cls }, '＋ AptPilot');
  const listing = h('div', { class: 'bm-listing' }, h('div', { class: 'bm-photo' }), h('div', {}, h('b', {}, '$3,450/mo'), h('div', { class: 'bm-line' }), h('div', { class: 'bm-line short' })));
  const step = (n, title, art) => h('div', { class: 'bm-step' }, art, h('div', { class: 'bm-cap' }, h('span', { class: 'bm-n' }, n), title));
  showModal([
    h('h2', {}, 'Save listings in 1 click'),
    h('p', { class: 'muted small' }, 'Works on any listing site, even ones that block pasted links.'),
    h('div', { class: 'bm-steps' },
      step(1, 'Drag the button up to your bookmarks bar', browser([h('span', { class: 'bm-slot' }, pill('bm-drop'))], h('div', { class: 'bm-blank' }))),
      step(2, 'Open any listing', browser([pill()], listing)),
      step(3, 'Click it. Your board opens, filled in', browser([pill('bm-click')], h('div', { class: 'bm-filled' },
        h('div', {}, '206 Scholes St ', h('em', {}, 'AUTO')), h('div', {}, '$3,450 · 1 bd ', h('em', {}, 'AUTO')))))),
    h('div', { class: 'bm-grab' },
      h('a', { class: 'bookmarklet', href: bookmarkletCode(), onclick: (e) => { e.preventDefault(); toast('Drag it to your bookmarks bar instead of clicking'); } }, '＋ AptPilot'),
      h('span', { class: 'muted small' }, '← drag this. No bookmarks bar? Press ', h('kbd', {}, mac ? '⌘ ⇧ B' : 'Ctrl ⇧ B'))),
    h('p', { class: 'muted small' }, !saveGeneral && state.board ? `Saves to ${saveTo()}. Make one button per board.` : 'Saves to the board you opened last on this browser.'),
    h('details', { class: 'iphone-fold' }, h('summary', {}, '📱 On iPhone? Set up Share → Save to AptPilot'), iphoneSteps()),
    h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Done')),
  ]);
}

async function handleImportHash() {
  const m = location.hash.match(/^#import=(.+)$/);
  if (!m) return;
  history.replaceState({}, '', location.pathname);
  let capture;
  try {
    capture = JSON.parse(decodeURIComponent(escape(atob(decodeURIComponent(m[1])))));
  } catch {
    return toast('That import link was cut off. Try the bookmark again.');
  }
  toast('Reading listing…');
  try {
    const l = await api('POST', `/api/boards/${state.boardId}/import`, { capture });
    await refresh();
    if (l.duplicate) return openExisting(l.existing);
    openReview(l.id);
  } catch (e) {
    toast(e.message);
  }
}

// ---------- photos ----------
const isLink = (v) => /^https?:\/\//i.test(v) || /^(www\.)?[\w-]+(\.[\w-]+)+\/\S*$/.test(v);
const MAX_PHOTOS = 2;
const imageFiles = (list) => [...(list || [])].filter((f) => f.type?.startsWith('image/'));

// Shrink to <=1600px JPEG in the browser so uploads stay small and fast.
async function shrink(file, max = 1600) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
}

async function uploadPhotos(listingId, files) {
  let ok = 0;
  for (const f of files) {
    try {
      const blob = await shrink(f);
      const res = await fetch(`/api/listings/${listingId}/photos`, {
        method: 'POST', body: blob, headers: { 'content-type': 'image/jpeg', 'x-user': encodeURIComponent(me.name) },
      });
      if (res.ok) ok++;
    } catch { /* unreadable image type; skip it */ }
  }
  if (ok < files.length) toast(`${files.length - ok} photo${files.length - ok > 1 ? 's' : ''} couldn’t be read`);
  return ok;
}

function pickFiles(onFiles) {
  const input = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none' });
  input.onchange = () => { onFiles(imageFiles(input.files)); input.remove(); };
  document.body.append(input);
  input.click();
}

const isPdf = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));

// Lets an element accept dropped image files (and, with onPdf, a listing PDF).
function dropTarget(el, onFiles, onPdf) {
  el.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); el.classList.add('dropping'); } });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('dropping'); });
  el.addEventListener('drop', (e) => {
    const pdf = onPdf && [...e.dataTransfer.files].find(isPdf);
    if (pdf) {
      e.preventDefault(); el.classList.remove('dropping');
      const imgs = imageFiles(e.dataTransfer.files);
      if (imgs.length) onFiles(imgs); // photos dropped with the PDF come along too
      return onPdf(pdf);
    }
    const files = imageFiles(e.dataTransfer.files);
    el.classList.remove('dropping');
    if (files.length) { e.preventDefault(); onFiles(files); }
  });
}

function coverOf(l) { return safeUrl(l.image) || l.photos?.[0]?.src || null; }
function photoList(l) { const srcs = (l.photos || []).map((p) => p.src); return srcs.length ? srcs : [safeUrl(l.image)].filter(Boolean); }

// Card thumbnail with ‹ › to flip through a place's photos without opening it.
const thumbIdx = new Map();
function thumbCycler(l) {
  const srcs = photoList(l);
  if (!srcs.length) return h('div', { class: 'thumb' }, '🏢');
  let i = Math.min(thumbIdx.get(l.id) || 0, srcs.length - 1);
  const img = h('img', { src: srcs[i], alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.style.visibility = 'hidden'; } });
  const count = h('span', { class: 'tcount' });
  const show = () => { img.style.visibility = ''; img.src = srcs[i]; count.textContent = `${i + 1}/${srcs.length}`; thumbIdx.set(l.id, i); };
  const step = (e, d) => { e.stopPropagation(); i = (i + d + srcs.length) % srcs.length; show(); };
  const wrap = h('div', { class: 'thumb cycler', title: 'Click to open · arrows to flip photos' }, img);
  if (srcs.length > 1) {
    wrap.append(
      h('button', { class: 'tnav prev', title: 'Previous photo', onclick: (e) => step(e, -1) }, '‹'),
      h('button', { class: 'tnav next', title: 'Next photo', onclick: (e) => step(e, 1) }, '›'),
      count);
    show();
  }
  return wrap;
}

function photoSection(l) {
  const room = MAX_PHOTOS - l.photos.length;
  const picker = h('div');
  // Both slots full: ask which photo the new one replaces, then delete it.
  const makeRoom = () => new Promise((resolve) => {
    const done = (p) => { picker.replaceChildren(); resolve(p); };
    picker.replaceChildren(h('div', { class: 'replace-pick' },
      h('b', {}, 'Both photo slots are full. Which one should the new photo replace?'),
      h('div', { class: 'row', style: 'gap:10px;margin-top:8px' },
        l.photos.map((p, i) => h('button', { type: 'button', class: 'replace-opt', onclick: () => done(p) },
          h('img', { src: p.src, referrerpolicy: 'no-referrer', alt: '' }), h('span', {}, `Replace photo ${i + 1}`))),
        h('button', { type: 'button', class: 'small ghost', onclick: () => done(null) }, 'Cancel'))));
    picker.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  const ensureRoom = async () => {
    if (room > 0) return true;
    const old = await makeRoom();
    if (!old) return false;
    await ensureName();
    await api('DELETE', `/api/photos/${old.id}`);
    return true;
  };
  const addFiles = async (files) => {
    if (!files.length) return;
    if (room <= 0) files = files.slice(0, 1);
    else if (files.length > room) { toast(`Only ${room === 1 ? 'the first photo' : `the first ${room}`} will be added (max ${MAX_PHOTOS})`); files = files.slice(0, room); }
    if (!(await ensureRoom())) return;
    await ensureName();
    toast(`Uploading ${files.length} photo${files.length > 1 ? 's' : ''}…`);
    const n = await uploadPhotos(l.id, files);
    if (n) toast(room > 0 ? `Added ${n} photo${n > 1 ? 's' : ''}` : 'Photo replaced');
    await refresh();
  };
  const grid = h('div', { class: 'photo-grid' },
    l.photos.map((p, i) => h('img', { src: p.src, loading: 'lazy', referrerpolicy: 'no-referrer', title: p.user ? `Added by ${p.user}` : '', onclick: () => lightbox(l, i), onerror: (e) => e.target.classList.add('broken') })),
    room > 0 ? h('button', { class: 'photo-add' + (l.photos.length ? '' : ' empty'), type: 'button', onclick: () => pickFiles(addFiles) }, '+', h('span', {}, 'Add photo')) : null);
  const sec = h('div', { class: 'section photo-section' },
    h('div', { class: 'row' }, h('h4', { class: 'spacer' }, `Photos (${l.photos.length}/${MAX_PHOTOS})`),
      room <= 0 ? h('button', { type: 'button', class: 'small', onclick: () => pickFiles(addFiles) }, '↻ Replace a photo') : null),
    grid,
    h('p', { class: 'small muted', style: 'margin:6px 0 0' }, room > 0
      ? 'Drag a photo or screenshot here, paste with ⌘V / Ctrl+V, or tap + to pick one.'
      : 'Full. Drop, paste or link a new photo and you’ll pick which one it replaces.'),
    photoUrlRow(l, ensureRoom),
    picker);
  dropTarget(sec, addFiles);
  sec.pasteFiles = addFiles;
  return sec;
}

// Add a photo by pasting its web address (right-click a listing photo > Copy image address).
function photoUrlRow(l, ensureRoom) {
  const input = h('input', { type: 'url', placeholder: 'Or paste a photo link: https://…', class: 'photo-url' });
  const add = async () => {
    const url = input.value.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) { toast('Paste a link that starts with https://'); input.focus(); return; }
    if (l.photos.some((p) => p.src === url)) { toast('That photo is already here'); return; }
    const full = l.photos.length >= MAX_PHOTOS;
    if (!(await ensureRoom())) return;
    await ensureName();
    const r = await api('POST', `/api/listings/${l.id}/photos`, { urls: [url] });
    input.value = '';
    toast(r?.added ? (full ? 'Photo replaced' : 'Photo added') : 'Couldn’t add that photo');
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
  return h('div', { class: 'row', style: 'margin-top:8px;gap:8px' }, input, h('button', { type: 'button', class: 'small', onclick: add }, 'Add link'));
}

function lightbox(l, start) {
  let i = start;
  const img = h('img', { referrerpolicy: 'no-referrer' });
  const cap = h('div', { class: 'lb-cap' });
  const ov = h('div', { class: 'lightbox', onclick: (e) => { if (e.target === ov) close(); } });
  const show = () => {
    const p = l.photos[i];
    img.src = p.src;
    cap.replaceChildren(`${i + 1} / ${l.photos.length}`, p.user ? ` · added by ${p.user}` : '',
      h('button', { class: 'small', onclick: async () => { await api('PATCH', `/api/listings/${l.id}`, { image: new URL(p.src, location.origin).href }); toast('Set as cover photo'); } }, 'Set as cover'),
      h('button', { class: 'small danger', onclick: async () => { if (!confirm('Delete this photo?')) return; await api('DELETE', `/api/photos/${p.id}`); close(); } }, 'Delete'));
  };
  const step = (d) => { i = (i + d + l.photos.length) % l.photos.length; show(); };
  const key = (e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1); if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  const close = () => { ov.remove(); document.removeEventListener('keydown', key, true); };
  ov.append(h('button', { class: 'lb-nav prev', onclick: () => step(-1) }, '‹'), img, h('button', { class: 'lb-nav next', onclick: () => step(1) }, '›'), cap, h('button', { class: 'lb-close', onclick: close }, '✕'));
  document.addEventListener('keydown', key, true);
  document.body.append(ov);
  show();
}

// Paste photos anywhere while a place is open.
document.addEventListener('paste', (e) => {
  const files = imageFiles(e.clipboardData?.files);
  const target = openModal && [...document.querySelectorAll('.photo-section')].pop();
  if (!files.length || !target) return;
  if (e.target.closest?.('.smart-add')) return; // the add box handles its own pastes
  e.preventDefault();
  target.pasteFiles(files);
});

// ---------- add / import ----------
// One box for everything: a link, an address, the listing page's text, or photos.
function showAdd(prefill = '') {
  let photos = [];
  const box = h('textarea', { rows: 4, placeholder: 'Paste a listing link or type an address.\n\nSite blocked? Open the listing, press ⌘A then ⌘C, and paste the whole page here.\nPhotos or screenshots (up to 2): paste or drop them too.' }, prefill);
  const thumbs = h('div', { class: 'queued' });
  const status = h('div');
  const go = h('button', { class: 'primary' }, 'Add');
  const addQueued = (files) => {
    const room = MAX_PHOTOS - photos.length;
    if (files.length > room) toast(`Up to ${MAX_PHOTOS} photos per place`);
    photos.push(...files.slice(0, Math.max(0, room)));
    drawThumbs();
    update();
  };
  const drawThumbs = () => thumbs.replaceChildren(...photos.map((f, i) => {
    const url = URL.createObjectURL(f);
    return h('div', { class: 'qthumb' }, h('img', { src: url }), h('button', { type: 'button', title: 'Remove', onclick: () => { photos.splice(i, 1); drawThumbs(); update(); } }, '×'));
  }), photos.length < MAX_PHOTOS ? h('button', { type: 'button', class: 'small ghost', onclick: () => pickFiles(addQueued) }, '📷 Add photos') : null);
  const read = () => {
    const v = box.value.trim();
    const url = (v.match(/https?:\/\/[^\s"'<>]+/) || [])[0] || (isLink(v) ? `https://${v}` : null);
    const rest = url ? v.replace(url, '').trim() : v;
    if (rest.length > 120 || rest.split('\n').length > 3) return { kind: 'text', url, text: v };
    if (url) return { kind: 'link', url };
    if (v) return { kind: 'address', address: v };
    return { kind: photos.length ? 'photos' : 'empty' };
  };
  const update = () => {
    const r = read();
    go.textContent = { text: 'Autofill from pasted page', link: 'Autofill from link', address: 'Add by address', photos: 'Add with photos', empty: 'Add' }[r.kind];
  };
  const finish = async (listing, review) => {
    if (listing.duplicate) { listing = listing.existing; review = listing.status === 'pending'; toast('Already on the board. Opened it instead of adding a copy.'); }
    if (photos.length) { status.replaceChildren(h('p', { class: 'muted small' }, `Uploading ${photos.length} photo(s)…`)); await uploadPhotos(listing.id, photos); }
    closeModal();
    await refresh();
    review ? openReview(listing.id) : openDetail(listing.id);
  };
  const importPdf = async (file) => {
    await ensureName();
    if (file.size > 30e6) return toast('That PDF is too big (30 MB max)');
    go.disabled = true;
    status.replaceChildren(h('p', { class: 'muted small' }, `Reading ${file.name || 'the PDF'}…`));
    let text;
    try {
      const { pdfToText } = await import('./pdftext.js');
      text = await pdfToText(new Uint8Array(await file.arrayBuffer()));
    } catch {
      go.disabled = false;
      return status.replaceChildren(h('div', { class: 'note', style: 'margin-top:12px' }, 'We couldn’t open that PDF. Try saving the listing again with Print → Save as PDF.'));
    }
    if (text.replace(/\s/g, '').length < 40) {
      go.disabled = false;
      return status.replaceChildren(h('div', { class: 'note', style: 'margin-top:12px' }, 'That PDF has no readable text (it may be a scanned image). Use Print → Save as PDF from the listing page instead.'));
    }
    const typed = read();
    return importWith({ pasted: text, from: 'pdf', url: typed.url || undefined });
  };
  const pdfInput = h('input', { type: 'file', accept: 'application/pdf,.pdf,image/*', multiple: true, style: 'display:none', onchange: () => {
    const files = [...pdfInput.files]; pdfInput.value = '';
    const imgs = imageFiles(files);
    if (imgs.length) addQueued(imgs);
    const f = files.find(isPdf);
    if (f) importPdf(f);
  } });
  const importWith = async (body) => {
    go.disabled = true;
    status.replaceChildren(h('p', { class: 'muted small' }, 'Reading the listing…'));
    try {
      await finish(await api('POST', `/api/boards/${state.boardId}/import`, body), true);
    } catch (e) {
      go.disabled = false;
      status.replaceChildren(blockedHelp(e, body.url, box, photos));
    }
  };
  go.onclick = async () => {
    await ensureName();
    const r = read();
    if (r.kind === 'empty') return box.focus();
    if (r.kind === 'text') return importWith({ pasted: r.text, url: r.url || undefined });
    if (r.kind === 'link') return importWith({ url: r.url });
    closeModal();
    manualAdd(r.kind === 'address' ? { address: r.address, title: r.address.split(',')[0] } : {}, photos);
  };
  box.addEventListener('input', update);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || read().kind !== 'text') && !e.shiftKey) { e.preventDefault(); go.click(); } });
  box.addEventListener('paste', (e) => {
    const files = imageFiles(e.clipboardData?.files);
    if (!files.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    addQueued(files);
  });
  const wrap = h('div', { class: 'smart-add' }, box, thumbs);
  dropTarget(wrap, addQueued, importPdf);
  showModal([
    h('h2', {}, 'Add a place'),
    wrap,
    h('div', { class: 'pdf-row' },
      h('button', { type: 'button', class: 'small', onclick: () => pdfInput.click() }, 'Import a PDF'),
      h('span', { class: 'muted small' }, 'On the listing, use Print → Save as PDF, then pick or drop it here (photos too).'), pdfInput),
    status,
    h('div', { class: 'row', style: 'margin-top:12px' },
      h('a', { href: '#', class: 'small', onclick: (e) => { e.preventDefault(); showBookmarklet(); } }, isIphone() ? 'Save from Safari in 2 taps' : 'Get the 1-click save button'),
      h('span', { class: 'spacer' }), go),
  ]);
  drawThumbs();
  update();
}

function blockedHelp(err, url, box, photos) {
  const note = h('div', { class: 'note', style: 'margin-top:12px' }, h('b', {}, err.message));
  if (!url) return note;
  note.append(
    h('p', { style: 'margin:8px 0 6px' }, (err.blocked ? 'This site blocks automatic reading.' : 'We couldn’t read that page.') + ' Easiest fix: open the listing, press ⌘A then ⌘C (Ctrl on Windows), and paste it into the box above under the link. Then click Autofill again.'),
    h('div', { class: 'row wrap' },
      h('button', { class: 'small', onclick: () => { box.focus(); box.setSelectionRange(box.value.length, box.value.length); box.value += '\n\n'; } }, 'I’ll paste the page'),
      h('button', { class: 'small', onclick: () => showBookmarklet() }, 'Use 1-click button'),
      h('button', { class: 'small', onclick: () => { closeModal(); manualAdd({ url, source: hostLabel(url) }, photos); } }, 'Just save the link')));
  return note;
}
const hostLabel = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return null; } };

function peopleText(v, pre = '') {
  if (v == null) return null;
  if (v === 0) return pre + 'no max';
  if (v >= 99) return pre + 'N/A';
  return pre + (v === 1 ? 'max 1' : v === 2 ? '2+ OK' : `max ${v}`);
}

// ---------- listing form (shared by review, manual add, edit) ----------
const FIELD_DEFS = [
  ['title', 'Title / building', 'text', 'full'],
  ['address', 'Address', 'text', 'full'],
  ['unit', 'Unit', 'text'],
  ['neighborhood', 'Neighborhood', 'text'],
  ['price', 'Price ($/mo)', 'number'],
  ['available', 'Available', 'text'],
  ['beds', 'Beds (0 = studio)', 'number'],
  ['baths', 'Baths', 'number'],
  ['sqft', 'Sq ft', 'number'],
  ['max_occupants', 'Max people allowed', 'people'],
  ['transit', 'Nearest subway', 'text', null, 'e.g. L · Morgan Av'],
  ['transit_min', 'Walk to subway (min)', 'number'],
  ['lease_months', 'Lease length', 'lease'],
  ['move_in_cost', 'Move-in cost ($ upfront)', 'number', null, 'First month + deposit + broker fee'],
  ['app_fee', 'Application fee ($)', 'number'],
  ['income_x', 'Income required (× rent)', 'number', null, `Usually ${INCOME_X_DEFAULT} in NYC`],
  ['no_fee', 'Broker fee', 'fee'],
  ['url', 'Listing link', 'url', 'full'],
  ['image', 'Photo URL', 'url', 'full'],
  ['description', 'Description', 'textarea', 'full'],
];

function listingForm(l = {}, { highlight = [], save = null, reopen = null } = {}) {
  // Adding a shared field opens another dialog: save this form first, then come back.
  const editField = async (f) => { if (save) await save(el.read()); showFieldEditor(f, reopen); };
  const inputs = {};
  const auto = new Set(highlight);
  const fields = FIELD_DEFS.map(([key, label, type, span, hint]) => {
    let input;
    if (type === 'textarea') input = h('textarea', { rows: 3 }, l[key] || '');
    else if (type === 'fee') {
      input = h('select', {}, h('option', { value: '' }, 'Unknown'), h('option', { value: 'true' }, 'No fee'), h('option', { value: 'false' }, 'Has broker fee'));
      input.value = l[key] === true ? 'true' : l[key] === false ? 'false' : '';
    } else if (type === 'people') {
      // Tap to pick, tap again to clear (= unknown). Stored: 1, 2 (2+), 0 (no max), 99 (N/A).
      let cur = l[key] == null ? '' : String(l[key]);
      if (cur && !['1', '2', '0', '99'].includes(cur)) cur = +cur >= 2 ? '2' : cur;
      const opts = [['1', '1'], ['2', '2+'], ['0', 'No max'], ['99', 'N/A']];
      const btns = opts.map(([v, t]) => h('button', { type: 'button', class: cur === v ? 'on' : '', onclick: () => { cur = cur === v ? '' : v; btns.forEach((b, i) => b.classList.toggle('on', opts[i][0] === cur)); } }, t));
      input = h('div', { class: 'seg people-pick' }, ...btns);
      Object.defineProperty(input, 'value', { get: () => cur });
    } else if (type === 'lease') {
      input = h('select', {}, [['', 'Unknown'], ['0', 'Month-to-month'], ...[6, 12, 13, 18, 24, 36].map((n) => [String(n), `${n} months`])]
        .map(([v, t]) => h('option', { value: v, selected: String(l[key] ?? '') === v }, t)));
    } else input = h('input', { type, value: l[key] ?? '', step: type === 'number' ? 'any' : null, placeholder: hint || null });
    inputs[key] = input;
    return h('label', { class: [span, auto.has(key) ? 'auto' : ''].filter(Boolean).join(' ') }, label, auto.has(key) ? h('span', { class: 'auto-tag' }, 'AUTO') : null, input);
  });

  let amenities = [...(l.amenities || [])];
  const amenBox = h('div', { class: 'row wrap' });
  const amenIn = h('input', { placeholder: 'Add amenity…', style: 'width:160px' });
  const keyBox = h('div');
  const drawKeys = () => keyBox.replaceChildren(amenityPicker(amenities, (next) => { amenities = next; drawKeys(); }));
  drawKeys();
  const drawAmen = () => amenBox.replaceChildren(
    ...otherAmenities(amenities).map((a) => h('span', { class: 'chip' + (auto.has('amenities') ? ' warn' : '') }, a, h('button', { type: 'button', title: 'Remove', onclick: () => { amenities = amenities.filter((x) => x !== a); drawAmen(); } }, '×'))),
    amenIn);
  amenIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && amenIn.value.trim()) { e.preventDefault(); amenities.push(amenIn.value.trim()); amenIn.value = ''; drawAmen(); amenIn.focus(); }
  });
  drawAmen();

  let custom = (l.custom || []).map((c) => ({ ...c }));
  const customBox = h('div');
  const drawCustom = () => customBox.replaceChildren(
    ...custom.map((c, i) => {
      const k = h('input', { value: c.key, placeholder: 'e.g. Laundry', oninput: (e) => { custom[i].key = e.target.value; } });
      const v = h('input', { value: c.value, placeholder: 'e.g. In basement, $2/load', oninput: (e) => { custom[i].value = e.target.value; } });
      return h('div', { class: 'kv' }, k, v, h('button', { type: 'button', class: 'ghost', title: 'Remove', onclick: () => { custom.splice(i, 1); drawCustom(); } }, '×'));
    }),
    h('button', { type: 'button', class: 'small', onclick: () => { custom.push({ key: '', value: '' }); drawCustom(); customBox.querySelector('.kv:last-of-type input')?.focus(); } }, '+ Add info (commute, laundry, landlord…)'));
  drawCustom();

  const extraInputs = {};
  const extraEls = boardFields().map((f) => {
    const v = l.extra?.[f.id];
    const input = f.type === 'yesno'
      ? h('select', {}, [['', '—'], ['true', 'Yes'], ['false', 'No']].map(([o, t]) => h('option', { value: o, selected: String(v ?? '') === o }, t)))
      : h('input', { type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'link' ? 'url' : 'text', step: f.type === 'number' ? 'any' : null, value: v ?? '' });
    extraInputs[f.id] = [f, input];
    return h('label', {}, f.label, reopen ? h('a', { href: '#', class: 'small muted', title: 'Rename or delete this field', style: 'margin-left:6px', onclick: (e) => { e.preventDefault(); editField(f); } }, '✎') : null, input);
  });
  const el = h('div', {},
    h('div', { class: 'grid2' }, fields, extraEls),
    reopen ? h('a', { href: '#', class: 'small', style: 'display:inline-block;margin-top:8px', onclick: (e) => { e.preventDefault(); editField(null); } }, '+ Add a field to every place (commute, laundry…)') : null,
    h('label', { style: 'margin-top:12px' }, 'Key amenities', auto.has('amenities') ? h('span', { class: 'auto-tag' }, 'AUTO') : null),
    keyBox,
    h('label', { style: 'margin-top:10px' }, 'Other amenities'),
    amenBox,
    h('label', { style: 'margin-top:12px' }, 'Extra info'),
    customBox);
  el.read = () => {
    const out = {};
    for (const [k, input] of Object.entries(inputs)) {
      const v = input.value.trim();
      out[k] = k === 'no_fee' ? (v === '' ? null : v === 'true') : v === '' ? null : v;
    }
    out.amenities = amenities;
    out.extra = Object.fromEntries(Object.entries(extraInputs).map(([id, [f, input]]) => {
      const v = input.value.trim();
      return [id, v === '' ? null : f.type === 'number' ? Number(v) : f.type === 'yesno' ? v === 'true' : v];
    }));
    out.custom = custom.filter((c) => c.key.trim() || c.value.trim()).map((c) => ({ key: c.key.trim(), value: c.value.trim() }));
    return out;
  };
  return el;
}

function manualAdd(prefill = {}, photos = []) {
  const form = listingForm(prefill);
  const save = h('button', { class: 'primary' }, 'Add to board');
  const warn = h('div');
  let checked = false;
  save.onclick = async () => {
    const data = form.read();
    if (!data.title && !data.address) return toast('Add at least a title or address');
    const d = findDupes(data, state.listings);
    if (!checked && (d.same || d.maybe)) {
      checked = true;
      warn.replaceChildren(dupeNote(d, { onOpen: (x) => { closeModal(); openDetail(x.id); }, onKeep: () => save.click() }));
      warn.scrollIntoView({ block: 'nearest' });
      return;
    }
    save.disabled = true;
    await ensureName();
    const l = await api('POST', `/api/boards/${state.boardId}/listings`, data);
    if (photos.length) { toast('Uploading photos…'); await uploadPhotos(l.id, photos); }
    closeModal();
    toast('Added');
    await refresh();
    openDetail(l.id);
  };
  showModal([h('h2', {}, 'Add a place manually'), photos.length ? h('p', { class: 'small muted' }, `📷 ${photos.length} photo(s) will be attached.`) : null, form, warn, h('div', { class: 'row', style: 'margin-top:16px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), save)]);
}

// ---------- review (human approval of autofill) ----------
function openReview(id) {
  const l = state.listings.find((x) => x.id === id);
  if (!l) return;
  const form = listingForm(l, { highlight: l.autofilled, save: (d) => api('PATCH', `/api/listings/${id}`, d), reopen: () => openReview(id) });
  const approve = h('button', { class: 'primary' }, 'Approve & add to board');
  approve.onclick = async () => {
    approve.disabled = true;
    await api('PATCH', `/api/listings/${id}`, { ...form.read(), status: 'approved' });
    closeModal();
    toast('Approved and added to the ranking');
    state.tab = state.tab === 'review' && pending().length > 1 ? 'review' : 'rank';
    await refresh();
  };
  const saveDraft = async () => { await api('PATCH', `/api/listings/${id}`, form.read()); closeModal(); toast('Saved. Still waiting for approval.'); };
  const discard = async () => { if (confirm('Discard this import?')) { await api('DELETE', `/api/listings/${id}`); closeModal(); toast('Discarded'); } };
  const d = findDupes(l, state.listings);
  const dupe = dupeNote(d, { onOpen: async (old) => {
    await api('DELETE', `/api/listings/${id}`); closeModal(); await refresh(); openDetail(old.id); toast('Opened the one already on the board');
  } });
  showModal([
    h('h2', {}, 'Review autofilled details'),
    dupe,
    l.import_note ? h('div', { class: 'note ok' }, l.import_note, ' ', l.added_by ? `Imported by ${l.added_by}.` : '') : null,
    h('p', { class: 'muted small' }, 'Fields marked ', h('span', { class: 'auto-tag' }, 'AUTO'), ' were filled in automatically. Check them against the listing, fix anything wrong, then approve.'),
    photoSection(l),
    form,
    h('div', { class: 'row', style: 'margin-top:16px' },
      h('button', { class: 'danger ghost', onclick: discard }, 'Discard'),
      h('span', { class: 'spacer' }),
      h('button', { onclick: saveDraft }, 'Save for later'),
      approve),
  ]);
}

// ---------- detail drawer ----------
function openDetail(id, { edit = false } = {}) {
  state.openId = id;
  if (whatsNew(state.listings.find((x) => x.id === id) || {}).length) { markOpened(id); render(); }
  const box = showModal(h('div'), { drawer: true, onClose: () => { state.openId = null; } });
  openModal.listingId = id;
  let editing = edit;
  const draw = (l) => {
    if (!l) return closeModal();
    box.replaceChildren(...[
      h('button', { class: 'close', onclick: closeModal }, '✕'),
      h('div', { class: 'body' }, editing ? editView(l) : detailBody(l))].filter(Boolean));
  };
  const editView = (l) => {
    const form = listingForm(l, { save: (d) => api('PATCH', `/api/listings/${l.id}`, d), reopen: () => openDetail(l.id, { edit: true }) });
    return h('div', {}, h('h2', {}, 'Edit details'), form,
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' },
        h('button', { onclick: () => { editing = false; draw(l); } }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => { await api('PATCH', `/api/listings/${l.id}`, form.read()); editing = false; toast('Saved'); } }, 'Save')));
  };
  const detailBody = (l) => {
    const why = h('textarea', { rows: 2, placeholder: 'Why? e.g. Real rent is $4,810 for a 1-year lease' });
    const ruleOutBox = h('div', { class: 'note rule-out', hidden: true },
      h('b', {}, '✋ Rule this place out'),
      why,
      h('div', { class: 'row' }, h('span', { class: 'spacer' }),
        h('button', { class: 'small ghost', onclick: () => { ruleOutBox.hidden = true; } }, 'Cancel'),
        h('button', { class: 'small primary', onclick: async () => { await ensureName(); await api('PATCH', `/api/listings/${l.id}`, { stage: 'passed', out_reason: why.value.trim() || null }); toast('Moved to Ruled out'); } }, 'Rule out')));
    const facts = [
      ['Price per ft²', l.price && l.sqft ? `$${(l.price / l.sqft).toFixed(2)}` : null],
      ['Broker fee', l.no_fee === true ? 'No fee' : l.no_fee === false ? 'Yes' : null],
      ['Available', l.available],
      ['Lease', l.lease_months === 0 ? 'Month-to-month' : l.lease_months ? `${l.lease_months} months` : null],
      ['Move-in cost', l.move_in_cost ? fmtMoney(l.move_in_cost) : null],
      ['Application fee', l.app_fee != null ? fmtMoney(l.app_fee) : null],
      ['Income needed', l.price ? `${fmtMoney(l.price * (l.income_x || INCOME_X_DEFAULT))}/yr (${l.income_x || INCOME_X_DEFAULT}× rent${l.income_x ? '' : ', typical'})` : null],
      ['Max people', peopleText(l.max_occupants)],
      ['Location', l.lat != null ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); closeModal(); showOnMap(l.id); } }, 'See it next to our other places') : null],
      ['Nearest subway', l.transit ? `🚇 ${l.transit}${l.transit_min ? ` · ${l.transit_min} min walk` : ''}` : null],
      ...boardFields().map((f) => [f.label, f.type === 'link' && safeUrl(l.extra?.[f.id]) ? h('a', { href: l.extra[f.id], target: '_blank', rel: 'noopener noreferrer' }, 'Open ↗') : (fmtExtra(f, l.extra?.[f.id]) || h('span', { class: 'muted' }, '—'))]),
      ...l.custom.map((c) => [c.key || 'Note', c.value]),
    ].filter(([, v]) => v);
    const layout = [bedsLabel(l.beds), l.baths != null ? `${fmtNum(l.baths)} ba` : null, l.sqft ? `${fmtNum(l.sqft)} ft²` : null].filter(Boolean).join(' • ');
    const where = [l.neighborhood, l.title && l.address && !sameStreet(l.title, l.address) ? l.address : null, unitText(l) ? `Unit ${unitText(l).slice(2)}` : null].filter(Boolean).join(' • ');
    return h('div', {},
      h('div', { class: 'row title-row' },
        h('div', { class: 'spacer' },
          h('h2', { class: 'place-title' }, l.title || l.address || 'Untitled place'),
          h('div', { class: 'row wrap', style: 'gap:10px;margin-top:6px' },
            l.price ? h('span', { class: 'badge' }, fmtMoney(l.price)) : null,
            layout ? h('span', { class: 'lead muted' }, layout) : null),
          h('div', { class: 'byline' }, h('span', { class: 'dot' }), (l.stage && l.stage !== 'interested' ? stageLabel(l.stage).toUpperCase() : 'ADDED'),
            h('span', { class: 'muted' }, l.source ? ` · ${l.source}` : '')),
          trail(l) ? h('div', { class: 'trail' }, trail(l)) : null,
          buildingLine(l),
          safeUrl(l.url) ? h('a', { class: 'listing-link', href: l.url, target: '_blank', rel: 'noopener noreferrer' }, `View listing on ${l.source || 'the site'} ↗`) : null),
        voteButtons(l)),
      l.status === 'approved' && !['passed', 'unavailable'].includes(l.stage) ? stageStepper(l) : null,
      l.status === 'approved' ? statusSection(l) : null,
      l.stage === 'passed'
        ? h('div', { class: 'note warn-note' }, `✋ Ruled out: ${l.out_reason || 'we passed'}`,
          h('button', { class: 'small', onclick: () => api('PATCH', `/api/listings/${l.id}`, { stage: 'interested', out_reason: null }).then(() => toast('Back in the ranking')) }, 'Put back in'))
        : null,
      ruleOutBox,
      l.status === 'approved' && l.stage !== 'unavailable' && looksUnavailable(l.description)
        ? h('div', { class: 'note warn-note' }, 'The listing says it’s not available. ',
          h('button', { class: 'small', onclick: () => api('PATCH', `/api/listings/${l.id}`, { stage: 'unavailable' }).then(() => toast('Moved to Ruled out: no units available')) }, 'Mark no units available'))
        : null,
      photoSection(l),
      where ? h('p', { class: 'where' }, where) : null,
      placeMap(l),
      h('div', { class: 'boxed' }, facts.length ? h('h4', {}, 'Details') : null,
        facts.length ? h('dl', { class: 'facts-table' }, facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null,
        h('h4', { style: facts.length ? 'margin-top:14px' : '' }, 'Amenities ', h('span', { class: 'muted small', style: 'text-transform:none;letter-spacing:0;font-weight:500' }, 'tap to set, saves for everyone')),
        amenityPicker(l.amenities, async (next) => { await ensureName(); await api('PATCH', `/api/listings/${l.id}`, { amenities: next }); }),
        otherAmenities(l.amenities).length ? h('div', { class: 'row wrap', style: 'margin-top:12px' }, otherAmenities(l.amenities).map((a) => h('span', { class: 'chip good' }, a))) : null,
        l.description ? h('details', { style: 'margin-top:10px' }, h('summary', { class: 'small muted' }, 'Listing description'), h('p', { class: 'small', style: 'white-space:pre-wrap' }, l.description)) : null),
      whySection(l),
      reviewSection(l),
      commentSection(l),
      h('div', { class: 'action-bar' },
        l.status === 'approved' && l.stage !== 'passed' ? h('button', { class: 'pill', title: 'Move to Ruled out with your own reason', onclick: () => { ruleOutBox.hidden = false; ruleOutBox.scrollIntoView({ block: 'center', behavior: 'smooth' }); why.focus(); } }, 'Rule out') : null,
        l.status === 'approved' ? (l.stage === 'unavailable'
          ? h('button', { class: 'pill', onclick: () => api('PATCH', `/api/listings/${l.id}`, { stage: 'interested' }).then(() => toast('Back in the ranking')) }, 'Available again')
          : h('button', { class: 'pill', title: 'Move to Ruled out: no units available', onclick: () => api('PATCH', `/api/listings/${l.id}`, { stage: 'unavailable' }).then(() => toast('Moved to Ruled out: no units available')) }, 'None available')) : null,
        h('button', { class: 'pill', onclick: () => { editing = true; draw(l); } }, 'Edit'),
        l.status === 'archived'
          ? h('button', { class: 'pill', onclick: () => api('PATCH', `/api/listings/${l.id}`, { status: 'approved' }).then(() => toast('Restored')) }, 'Restore')
          : h('button', { class: 'pill', onclick: () => api('PATCH', `/api/listings/${l.id}`, { status: 'archived' }).then(() => { closeModal(); toast('Archived'); }) }, 'Archive'),
        h('button', { class: 'pill danger', onclick: async () => { if (confirm('Delete this place and all its comments and reviews?')) { await api('DELETE', `/api/listings/${l.id}`); closeModal(); toast('Deleted'); } } }, 'Delete')));
  };
  draw(state.listings.find((x) => x.id === id));
  // Don't redraw under someone mid-typing; catch up when they leave the field.
  const typing = () => box.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  openModal.refresh = (l) => { if (editing) return; if (typing()) pendingRefresh = l; else draw(l); };
  let pendingRefresh = null;
  box.addEventListener('focusout', () => setTimeout(() => {
    if (pendingRefresh && !typing()) { const l = pendingRefresh; pendingRefresh = null; draw(l); }
  }, 0));
}

function reviewSection(l) {
  const mine = l.reviews.find((r) => r.user === me.name);
  let rating = mine?.rating || 0;
  const picker = h('div', { class: 'star-pick' });
  const drawStars = () => picker.replaceChildren(...[1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', class: n <= rating ? 'on' : '', title: `${n} star${n > 1 ? 's' : ''}`, onclick: () => { rating = n; drawStars(); } }, '★')));
  drawStars();
  const body = h('textarea', { rows: 2, placeholder: 'How was the viewing? Light, noise, landlord, smell, neighborhood vibe…' }, mine?.body || '');
  const others = l.reviews.filter((r) => r.user !== me.name);
  const avg = l.reviews.length ? l.reviews.reduce((s, r) => s + r.rating, 0) / l.reviews.length : null;
  return h('div', { class: 'section' },
    h('h4', {}, 'Reviews', avg ? h('span', { class: 'stars', style: 'margin-left:8px;text-transform:none' }, `${stars(avg)} ${avg.toFixed(1)}`) : null),
    others.map((r) => h('div', { class: 'comment' }, h('span', { class: 'who' }, r.user), h('span', { class: 'stars', style: 'margin-left:6px' }, stars(r.rating)), h('span', { class: 'when' }, timeAgo(r.updated_at)), r.body ? h('p', {}, r.body) : null)),
    h('div', { style: 'margin-top:8px' },
      h('div', { class: 'row' }, h('span', { class: 'small muted' }, mine ? 'Your review' : 'Add your review'), picker),
      body,
      h('div', { class: 'row', style: 'margin-top:6px;justify-content:flex-end' },
        mine ? h('button', { class: 'ghost small', onclick: () => api('PUT', `/api/listings/${l.id}/review`, { rating: 0 }).then(() => toast('Review removed')) }, 'Remove') : null,
        h('button', { class: 'primary', onclick: async () => {
          if (!rating) return toast('Pick a star rating');
          await ensureName();
          await api('PUT', `/api/listings/${l.id}/review`, { rating, body: body.value.trim() });
          body.blur();
          toast('Review saved');
        } }, mine ? 'Update review' : 'Save review'))));
}

function commentSection(l) {
  const input = h('textarea', { rows: 2, placeholder: 'Questions for the broker, thoughts, “can we see it Saturday?”…' });
  const post = async () => {
    if (!input.value.trim()) return;
    await ensureName();
    await api('POST', `/api/listings/${l.id}/comments`, { body: input.value.trim() });
    input.value = '';
    input.blur();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) post(); });
  return h('div', { class: 'section comments-section' },
    h('h4', {}, `Notes & comments (${l.comments.length})`),
    l.comments.map((c) => h('div', { class: 'comment' },
      h('span', { class: 'who' }, c.user), h('span', { class: 'when' }, timeAgo(c.created_at)),
      c.user === me.name ? h('button', { class: 'ghost small', style: 'padding:0 6px;float:right', title: 'Delete', onclick: () => api('DELETE', `/api/comments/${c.id}`) }, '×') : null,
      h('p', {}, c.body))),
    h('div', { style: 'margin-top:8px' }, input, h('div', { class: 'row', style: 'margin-top:6px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: post }, 'Add note'))));
}


// ---------- feedback ----------
function showFeedback() {
  const text = h('textarea', { rows: 5, placeholder: 'What was confusing, broken, or missing? What would make this easier?', maxlength: 4000 });
  const send = async () => {
    const v = text.value.trim();
    if (!v) return text.focus();
    try {
      await api('POST', '/api/feedback', { text: v, boardId: state.boardId, page: location.pathname });
      closeModal();
      toast('Thanks! Feedback sent.');
    } catch (e) { toast(e.message); }
  };
  showModal([
    h('h2', {}, '💬 Send feedback'),
    h('p', { class: 'muted small' }, 'Goes straight to the person building AptPilot. Your name is attached if you set one.'),
    text,
    h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), h('button', { class: 'primary', onclick: send }, 'Send')),
  ]);
}
document.body.append(h('button', { class: 'feedback-fab', onclick: showFeedback, title: 'Send feedback' }, '💬'));

async function renderFeedbackPage() {
  const key = new URLSearchParams(location.hash.slice(1)).get('key') || '';
  const res = await fetch(`/api/feedback?key=${encodeURIComponent(key)}`);
  if (!res.ok) return $app().replaceChildren(h('div', { class: 'hero-home' }, h('h1', {}, 'Not found')));
  const rows = await res.json();
  $app().replaceChildren(h('div', { class: 'hero-home', style: 'max-width:760px' },
    h('h1', {}, 'Feedback'), h('p', { class: 'muted' }, `${rows.length} message${rows.length === 1 ? '' : 's'}`),
    rows.map((r) => h('div', { class: 'card', style: 'padding:14px;margin:10px 0;display:block' },
      h('div', { class: 'muted small' }, `${r.user || 'Anonymous'} · ${new Date(r.created_at).toLocaleString()} · ${r.page || ''}`),
      h('p', { style: 'white-space:pre-wrap;margin:6px 0 0' }, r.text)))));
}

window.addEventListener('popstate', route);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (a && !e.metaKey && !e.ctrlKey && a.target !== '_blank') { e.preventDefault(); history.pushState({}, '', a.href); route(); }
});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// The app now lives at aptpilot.vercel.app. Old collabhome links forward there and bring
// your name and recent boards along (browsers keep saved data per address).
const HOME_HOST = 'aptpilot.vercel.app';
const carryKeys = ['ch:name', 'ch:boards', 'ch:tab'];
const moveIn = new URLSearchParams(location.search).get('move');
if (moveIn) {
  try {
    const data = JSON.parse(decodeURIComponent(escape(atob(moveIn))));
    if (data['ch:name'] && !localStorage.getItem('ch:name')) localStorage.setItem('ch:name', data['ch:name']);
    const mine = JSON.parse(localStorage.getItem('ch:boards') || '[]');
    const merged = [...mine, ...JSON.parse(data['ch:boards'] || '[]').filter((b) => !mine.some((m) => m.id === b.id))];
    localStorage.setItem('ch:boards', JSON.stringify(merged.slice(0, 12)));
  } catch {}
  history.replaceState({}, '', location.pathname + location.hash);
}
if (/^collabhome(-[a-z0-9-]+)?\.vercel\.app$/.test(location.hostname)) {
  const data = Object.fromEntries(carryKeys.map((k) => [k, localStorage.getItem(k)]).filter(([, v]) => v));
  const q = Object.keys(data).length ? `?move=${encodeURIComponent(btoa(unescape(encodeURIComponent(JSON.stringify(data)))))}` : '';
  location.replace(`https://${HOME_HOST}${location.pathname}${q}${location.hash}`);
} else loadMe().finally(route);
