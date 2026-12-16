// Anush Aryal- Checkers Game Client
// Checkers: one shared online game.
// You join with a name and the password. The first person is red, the second is black, everyone else watches.
// The server (server.js) checks the password and every move; this page draws the board and sends your moves.

const $ = id => document.getElementById(id);
const boardEl = $('board');
const CROWN = '<svg viewBox="0 0 24 24"><path fill="#e8b23a" d="M3 7l5 5 4-7 4 7 5-5-2 12H5z"/></svg>';
const sgn = Math.sign;

// ---------- Rules (same as the server, used here to highlight legal moves) ----------
// Board: 64 squares. 1 = red, 2 = red king, -1 = black, -2 = black king, 0 = empty.
function dirs(p) {
  if (Math.abs(p) == 2) return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  return p > 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}
function jumpsFrom(b, sq, p, path, caps, out) {
  let found = false;
  const r = sq >> 3, c = sq & 7;
  for (const [dr, dc] of dirs(p)) {
    const lr = r + 2 * dr, lc = c + 2 * dc;
    if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
    const m = (r + dr) * 8 + c + dc, l = lr * 8 + lc;
    if (b[m] && sgn(b[m]) == -sgn(p) && !caps.includes(m) && b[l] == 0) {
      found = true;
      const np = path.concat(l), nc = caps.concat(m);
      if (Math.abs(p) == 1 && (p > 0 ? lr == 0 : lr == 7)) out.push({ path: np, caps: nc });
      else jumpsFrom(b, l, p, np, nc, out);
    }
  }
  if (!found && path.length > 1) out.push({ path, caps });
}
function moves(b, t) {
  const J = [], M = [];
  for (let s = 0; s < 64; s++) {
    const p = b[s];
    if (!p || sgn(p) != t) continue;
    const bb = b.slice(); bb[s] = 0;
    jumpsFrom(bb, s, p, [s], [], J);
    if (J.length) continue;
    const r = s >> 3, c = s & 7;
    for (const [dr, dc] of dirs(p)) {
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
      if (!b[nr * 8 + nc]) M.push({ path: [s, nr * 8 + nc], caps: [] });
    }
  }
  return J.length ? J : M;
}

// ---------- State ----------
let G = null;      // latest game state from the server
let pre = [];      // squares you have clicked for the move you are making
let waiting = false; // sent a move, waiting for the server
let anim = null;   // piece slide animation for the next render
let ws = null;
let joined = false;

function mySide() { return G && G.role == 'r' ? 1 : G && G.role == 'b' ? -1 : 0; }
function myTurn() {
  return !!G && !G.over && !!G.red && !!G.black && G.turn == mySide() && !waiting;
}
function legal() { return myTurn() ? moves(G.b, G.turn) : []; }
function matching(ms) { return ms.filter(m => pre.every((x, i) => m.path[i] == x)); }

// ---------- Connection ----------
function connect(first) {
  ws = new WebSocket((location.protocol == 'https:' ? 'wss://' : 'ws://') + location.host);
  ws.onopen = () => first();
  ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } onServer(m); };
  ws.onclose = () => {
    ws = null;
    if (!joined) return;
    $('msg').textContent = 'Reconnecting…';
    $('sub').textContent = 'Lost the connection to the server';
    setTimeout(() => connect(() => send({ t: 'join', token: sessionStorage.getItem('ck-token') })), 1500);
  };
}

function send(obj) { if (ws && ws.readyState == 1) ws.send(JSON.stringify(obj)); }

function onServer(m) {
  if (m.t == 'welcome') {
    joined = true;
    sessionStorage.setItem('ck-token', m.token); // lets a reload keep your seat
    $('join').classList.add('hide');
    $('game').classList.remove('hide');
  } else if (m.t == 'denied') {
    // a saved seat that has expired just shows the join screen; a typed attempt shows why it failed
    const wasRejoin = joined || !!sessionStorage.getItem('ck-token');
    joined = false;
    sessionStorage.removeItem('ck-token');
    showJoin(wasRejoin ? '' : m.msg);
  } else if (m.t == 'state') {
    const prev = G;
    const lastChanged = !prev || JSON.stringify(prev.last) != JSON.stringify(m.last);
    if (lastChanged && m.last && !waiting) {
      const f = m.last[m.last.length - 2], to = m.last[m.last.length - 1];
      anim = { to, dx: (f & 7) - (to & 7), dy: (f >> 3) - (to >> 3) };
    }
    if (!prev || JSON.stringify(prev.b) != JSON.stringify(m.b) || prev.role != m.role || prev.over != m.over) pre = [];
    G = m;
    waiting = false;
    render();
  } else if (m.t == 'error') {
    waiting = false;
    pre = [];
    render();
  }
}

function showJoin(error) {
  $('game').classList.add('hide');
  $('join').classList.remove('hide');
  $('err').textContent = error || '';
  $('joinBtn').disabled = false;
}

// ---------- Playing ----------
function click(sq) {
  if (!myTurn()) return;
  const ms = legal(), p = G.b[sq];
  // selecting (or deselecting) one of your pieces
  if (p && sgn(p) == G.turn && pre.length <= 1) {
    pre = ms.some(m => m.path[0] == sq) ? (pre[0] == sq ? [] : [sq]) : [];
    anim = null;
    render();
    return;
  }
  if (!pre.length) return;
  // choosing a destination square
  const cand = matching(ms).filter(m => m.path[pre.length] == sq);
  if (!cand.length) return;
  const prev = pre[pre.length - 1];
  pre.push(sq);
  anim = { to: sq, dx: (prev & 7) - (sq & 7), dy: (prev >> 3) - (sq >> 3) };
  const done = cand.find(m => m.path.length == pre.length);
  if (done) {
    send({ t: 'move', path: done.path });
    waiting = true;
  }
  render();
}

// ---------- Drawing ----------
function nameOf(side) {
  const p = side == 'r' ? G.red : G.black;
  return p ? p.name : side == 'r' ? 'Red' : 'Black';
}

function statusText(must) {
  if (!G.red || !G.black) {
    return ['Waiting for a second player', 'The game starts when someone else joins'];
  }
  if (G.over) {
    const msg = G.over == 'draw' ? 'Draw' : G.role == G.over ? 'You win!' : `${nameOf(G.over)} wins`;
    return [msg, G.role == 'watch' ? 'Waiting for the players to start a new game' : 'Press New game to play again'];
  }
  const turnSide = G.turn == 1 ? 'r' : 'b';
  const colour = G.turn == 1 ? 'red' : 'black';
  if (G.role == 'watch') return [`${nameOf(turnSide)} to move (${colour})`, 'You are watching. You will play if a player leaves.'];
  if (G.turn == mySide()) {
    return ['Your move', waiting ? 'Sending…'
      : pre.length > 1 ? 'Keep jumping: pick the next square'
      : must ? 'A capture is available, so you must take it'
      : pre.length ? 'Pick a highlighted square'
      : 'Pick a piece with a gold ring'];
  }
  const opp = turnSide == 'r' ? G.red : G.black;
  return [`${nameOf(turnSide)}'s move`, opp.online ? 'Waiting for them to move' : 'They lost connection; waiting for them to come back'];
}

function render() {
  if (!G) return;
  const ms = legal(), cands = matching(ms);
  let b = G.b, ghost = new Set();
  if (pre.length > 1) {
    // show the piece where you have moved it so far
    b = b.slice();
    const f = pre[0], t = pre[pre.length - 1];
    b[t] = b[f];
    b[f] = 0;
    const c0 = cands[0] || moves(G.b, G.turn).find(m => pre.every((x, i) => m.path[i] == x));
    if (c0) c0.caps.slice(0, pre.length - 1).forEach(x => ghost.add(x));
  }
  const starts = new Set(ms.map(m => m.path[0]));
  const must = ms.length && ms[0].caps.length;
  const targets = new Set(pre.length && !waiting ? cands.map(m => m.path[pre.length]) : []);
  const lastSet = new Set(G.last || []);
  const flip = G.role == 'b'; // black sees the board from their side
  const fs = flip ? -1 : 1;

  let h = '';
  for (let v = 0; v < 64; v++) {
    const i = flip ? 63 - v : v;
    const r = i >> 3, c = i & 7;
    if (!((r + c) % 2)) { h += '<div class="sq" aria-hidden="true"></div>'; continue; }
    const p = b[i];
    let cls = 'sq d';
    if (lastSet.has(i)) cls += ' last';
    if (!pre.length && starts.has(i)) cls += ' can pick' + (must ? ' must' : '');
    else if (pre.length <= 1 && starts.has(i)) cls += ' pick';
    if (pre.length && pre[pre.length - 1] == i) cls += ' sel';
    if (targets.has(i)) cls += ' pick';
    let inner = '';
    if (p) {
      const mv = anim && anim.to == i;
      inner = `<span class="pc ${p > 0 ? 'r' : 'b'}${ghost.has(i) ? ' ghost' : ''}${mv ? ' mv' : ''}"` +
        `${mv ? ` style="--dx:${anim.dx * fs};--dy:${anim.dy * fs}"` : ''}>${Math.abs(p) == 2 ? CROWN : ''}</span>`;
    } else if (targets.has(i)) {
      inner = '<span class="dot"></span>';
    }
    const label = `${'abcdefgh'[c]}${8 - r}` + (p ? (p > 0 ? ' red' : ' black') + (Math.abs(p) == 2 ? ' king' : '') : '');
    h += `<button class="${cls}" data-i="${i}" aria-label="${label}">${inner}</button>`;
  }
  boardEl.innerHTML = h;
  anim = null;

  // status
  $('chip').className = 'chip ' + (G.turn == 1 ? 'r' : 'b');
  const [msg, sub] = statusText(must);
  $('msg').textContent = msg;
  $('sub').textContent = sub;

  renderPeople();

  // captured pieces
  let rc = 0, bc = 0;
  for (const p of G.b) { if (p > 0) rc++; else if (p < 0) bc++; }
  const tray = (n, cl) => Array.from({ length: n }, () => `<i class="chip ${cl}"></i>`).join('')
    || '<span class="none">none yet</span>';
  $('trayB').innerHTML = tray(12 - bc, 'b');
  $('trayR').innerHTML = tray(12 - rc, 'r');

  // buttons
  const isPlayer = G.role == 'r' || G.role == 'b';
  $('newBtn').classList.toggle('hide', !isPlayer);
  $('again').classList.toggle('hide', !isPlayer);

  // game over popup
  $('over').classList.toggle('on', !!G.over);
  if (G.over) {
    $('overT').textContent = msg;
    $('overS').textContent = G.over == 'draw'
      ? '40 moves each with no progress.'
      : `${rc} red and ${bc} black pieces left on the board.`;
  }
}

function personRow(p, chipClass, emptyText) {
  const li = document.createElement('li');
  const icon = document.createElement('i');
  icon.className = chipClass;
  const nm = document.createElement('span');
  if (!p) {
    nm.textContent = emptyText;
    nm.className = 'empty';
    li.append(icon, nm);
    return li;
  }
  nm.textContent = p.name;
  if (!p.online) nm.className = 'off';
  li.append(icon, nm);
  if (p.id == G.you) {
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = 'you';
    li.append(tag);
  }
  return li;
}

function renderPeople() {
  const pl = $('players');
  pl.replaceChildren(
    personRow(G.red, 'chip r', 'Waiting for a player…'),
    personRow(G.black, 'chip b', 'Waiting for a player…'),
  );
  const wl = $('watchers');
  wl.replaceChildren();
  if (!G.spectators.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No one watching';
    wl.append(li);
  }
  G.spectators.forEach((p, i) => {
    const li = personRow(p, 'eye', '');
    if (i == 0 && p.id != G.you) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'next up';
      li.append(tag);
    } else if (i == 0) {
      li.lastChild.textContent = 'you · next up';
    }
    wl.append(li);
  });
}

// ---------- Buttons ----------
$('join').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('name').value.trim();
  const password = $('password').value;
  if (!name) return showJoin('Please enter your name.');
  $('joinBtn').disabled = true;
  $('err').textContent = '';
  const go = () => send({ t: 'join', name, password });
  if (ws && ws.readyState == 1) go(); else connect(go);
});

boardEl.addEventListener('click', e => {
  const t = e.target.closest('button.sq');
  if (t) click(+t.dataset.i);
});

function newGame() {
  if (G && !G.over && !confirm('Start a new game? The current game will be lost.')) return;
  send({ t: 'newgame' });
}
$('newBtn').addEventListener('click', newGame);
$('again').addEventListener('click', newGame);

$('leave').addEventListener('click', () => {
  if (!confirm('Leave the game?')) return;
  joined = false;
  send({ t: 'leave' });
  sessionStorage.removeItem('ck-token');
  G = null;
  if (ws) ws.close();
  $('password').value = '';
  showJoin('');
});

// ---------- Start ----------
// After a reload, rejoin with the saved token so you keep your seat.
const saved = sessionStorage.getItem('ck-token');
if (saved && location.protocol != 'file:') {
  connect(() => send({ t: 'join', token: saved }));
} else if (location.protocol == 'file:') {
  showJoin('Start the server first (npm start), then open http://localhost:3000');
}
