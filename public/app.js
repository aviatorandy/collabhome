// CollabHome client: plain DOM, no build step.
import { CRITERIA, rankListings } from './score.js';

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
  return `${Math.floor(s / 86400)}d ago`;
};
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 2600);
}

const me = {
  get name() { return localStorage.getItem('ch:name') || ''; },
  set name(v) { localStorage.setItem('ch:name', v); },
};
function rememberBoard(board) {
  const list = JSON.parse(localStorage.getItem('ch:boards') || '[]').filter((b) => b.id !== board.id);
  list.unshift({ id: board.id, name: board.name });
  localStorage.setItem('ch:boards', JSON.stringify(list.slice(0, 12)));
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-user': encodeURIComponent(me.name) },
    body: body ? JSON.stringify({ user: me.name, ...body }) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); Object.assign(e, data); throw e; }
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
    const input = h('input', { placeholder: 'e.g. Sam', value: me.name, maxlength: 40 });
    const save = () => {
      const v = input.value.trim();
      if (!v) return input.focus();
      me.name = v;
      closeModal();
      resolve(v);
      if (state.board) joinBoard().then(refresh);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    showModal([
      h('h2', {}, 'What should we call you?'),
      h('p', { class: 'muted small' }, 'Your name shows on your votes, comments, reviews and ranking. No account needed.'),
      input,
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: save }, 'Continue')),
    ]);
  });
}
async function ensureName() { return me.name || askName(); }

// ---------- app state ----------
const state = { boardId: null, board: null, listings: [], rankings: {}, members: [], tab: 'rank', sort: 'best', openId: null, version: null };

function route() {
  const m = location.pathname.match(/^\/b\/([a-z0-9]+)/);
  if (m) loadBoard(m[1]);
  else renderHome();
}

// ---------- home ----------
function renderHome() {
  const name = h('input', { placeholder: 'e.g. Brooklyn 2BR search', maxlength: 120 });
  const create = async () => {
    await ensureName();
    const b = await api('POST', '/api/boards', { name: name.value.trim() || 'Our apartment hunt' });
    history.pushState({}, '', `/b/${b.id}`);
    route();
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') create(); });
  const recent = JSON.parse(localStorage.getItem('ch:boards') || '[]');
  $app().replaceChildren(h('div', { class: 'hero-home' },
    h('h1', {}, '🏠 CollabHome'),
    h('p', { class: 'muted' }, 'Hunt for a place together. Paste a StreetEasy, Apartments.com or Zillow link, we autofill the details, someone approves them, and everyone ranks, votes, reviews and comments.'),
    h('div', { class: 'row', style: 'margin:22px 0' }, name, h('button', { class: 'primary', onclick: create, style: 'white-space:nowrap' }, 'Start a board')),
    recent.length ? h('div', {}, h('h4', { class: 'muted' }, 'Your boards'),
      h('ul', {}, recent.map((b) => h('li', {}, h('a', { href: `/b/${b.id}` }, b.name))))) : null,
  ));
}

// ---------- board ----------
// Serverless hosts can't hold live connections, so open tabs poll a tiny
// version number and only refetch the board when it changes.
let pollTimer = null;
function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if (document.hidden || !state.boardId) return;
    try {
      const { version } = await api('GET', `/api/boards/${state.boardId}/version`);
      if (version !== state.version) await refresh();
    } catch { /* offline for a moment; try again next tick */ }
  }, 4000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.boardId) refresh().catch(() => {}); });

async function joinBoard() {
  if (me.name && state.boardId && !state.members.includes(me.name)) {
    await api('POST', `/api/boards/${state.boardId}/members`, {});
  }
}

async function loadBoard(id) {
  state.boardId = id;
  try {
    await refresh();
  } catch (e) {
    const msg = e.message?.includes('database') || e.message?.includes('Database') ? e.message : 'This board doesn’t exist, or the link was copied incompletely.';
    $app().replaceChildren(h('div', { class: 'hero-home' }, h('h1', {}, 'Can’t open this board'), h('p', {}, msg), h('p', {}, h('a', { href: '/' }, 'Go home'))));
    return;
  }
  rememberBoard(state.board);
  await ensureName();
  await joinBoard();
  await refresh();
  startPolling();
  handleImportHash();
}

async function refresh() {
  const data = await api('GET', `/api/boards/${state.boardId}`);
  Object.assign(state, { board: data.board, listings: data.listings, rankings: data.rankings, members: data.members, version: data.board.version });
  document.title = `${data.board.name} · CollabHome`;
  render();
}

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

const SORTS = {
  best: ['Best match', null],
  fit: ['Criteria fit', (a, b) => (a.fails.length > 0) - (b.fails.length > 0) || (b.fit ?? -1) - (a.fit ?? -1)],
  votes: ['Group drag ranking', (a, b) => (a.avgPos ?? 1e9) - (b.avgPos ?? 1e9) || b.opinion - a.opinion],
  price: ['Price, low to high', (a, b) => (a.l.price ?? 1e12) - (b.l.price ?? 1e12)],
  sqft: ['Size, largest first', (a, b) => (b.l.sqft ?? -1) - (a.l.sqft ?? -1)],
  newest: ['Newest first', (a, b) => b.l.id - a.l.id],
};

function render() {
  if (!state.board) return;
  const nameInput = h('input', { class: 'board-name', value: state.board.name, maxlength: 120, title: 'Rename board' });
  nameInput.addEventListener('change', () => api('PATCH', `/api/boards/${state.boardId}`, { name: nameInput.value.trim() || state.board.name }));

  const tabs = [
    ['rank', 'Ranking'],
    ['mine', 'My order'],
    ['review', 'Needs review', pending().length],
    ['archived', 'Archived', null],
  ];
  const tabEl = h('div', { class: 'tabs' }, tabs.map(([k, label, count]) => h('button', {
    class: state.tab === k ? 'active' : '', onclick: () => { state.tab = k; render(); },
  }, label, count ? h('span', { class: 'count' }, count) : null)));

  $app().replaceChildren(
    h('header', { class: 'top' }, h('div', { class: 'inner' },
      h('a', { class: 'brand', href: '/' }, '🏠'),
      nameInput,
      h('div', { class: 'members', title: 'People on this board' }, state.members.map((m) => h('span', { class: 'avatar' + (m === me.name ? ' me' : ''), title: m === me.name ? `${m} (you, click to rename)` : m, onclick: m === me.name ? askName : null }, m.slice(0, 1).toUpperCase()))),
      h('span', { class: 'spacer' }),
      h('button', { onclick: showCriteria }, '🎯 Criteria'),
      h('button', { onclick: shareBoard }, '🔗 Invite'),
      h('button', { onclick: showBookmarklet }, '🔖 Import'),
      h('button', { class: 'primary', onclick: showAdd }, '+ Add place'),
    )),
    h('main', {}, tabEl, renderTab()),
  );
  if (state.openId) {
    const l = state.listings.find((x) => x.id === state.openId);
    if (l && openModal?.listingId === l.id) openModal.refresh?.(l);
  }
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
    return a.length ? h('div', { class: 'list' }, a.map((l) => card(l, {}))) : h('div', { class: 'hint' }, 'Archived places (rented, ruled out) show up here.');
  }
  if (!approved().length) {
    return h('div', { class: 'hint' },
      h('p', { style: 'margin-top:0' }, h('b', {}, 'No places yet. '), 'Click ', h('b', {}, '+ Add place'), ' and paste a StreetEasy, Apartments.com or Zillow link.'),
      h('p', { style: 'margin-bottom:0' }, 'Invite your roommates or partner with ', h('b', {}, '🔗 Invite'), '. Everyone votes and drags their own order; set 🎯 Criteria to score places automatically.'));
  }
  if (state.tab === 'mine') {
    const { ranked, unranked } = myOrder();
    const byId = new Map(approved().map((l) => [l.id, l]));
    const all = [...ranked, ...unranked];
    const list = h('div', { class: 'list' }, all.map((id, i) => card(byId.get(id), { rank: i + 1, draggable: true, isNew: i >= ranked.length })));
    enableDrag(list);
    return h('div', {},
      h('p', { class: 'muted small' }, 'Drag cards (or use the arrows) into your personal order. Everyone’s order feeds the group opinion in Ranking.'),
      unranked.length && ranked.length ? h('p', { class: 'small note ok' }, `${unranked.length} new place${unranked.length > 1 ? 's are' : ' is'} at the bottom. Drag ${unranked.length > 1 ? 'them' : 'it'} into place.`) : null,
      list);
  }
  const rows = ranked();
  const cmp = SORTS[state.sort]?.[1];
  if (cmp) rows.sort((a, b) => cmp(a, b) || a.l.id - b.l.id);
  const active = Object.values(state.board.criteria || {}).filter((c) => c.weight || c.must).length;
  const sel = h('select', { style: 'width:auto', onchange: (e) => { state.sort = e.target.value; render(); } },
    Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k, selected: state.sort === k }, label)));
  const matches = rows.filter((r) => r.match).length;
  return h('div', {},
    h('div', { class: 'row wrap', style: 'margin-bottom:10px' },
      h('span', { class: 'small muted' }, 'Sort by'), sel,
      h('span', { class: 'spacer' }),
      h('button', { class: 'small', onclick: showCriteria }, active ? `🎯 ${active} criteria set` : '🎯 Set criteria')),
    state.sort === 'best' ? h('p', { class: 'muted small', style: 'margin-top:0' },
      matches ? `${matches} Match${matches > 1 ? 'es' : ''} (everyone gave a 👍) on top. ` : 'When everyone gives a place a 👍 it becomes a Match and jumps to the top. ',
      active ? 'Then half criteria fit, half group opinion. Places failing a must-have sink to the bottom.' : 'Set criteria (price, size, dogs…) to score places automatically.') : null,
    h('div', { class: 'list' }, rows.map((r, i) => card(r.l, { rank: i + 1, info: r }))));
}

function stars(avg) {
  const full = Math.round(avg);
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

function voteButtons(l) {
  const mine = l.votes.find((v) => v.user === me.name)?.value || 0;
  const ups = l.votes.filter((v) => v.value > 0);
  const downs = l.votes.filter((v) => v.value < 0);
  const vote = async (e, v) => {
    e.stopPropagation();
    await ensureName();
    await api('PUT', `/api/listings/${l.id}/vote`, { value: mine === v ? 0 : v });
  };
  return h('div', { class: 'votes' },
    h('button', { class: 'vote up' + (mine > 0 ? ' on' : ''), title: ups.map((v) => v.user).join(', ') || 'Thumbs up', onclick: (e) => vote(e, 1) }, '👍 ', ups.length),
    h('button', { class: 'vote down' + (mine < 0 ? ' on' : ''), title: downs.map((v) => v.user).join(', ') || 'Thumbs down', onclick: (e) => vote(e, -1) }, '👎 ', downs.length));
}

function factsLine(l) {
  const bits = [bedsLabel(l.beds), l.baths != null ? `${fmtNum(l.baths)} ba` : null, l.sqft ? `${fmtNum(l.sqft)} ft²` : null].filter(Boolean);
  return h('div', { class: 'facts' },
    l.price ? h('span', { class: 'price' }, fmtMoney(l.price)) : h('span', { class: 'muted' }, 'No price'),
    bits.length ? ` · ${bits.join(' · ')}` : '',
    l.price && l.sqft ? h('span', { class: 'muted small' }, ` · $${(l.price / l.sqft).toFixed(2)}/ft²`) : '');
}

function card(l, { rank, info, draggable, isNew, pending: isPending }) {
  const avgRating = l.reviews.length ? l.reviews.reduce((s, r) => s + r.rating, 0) / l.reviews.length : null;
  const img = safeUrl(l.image);
  const el = h('div', {
    class: 'card' + (isPending ? ' pending' : ''), 'data-id': l.id, draggable: draggable ? 'true' : null,
    onclick: () => (isPending ? openReview(l.id) : openDetail(l.id)),
  },
    h('div', { class: 'rank' },
      draggable ? h('div', { class: 'handle', title: 'Drag to reorder' }, '⋮⋮') : null,
      rank ? `#${rank}` : isPending ? '📝' : '',
      info ? h('span', { class: 'sub', title: 'Overall score' }, `${info.score}`) : null),
    img ? h('img', { class: 'thumb', src: img, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('div', { class: 'thumb' }, '🏢')) }) : h('div', { class: 'thumb' }, '🏢'),
    h('div', {},
      h('h3', {}, l.title || l.address || 'Untitled place', l.unit && !(l.title || '').includes(l.unit) ? ` #${l.unit}` : ''),
      h('div', { class: 'muted small' }, [l.neighborhood, l.address && l.address !== l.title ? l.address : null].filter(Boolean).join(' · ')),
      factsLine(l),
      h('div', { class: 'meta' },
        info?.match ? h('span', { class: 'chip match', title: 'Everyone gave this a thumbs up' }, '✨ Match') : null,
        info?.fit != null ? h('span', { class: 'chip ' + (info.fit >= 70 ? 'good' : ''), title: info.parts.map((p) => `${p.label}: ${p.value}`).join('\n') }, `Fit ${info.fit}`) : null,
        info?.fails.length ? h('span', { class: 'chip bad', title: 'Fails a must-have' }, `✗ ${info.fails.join(', ')}`) : null,
        info && !info.match && info.ups.length && info.waitingOn.length ? h('span', { class: 'chip' }, `Waiting on ${info.waitingOn.join(', ')}`) : null,
        isPending ? h('span', { class: 'chip warn' }, 'Needs approval') : null,
        isNew ? h('span', { class: 'chip warn' }, 'Not ranked yet') : null,
        l.no_fee === true ? h('span', { class: 'chip good' }, 'No fee') : l.no_fee === false ? h('span', { class: 'chip warn' }, 'Broker fee') : null,
        l.available ? h('span', { class: 'chip' }, `Avail. ${l.available}`) : null,
        l.source ? h('span', { class: 'chip' }, l.source) : null)),
    h('div', { class: 'side' },
      isPending ? h('button', { class: 'primary', onclick: (e) => { e.stopPropagation(); openReview(l.id); } }, 'Review') : voteButtons(l),
      !isPending ? h('div', { class: 'small muted' },
        avgRating ? h('span', { class: 'stars', title: `${avgRating.toFixed(1)} from ${l.reviews.length} review(s)` }, stars(avgRating)) : null,
        avgRating ? ` ${l.reviews.length}  ` : '',
        `💬 ${l.comments.length}`) : null,
      draggable ? h('div', { class: 'move' },
        h('button', { title: 'Move up', onclick: (e) => { e.stopPropagation(); moveMine(l.id, -1); } }, '▲'),
        h('button', { title: 'Move down', onclick: (e) => { e.stopPropagation(); moveMine(l.id, 1); } }, '▼')) : null),
  );
  return el;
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

// ---------- criteria ----------
const WEIGHTS = [[0, 'Off'], [1, 'Nice'], [2, 'Important'], [3, 'Top priority']];

function showCriteria() {
  const draft = JSON.parse(JSON.stringify(state.board.criteria || {}));
  const rowsEl = h('div', { class: 'crit-list' });
  const draw = () => rowsEl.replaceChildren(...CRITERIA.map((c) => {
    const cfg = (draft[c.key] ||= { weight: 0, must: false, value: null });
    const seg = h('div', { class: 'seg' }, WEIGHTS.map(([w, label]) => h('button', {
      type: 'button', class: cfg.weight === w ? 'on' : '', onclick: () => { cfg.weight = w; draw(); },
    }, label)));
    const must = h('label', { class: 'must' }, h('input', { type: 'checkbox', checked: cfg.must, onchange: (e) => { cfg.must = e.target.checked; draw(); } }), ' Must-have');
    const threshold = c.kind === 'num' && cfg.must
      ? h('input', { type: 'number', step: 'any', class: 'thresh', placeholder: c.must, value: cfg.value ?? '', oninput: (e) => { cfg.value = e.target.value === '' ? null : Number(e.target.value); } })
      : null;
    return h('div', { class: 'crit' + (cfg.weight || cfg.must ? ' active' : '') }, h('div', { class: 'crit-name' }, c.label), seg, must, threshold);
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
    h('p', { class: 'muted small' }, 'Shared by everyone on the board. Weights score each place 0–100. Must-haves push places that fail them to the bottom. Unknown details count as neutral, so fill in missing info to sharpen the ranking.'),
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
    return h('span', { class: 'chip' + (v > 0 ? ' good' : v < 0 ? ' bad' : '') }, `${v > 0 ? '👍' : v < 0 ? '👎' : '…'} ${m}`);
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
function shareBoard() {
  const link = `${location.origin}/b/${state.boardId}`;
  navigator.clipboard?.writeText(link).then(() => toast('Invite link copied'), () => {});
  showModal([
    h('h2', {}, 'Invite people'),
    h('p', { class: 'muted small' }, 'Anyone with this link can view and contribute. They just pick a name, no sign-up.'),
    h('input', { value: link, readonly: true, onfocus: (e) => e.target.select() }),
    h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: closeModal }, 'Done')),
  ]);
}

function bookmarkletCode() {
  const target = `${location.origin}/b/${state.boardId}`;
  // Runs on the listing page in the user's own browser, so bot walls don't apply.
  const src = `(()=>{const m={};document.querySelectorAll('meta[property],meta[name],meta[itemprop]').forEach(e=>{const k=(e.getAttribute('property')||e.getAttribute('name')||e.getAttribute('itemprop')||'').toLowerCase();if(/^(og:|twitter:|description$|price)/.test(k)&&!(k in m))m[k]=(e.content||'').slice(0,2000)});const j=[...document.querySelectorAll('script[type="application/ld+json"]')].map(s=>s.textContent.slice(0,30000)).slice(0,8);const im=[...document.images].filter(i=>i.naturalWidth>400).map(i=>i.currentSrc||i.src).filter(s=>/^https?:/.test(s)).slice(0,3);const d={url:location.href,title:document.title,meta:m,jsonld:j,images:im,text:(document.querySelector('main')||document.body).innerText.slice(0,20000)};const b=btoa(unescape(encodeURIComponent(JSON.stringify(d))));window.open(${JSON.stringify(target)}+'#import='+b,'_blank')})()`;
  return 'javascript:' + encodeURIComponent(src);
}

function showBookmarklet() {
  showModal([
    h('h2', {}, '1-click import from any listing site'),
    h('p', { class: 'muted small' }, 'StreetEasy, Zillow and Apartments.com often block servers from reading their pages. This button runs in your own browser instead, so it works even when pasting a link doesn’t.'),
    h('ol', { class: 'steps' },
      h('li', {}, 'Drag this button to your bookmarks bar: ', h('a', { class: 'bookmarklet', href: bookmarkletCode(), onclick: (e) => { e.preventDefault(); toast('Drag it to your bookmarks bar instead of clicking'); } }, '＋ CollabHome')),
      h('li', {}, 'Open any listing (StreetEasy, Apartments.com, Zillow, Craigslist…).'),
      h('li', {}, 'Click the bookmark. This board opens with the details filled in for you to approve.')),
    h('p', { class: 'muted small' }, 'The bookmark is tied to this board. On a phone, use “+ Add place” and paste the page text instead.'),
    h('div', { class: 'row', style: 'justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Close')),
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
    openReview(l.id);
  } catch (e) {
    toast(e.message);
  }
}

// ---------- add / import ----------
function showAdd() {
  const url = h('input', { placeholder: 'Paste a listing link, or type an address' });
  const status = h('div');
  const go = h('button', { class: 'primary' }, 'Add');
  const doImport = async (body) => {
    await ensureName();
    go.disabled = true;
    status.replaceChildren(h('p', { class: 'muted small' }, 'Reading the listing…'));
    try {
      const l = await api('POST', `/api/boards/${state.boardId}/import`, body);
      closeModal();
      await refresh();
      openReview(l.id);
    } catch (e) {
      go.disabled = false;
      status.replaceChildren(blockedHelp(e, url.value.trim(), doImport));
    }
  };
  const isLink = (v) => /^https?:\/\//i.test(v) || /^[\w-]+(\.[\w-]+)+\/\S*/.test(v);
  const update = () => { go.textContent = isLink(url.value.trim()) ? 'Autofill from link' : 'Add by address'; };
  url.addEventListener('input', update);
  go.onclick = () => {
    const v = url.value.trim();
    if (!v) return url.focus();
    if (isLink(v)) doImport({ url: /^https?:/i.test(v) ? v : `https://${v}` });
    else manualAdd({ address: v, title: v.split(',')[0] });
  };
  url.addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
  showModal([
    h('h2', {}, 'Add a place'),
    h('label', {}, 'Address or listing link', url),
    h('div', { class: 'row', style: 'margin-top:10px' },
      h('button', { class: 'ghost small', onclick: () => pasteFlow('', doImport) }, 'Paste page text instead'),
      h('span', { class: 'spacer' }), go),
    status,
    h('p', { class: 'muted small', style: 'margin-bottom:0' }, 'A link autofills price, beds, baths, size, fee, amenities and photo, then a person approves it. An address opens a form you fill in yourself.'),
  ]);
  update();
}

function blockedHelp(err, url, doImport) {
  const box = h('div', { class: 'note', style: 'margin-top:12px' }, h('b', {}, err.message));
  if (err.blocked) {
    box.append(
      h('p', { style: 'margin:8px 0 4px' }, 'Two ways around it:'),
      h('ol', { class: 'steps', style: 'margin:0' },
        h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showBookmarklet(); } }, 'Use the 1-click import bookmark'), ' on the listing page (best).'),
        h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); pasteFlow(url, doImport); } }, 'Copy and paste the page'), ' (Ctrl/Cmd+A, then Ctrl/Cmd+C on the listing).')));
  }
  return box;
}

function pasteFlow(url, doImport) {
  const urlIn = h('input', { value: url || '', placeholder: 'Listing link (optional)', type: 'url' });
  const text = h('textarea', { rows: 9, placeholder: 'On the listing page press Ctrl/Cmd+A, then Ctrl/Cmd+C, and paste here.' });
  const go = h('button', { class: 'primary' }, 'Autofill from text');
  const status = h('div');
  go.onclick = async () => {
    if (!text.value.trim()) return text.focus();
    go.disabled = true;
    try {
      const l = await api('POST', `/api/boards/${state.boardId}/import`, { pasted: text.value, url: urlIn.value.trim() || undefined });
      closeModal();
      await refresh();
      openReview(l.id);
    } catch (e) {
      go.disabled = false;
      status.replaceChildren(h('div', { class: 'note' }, e.message));
    }
  };
  showModal([
    h('h2', {}, 'Paste the listing page'),
    h('label', {}, 'Link', urlIn),
    h('label', { style: 'margin-top:10px' }, 'Page text', text),
    status,
    h('div', { class: 'row', style: 'margin-top:12px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), go),
  ]);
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
  ['no_fee', 'Broker fee', 'fee'],
  ['url', 'Listing link', 'url', 'full'],
  ['image', 'Photo URL', 'url', 'full'],
  ['description', 'Description', 'textarea', 'full'],
];

function listingForm(l = {}, { highlight = [] } = {}) {
  const inputs = {};
  const auto = new Set(highlight);
  const fields = FIELD_DEFS.map(([key, label, type, span]) => {
    let input;
    if (type === 'textarea') input = h('textarea', { rows: 3 }, l[key] || '');
    else if (type === 'fee') {
      input = h('select', {}, h('option', { value: '' }, 'Unknown'), h('option', { value: 'true' }, 'No fee'), h('option', { value: 'false' }, 'Has broker fee'));
      input.value = l[key] === true ? 'true' : l[key] === false ? 'false' : '';
    } else input = h('input', { type, value: l[key] ?? '', step: type === 'number' ? 'any' : null });
    inputs[key] = input;
    return h('label', { class: [span, auto.has(key) ? 'auto' : ''].filter(Boolean).join(' ') }, label, auto.has(key) ? h('span', { class: 'auto-tag' }, 'AUTO') : null, input);
  });

  let amenities = [...(l.amenities || [])];
  const amenBox = h('div', { class: 'row wrap' });
  const amenIn = h('input', { placeholder: 'Add amenity…', style: 'width:160px' });
  const drawAmen = () => amenBox.replaceChildren(
    ...amenities.map((a) => h('span', { class: 'chip' + (auto.has('amenities') ? ' warn' : '') }, a, h('button', { type: 'button', title: 'Remove', onclick: () => { amenities = amenities.filter((x) => x !== a); drawAmen(); } }, '×'))),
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

  const el = h('div', {},
    h('div', { class: 'grid2' }, fields),
    h('label', { style: 'margin-top:10px' }, 'Amenities', auto.has('amenities') ? h('span', { class: 'auto-tag' }, 'AUTO') : null),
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
    out.custom = custom.filter((c) => c.key.trim() || c.value.trim()).map((c) => ({ key: c.key.trim(), value: c.value.trim() }));
    return out;
  };
  return el;
}

function manualAdd(prefill = {}) {
  const form = listingForm(prefill);
  const save = h('button', { class: 'primary' }, 'Add to board');
  save.onclick = async () => {
    const data = form.read();
    if (!data.title && !data.address) return toast('Add at least a title or address');
    save.disabled = true;
    await ensureName();
    const l = await api('POST', `/api/boards/${state.boardId}/listings`, data);
    closeModal();
    toast('Added');
    await refresh();
    openDetail(l.id);
  };
  showModal([h('h2', {}, 'Add a place manually'), form, h('div', { class: 'row', style: 'margin-top:16px;justify-content:flex-end' }, h('button', { onclick: closeModal }, 'Cancel'), save)]);
}

// ---------- review (human approval of autofill) ----------
function openReview(id) {
  const l = state.listings.find((x) => x.id === id);
  if (!l) return;
  const form = listingForm(l, { highlight: l.autofilled });
  const approve = h('button', { class: 'primary' }, '✓ Approve & add to board');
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
  showModal([
    h('h2', {}, 'Review autofilled details'),
    l.import_note ? h('div', { class: 'note ok' }, l.import_note, ' ', l.added_by ? `Imported by ${l.added_by}.` : '') : null,
    h('p', { class: 'muted small' }, 'Fields marked ', h('span', { class: 'auto-tag' }, 'AUTO'), ' were filled in automatically. Check them against the listing, fix anything wrong, then approve.'),
    safeUrl(l.image) ? h('img', { src: l.image, referrerpolicy: 'no-referrer', style: 'width:100%;max-height:200px;object-fit:cover;border-radius:10px;margin-bottom:12px', onerror: (e) => e.target.remove() }) : null,
    form,
    h('div', { class: 'row', style: 'margin-top:16px' },
      h('button', { class: 'danger ghost', onclick: discard }, 'Discard'),
      h('span', { class: 'spacer' }),
      h('button', { onclick: saveDraft }, 'Save for later'),
      approve),
  ]);
}

// ---------- detail drawer ----------
function openDetail(id) {
  state.openId = id;
  const box = showModal(h('div'), { drawer: true, onClose: () => { state.openId = null; } });
  openModal.listingId = id;
  let editing = false;
  const draw = (l) => {
    if (!l) return closeModal();
    box.replaceChildren(...[
      h('button', { class: 'close', onclick: closeModal }, '✕'),
      safeUrl(l.image) ? h('img', { class: 'hero', src: l.image, referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
      h('div', { class: 'body' }, editing ? editView(l) : detailBody(l))].filter(Boolean));
  };
  const editView = (l) => {
    const form = listingForm(l);
    return h('div', {}, h('h2', {}, 'Edit details'), form,
      h('div', { class: 'row', style: 'margin-top:14px;justify-content:flex-end' },
        h('button', { onclick: () => { editing = false; draw(l); } }, 'Cancel'),
        h('button', { class: 'primary', onclick: async () => { await api('PATCH', `/api/listings/${l.id}`, form.read()); editing = false; toast('Saved'); } }, 'Save')));
  };
  const detailBody = (l) => {
    const facts = [
      ['Price', l.price ? fmtMoney(l.price) + (l.sqft ? ` ($${(l.price / l.sqft).toFixed(2)}/ft²)` : '') : null],
      ['Layout', [bedsLabel(l.beds), l.baths != null ? `${fmtNum(l.baths)} bath` : null, l.sqft ? `${fmtNum(l.sqft)} ft²` : null].filter(Boolean).join(' · ') || null],
      ['Address', [l.address, l.unit ? `Unit ${l.unit}` : null].filter(Boolean).join(', ') || null],
      ['Neighborhood', l.neighborhood],
      ['Broker fee', l.no_fee === true ? 'No fee' : l.no_fee === false ? 'Yes' : null],
      ['Available', l.available],
      ...l.custom.map((c) => [c.key || 'Note', c.value]),
    ].filter(([, v]) => v);
    return h('div', {},
      h('div', { class: 'row', style: 'align-items:flex-start' },
        h('div', { class: 'spacer' },
          h('h2', { style: 'margin-bottom:2px' }, l.title || l.address || 'Untitled place'),
          h('div', { class: 'muted small' }, l.added_by ? `Added by ${l.added_by}` : '', l.approved_by && l.approved_by !== l.added_by ? ` · approved by ${l.approved_by}` : '', l.source ? ` · ${l.source}` : '')),
        voteButtons(l)),
      h('div', { class: 'row wrap', style: 'margin:12px 0' },
        safeUrl(l.url) ? h('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer' }, h('button', {}, `Open on ${l.source || 'site'} ↗`)) : null,
        h('button', { onclick: () => { editing = true; draw(l); } }, '✎ Edit details'),
        l.status === 'archived'
          ? h('button', { onclick: () => api('PATCH', `/api/listings/${l.id}`, { status: 'approved' }).then(() => toast('Restored')) }, 'Restore')
          : h('button', { onclick: () => api('PATCH', `/api/listings/${l.id}`, { status: 'archived' }).then(() => { closeModal(); toast('Archived'); }) }, 'Archive'),
        h('button', { class: 'ghost danger', onclick: async () => { if (confirm('Delete this place and all its comments and reviews?')) { await api('DELETE', `/api/listings/${l.id}`); closeModal(); toast('Deleted'); } } }, 'Delete')),
      facts.length ? h('dl', { class: 'facts-table' }, facts.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : null,
      l.amenities.length ? h('div', { class: 'row wrap', style: 'margin-top:10px' }, l.amenities.map((a) => h('span', { class: 'chip good' }, a))) : null,
      l.description ? h('details', { style: 'margin-top:10px' }, h('summary', { class: 'small muted' }, 'Listing description'), h('p', { class: 'small', style: 'white-space:pre-wrap' }, l.description)) : null,
      whySection(l),
      reviewSection(l),
      commentSection(l));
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
  return h('div', { class: 'section' },
    h('h4', {}, `Notes & comments (${l.comments.length})`),
    l.comments.map((c) => h('div', { class: 'comment' },
      h('span', { class: 'who' }, c.user), h('span', { class: 'when' }, timeAgo(c.created_at)),
      c.user === me.name ? h('button', { class: 'ghost small', style: 'padding:0 6px;float:right', title: 'Delete', onclick: () => api('DELETE', `/api/comments/${c.id}`) }, '×') : null,
      h('p', {}, c.body))),
    h('div', { style: 'margin-top:8px' }, input, h('div', { class: 'row', style: 'margin-top:6px;justify-content:flex-end' }, h('button', { class: 'primary', onclick: post }, 'Add note'))));
}

window.addEventListener('popstate', route);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="/"]');
  if (a && !e.metaKey && !e.ctrlKey && a.target !== '_blank') { e.preventDefault(); history.pushState({}, '', a.href); route(); }
});
route();
