//Anush Aryal- Checkers Game Server
// Checkers server: one shared game.
// Everyone joins with a name and the password. The first person is red, the second is black,
// everyone after that watches. If a player leaves, the spectator who has waited longest takes their seat.

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.GAME_PASSWORD || 'secret123';
const RECONNECT_MS = 15000; // a player who reloads or drops has 15 s to come back before losing their seat

// ---------- Rules ----------
// Board: 64 squares. 1 = red, 2 = red king, -1 = black, -2 = black king, 0 = empty. Red moves first.
const sgn = Math.sign;

function initialBoard() {
  const b = Array(64).fill(0);
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
    if ((r + c) % 2) { if (r < 3) b[r * 8 + c] = -1; else if (r > 4) b[r * 8 + c] = 1; }
  }
  return b;
}
function dirs(p) {
  if (Math.abs(p) == 2) return [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  return p > 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
}
function jumpsFrom(b, sq, p, pth, caps, out) {
  let found = false;
  const r = sq >> 3, c = sq & 7;
  for (const [dr, dc] of dirs(p)) {
    const lr = r + 2 * dr, lc = c + 2 * dc;
    if (lr < 0 || lr > 7 || lc < 0 || lc > 7) continue;
    const m = (r + dr) * 8 + c + dc, l = lr * 8 + lc;
    if (b[m] && sgn(b[m]) == -sgn(p) && !caps.includes(m) && b[l] == 0) {
      found = true;
      const np = pth.concat(l), nc = caps.concat(m);
      if (Math.abs(p) == 1 && (p > 0 ? lr == 0 : lr == 7)) out.push({ path: np, caps: nc });
      else jumpsFrom(b, l, p, np, nc, out);
    }
  }
  if (!found && pth.length > 1) out.push({ path: pth, caps });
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
function apply(b, m) {
  const nb = b.slice(), p = nb[m.path[0]];
  nb[m.path[0]] = 0;
  for (const x of m.caps) nb[x] = 0;
  const to = m.path[m.path.length - 1];
  nb[to] = p == 1 && to < 8 ? 2 : p == -1 && to >= 56 ? -2 : p;
  return nb;
}

// ---------- The game ----------
const game = {
  b: initialBoard(), turn: 1, last: null, quiet: 0, over: null, reason: null,
  seats: { r: null, b: null }, // person or null
  spectators: [],              // people waiting, in the order they joined
};
// person: { id, token, name, ws, timer }

function resetBoard() {
  Object.assign(game, { b: initialBoard(), turn: 1, last: null, quiet: 0, over: null, reason: null });
}

function connected(p) { return !!(p && p.ws && p.ws.readyState === 1); }
function everyone() { return [game.seats.r, game.seats.b, ...game.spectators].filter(Boolean); }

function roleOf(person) {
  if (game.seats.r === person) return 'r';
  if (game.seats.b === person) return 'b';
  return 'watch';
}

function broadcast() {
  const pub = p => p ? { id: p.id, name: p.name, online: connected(p) } : null;
  const state = {
    t: 'state',
    b: game.b, turn: game.turn, last: game.last, over: game.over, reason: game.reason,
    red: pub(game.seats.r), black: pub(game.seats.b),
    spectators: game.spectators.map(pub),
  };
  for (const p of everyone()) {
    if (connected(p)) p.ws.send(JSON.stringify({ ...state, you: p.id, role: roleOf(p) }));
  }
}

// Fill empty seats from the spectator queue.
function fillSeats() {
  for (const side of ['r', 'b']) {
    if (game.seats[side]) continue;
    const i = game.spectators.findIndex(connected);
    if (i < 0) continue;
    const [p] = game.spectators.splice(i, 1);
    game.seats[side] = p;
  }
  // nobody left at all: start fresh for the next people
  if (!everyone().length) resetBoard();
}

function remove(person) {
  clearTimeout(person.timer);
  for (const side of ['r', 'b']) if (game.seats[side] === person) game.seats[side] = null;
  game.spectators = game.spectators.filter(p => p !== person);
  fillSeats();
  broadcast();
}

function cleanName(n) {
  n = typeof n === 'string' ? n.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16) : '';
  return n;
}

// ---------- Server ----------
const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 2048 });

function send(ws, obj) { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }

const handlers = {
  join(ws, msg) {
    if (ws.person) return;
    // coming back after a reload or dropped connection
    if (typeof msg.token === 'string') {
      const p = everyone().find(x => x.token === msg.token);
      if (p) {
        clearTimeout(p.timer);
        if (connected(p) && p.ws !== ws) { p.ws.person = null; p.ws.close(); }
        p.ws = ws;
        ws.person = p;
        send(ws, { t: 'welcome', token: p.token, name: p.name });
        fillSeats();
        return broadcast();
      }
    }
    const name = cleanName(msg.name);
    if (!name) return send(ws, { t: 'denied', msg: 'Please enter your name.' });
    if (msg.password !== PASSWORD) return send(ws, { t: 'denied', msg: 'Wrong password.' });

    const p = { id: crypto.randomUUID().slice(0, 8), token: crypto.randomUUID(), name, ws, timer: null };
    ws.person = p;
    if (!game.seats.r) game.seats.r = p;
    else if (!game.seats.b) game.seats.b = p;
    else game.spectators.push(p);
    send(ws, { t: 'welcome', token: p.token, name: p.name });
    broadcast();
  },

  move(ws, msg) {
    const p = ws.person;
    if (!p) return;
    const role = roleOf(p);
    if (role === 'watch') return;
    const side = role === 'r' ? 1 : -1;
    if (game.over || !game.seats.r || !game.seats.b || game.turn !== side || !Array.isArray(msg.path)) return;
    const m = moves(game.b, side).find(x =>
      x.path.length === msg.path.length && x.path.every((s, i) => s === msg.path[i]));
    if (!m) return send(ws, { t: 'error', msg: 'That move is not allowed.' });

    const moved = game.b[m.path[0]];
    game.b = apply(game.b, m);
    game.quiet = (m.caps.length || Math.abs(moved) === 1) ? 0 : game.quiet + 1;
    game.last = m.path.slice();
    game.turn = -side;
    if (!moves(game.b, game.turn).length) { game.over = role; game.reason = 'moves'; }
    else if (game.quiet >= 80) { game.over = 'draw'; game.reason = 'draw'; }
    broadcast();
  },

  newgame(ws) {
    const p = ws.person;
    if (!p || roleOf(p) === 'watch') return;
    resetBoard();
    broadcast();
  },

  leave(ws) {
    const p = ws.person;
    if (!p) return;
    ws.person = null;
    remove(p);
  },
};

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', data => {
    let msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    const h = msg && typeof msg.t === 'string' && Object.hasOwn(handlers, msg.t) && handlers[msg.t];
    if (h) h(ws, msg);
  });
  ws.on('close', () => {
    const p = ws.person;
    if (!p || p.ws !== ws) return;
    if (roleOf(p) === 'watch') return remove(p);
    // a player: keep the seat for a moment in case they are reloading
    broadcast();
    p.timer = setTimeout(() => { if (!connected(p)) remove(p); }, RECONNECT_MS);
  });
});

// Ping every 30 s to drop dead connections and keep idle ones open.
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 30000);

server.listen(PORT, () => console.log(`Checkers running on http://localhost:${PORT}`));
