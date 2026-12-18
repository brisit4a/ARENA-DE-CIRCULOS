'use strict';
/*
 * ARENA DE CÍRCULOS — servidor en línea
 * Reemplaza a ArenaServer.exe: sirve el juego y hace de relay de salas.
 * Un solo link para todos; las salas viven en memoria mientras el servidor esté encendido.
 */
const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8790;
const MAX_PLAYERS = 8;
const HOST_AWAY_MS = 15 * 60 * 1000;   // sala en espera si el host se va con la partida empezada
const EMPTY_ROOM_MS = 60 * 1000;
const AUTO_START_MS = 4000;            // salas rápidas: arrancan solas cuando hay 2+
const BUF_DROP = 512 * 1024;           // si un cliente va atrasado, se descartan snapshots viejos
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAPS = ['small', 'medium', 'large'];

const app = express();
app.disable('x-powered-by');
app.get('/ping', (_, res) => res.type('text/plain').send('ok'));
app.get('/healthz', (_, res) => res.type('text/plain').send('ok'));
app.get('/stats', (_, res) => res.json({ rooms: rooms.size, players: [...rooms.values()].reduce((a, r) => a + r.players.size, 0) }));
app.use(express.static(path.join(__dirname, 'public'), {
  index: 'index.html',
  maxAge: '1d',
  setHeaders(res, p) { if (p.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); }
}));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1 << 20 });
server.on('upgrade', (req, socket, head) => {
  if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
  socket.setNoDelay(true);
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

/** @type {Map<string, Room>} */
const rooms = new Map();
let nextId = 1;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function genCode() {
  for (let n = 0; n < 200; n++) {
    let c = '';
    for (let i = 0; i < 5; i++) c += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
  return 'R' + Date.now().toString(36).toUpperCase();
}
const cleanCode = s => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12);
const cleanName = s => String(s || 'Jugador').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || 'Jugador';
const cleanMode = m => (m === 'teams' || m === 'boss') ? m : 'ffa';
const cleanMap = m => MAPS.includes(m) ? m : null;

function send(ws, obj) {
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); return true; } catch (_) { return false; }
}
function sendLossy(ws, raw) {            // snapshots: mejor perder uno que acumular lag
  if (!ws || ws.readyState !== 1) return;
  if (ws.bufferedAmount > BUF_DROP) return;
  try { ws.send(raw); } catch (_) {}
}

function pubPlayer(p) { return { id: p.id, name: p.name, ch: p.ch, host: p.isHost, team: p.team }; }
function playerList(room) { return [...room.players.values()].map(pubPlayer); }

function assignTeams(room) {
  let a = 0, b = 0;
  for (const p of room.players.values()) { if (p.team === 0) a++; else if (p.team === 1) b++; }
  for (const p of room.players.values()) {
    if (p.team !== 0 && p.team !== 1) { if (a <= b) { p.team = 0; a++; } else { p.team = 1; b++; } }
  }
}
function broadcast(room, obj, exceptId) {
  const raw = typeof obj === 'string' ? obj : JSON.stringify(obj);
  for (const p of room.players.values()) if (p.id !== exceptId) send(p.ws, raw);
}
function broadcastPlayers(room, joins) {
  const msg = { t: 'players', players: playerList(room) };
  if (joins && joins.length) msg.joins = joins;
  broadcast(room, msg);
}

function newRoom(code, { pub, mode, map, auto }) {
  const room = {
    code, pub: !!pub, mode: cleanMode(mode), map: cleanMap(map) || 'small',
    players: new Map(), hostUid: null, started: false, auto: !!auto,
    hostAwaySince: 0, closeTimer: null, autoTimer: null, createdAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}
function closeRoom(room, why) {
  clearTimeout(room.closeTimer); clearTimeout(room.autoTimer);
  broadcast(room, { t: 'hostLeft' });
  for (const p of room.players.values()) if (p.ws) { p.ws.room = null; p.ws.player = null; }
  rooms.delete(room.code);
  log(`[sala ${room.code}] cerrada (${why})`);
}
function scheduleEmptyClose(room) {
  clearTimeout(room.closeTimer);
  room.closeTimer = setTimeout(() => { if (rooms.get(room.code) === room && !room.players.size) { rooms.delete(room.code); log(`[sala ${room.code}] borrada (vacía)`); } }, EMPTY_ROOM_MS);
}
function hostPlayer(room) { for (const p of room.players.values()) if (p.isHost) return p; return null; }

function joinRoom(ws, room, { name, ch, uid }) {
  // reanudar: mismo uid ya estaba en la sala
  let existing = null;
  for (const p of room.players.values()) if (p.uid && p.uid === uid) existing = p;
  let resume = false, p;
  if (existing) {
    if (existing.ws && existing.ws !== ws && existing.ws.readyState === 1) { existing.ws.room = null; existing.ws.player = null; try { existing.ws.close(); } catch (_) {} }
    p = existing; p.ws = ws; p.name = name; if (ch) p.ch = ch; resume = true;
    p.away = false;
  } else {
    if (room.players.size >= MAX_PLAYERS) { send(ws, { t: 'error', msg: 'Sala llena (' + MAX_PLAYERS + ')' }); return null; }
    p = { id: 'p' + (nextId++), uid, name, ch: ch || 'negro', ws, isHost: false, team: undefined, away: false };
    room.players.set(p.id, p);
  }
  ws.room = room; ws.player = p;
  if (room.hostUid && uid === room.hostUid && !hostPlayer(room)) { p.isHost = true; }
  if (room.hostUid && uid === room.hostUid) p.isHost = true;
  const hadHostAway = room.hostAwaySince > 0;
  if (p.isHost && hadHostAway) { room.hostAwaySince = 0; clearTimeout(room.closeTimer); }
  if (room.mode === 'teams') assignTeams(room);
  clearTimeout(room.closeTimer);
  const hp = hostPlayer(room);
  const hostAway = room.hostAwaySince > 0 && !p.isHost;
  send(ws, {
    t: 'welcome', id: p.id, host: p.isHost, room: room.code, players: playerList(room),
    mode: room.mode, map: room.map, pub: room.pub, started: room.started, resume, hostAway
  });
  broadcastPlayers(room, resume ? [] : [p.id]);
  if (p.isHost && hadHostAway) broadcast(room, { t: 'players', players: playerList(room), joins: [] }, p.id);
  void hp;
  return p;
}

function maybeAutoStart(room) {
  clearTimeout(room.autoTimer);
  if (!room.auto || room.started || room.players.size < 2) return;
  room.autoTimer = setTimeout(() => {
    if (rooms.get(room.code) !== room || room.started || room.players.size < 2) return;
    const h = hostPlayer(room);
    if (!h) return;
    room.started = true;
    send(h.ws, { t: 'autoStart', map: room.map, mode: room.mode });
    log(`[sala ${room.code}] inicio automático (${room.players.size})`);
  }, AUTO_START_MS);
}

function leaveRoom(ws, explicit) {
  const room = ws.room, p = ws.player;
  ws.room = null; ws.player = null;
  if (!room || !p) return;
  if (p.ws !== ws) return;                 // ya lo reemplazó otra conexión (reanudación)
  if (p.isHost) {
    if (room.started) {
      // la partida sigue en espera hasta que vuelva el host
      p.ws = null; p.away = true; room.hostAwaySince = Date.now();
      broadcast(room, { t: 'hostAway' });
      clearTimeout(room.closeTimer);
      room.closeTimer = setTimeout(() => { if (rooms.get(room.code) === room && room.hostAwaySince) closeRoom(room, 'host ausente 15 min'); }, HOST_AWAY_MS);
      log(`[sala ${room.code}] host ausente: sala en espera (15 min)`);
    } else {
      room.players.delete(p.id);
      closeRoom(room, 'el host salió');
    }
    return;
  }
  room.players.delete(p.id);
  clearTimeout(room.autoTimer);
  if (!room.players.size || (room.players.size === 1 && hostPlayer(room) && !hostPlayer(room).ws)) {
    if (!room.players.size) scheduleEmptyClose(room);
  }
  broadcastPlayers(room);
  maybeAutoStart(room);
  void explicit;
}

function handle(ws, m) {
  const t = m && m.t;
  switch (t) {
    case 'ping': send(ws, '{"t":"pong","ts":' + (Number(m.ts) || 0) + '}'); return;
    case 'caps': return;
    case 'create': {
      if (ws.room) leaveRoom(ws, true);
      const uid = String(m.uid || '').slice(0, 64);
      let code = cleanCode(m.room) || genCode();
      let room = rooms.get(code);
      if (room) {
        // el mismo dueño vuelve a "crear" su sala: se reanuda
        if (room.hostUid && room.hostUid === uid) { joinRoom(ws, room, { name: cleanName(m.name), ch: m.ch, uid }); return; }
        send(ws, { t: 'error', msg: 'Ya existe una sala con el código ' + code + '. Elegí otro o dejalo vacío.' }); return;
      }
      room = newRoom(code, { pub: m.pub, mode: m.mode, map: m.map });
      room.hostUid = uid || ('anon' + nextId);
      const p = joinRoom(ws, room, { name: cleanName(m.name), ch: m.ch, uid: room.hostUid });
      if (p) { p.isHost = true; send(ws, { t: 'players', players: playerList(room) }); }
      log(`[sala ${code}] creada por ${cleanName(m.name)} (${room.pub ? 'pública' : 'privada'}, ${room.mode})`);
      return;
    }
    case 'join': {
      if (ws.room) leaveRoom(ws, true);
      const code = cleanCode(m.room);
      const room = rooms.get(code);
      if (!room) { send(ws, { t: 'error', msg: 'No existe la sala ' + code }); return; }
      joinRoom(ws, room, { name: cleanName(m.name), ch: m.ch, uid: String(m.uid || '').slice(0, 64) });
      maybeAutoStart(room);
      return;
    }
    case 'quick': {
      if (ws.room) leaveRoom(ws, true);
      const uid = String(m.uid || '').slice(0, 64);
      const mode = cleanMode(m.mode);
      let best = null;
      for (const r of rooms.values()) {
        if (!r.pub || r.mode !== mode || r.players.size >= MAX_PLAYERS) continue;
        if (r.hostAwaySince) continue;
        // preferir salas con gente que aún no empezaron; si no, las ya empezadas (se entra en curso)
        const score = (r.started ? 0 : 100) + r.players.size;
        if (!best || score > best.score) best = { r, score };
      }
      if (best) { joinRoom(ws, best.r, { name: cleanName(m.name), ch: m.ch, uid }); maybeAutoStart(best.r); return; }
      const code = genCode();
      const room = newRoom(code, { pub: true, mode, map: cleanMap(m.map) || MAPS[Math.floor(Math.random() * 2)], auto: mode !== 'boss' });
      room.hostUid = uid || ('anon' + nextId);
      const p = joinRoom(ws, room, { name: cleanName(m.name), ch: m.ch, uid: room.hostUid });
      if (p) p.isHost = true;
      log(`[sala ${code}] rápida creada por ${cleanName(m.name)}`);
      return;
    }
    case 'leave': leaveRoom(ws, true); return;
  }

  const room = ws.room, me = ws.player;
  if (!room || !me) return;

  switch (t) {
    case 'ch': {
      if (typeof m.ch === 'string') { me.ch = m.ch.slice(0, 24); broadcastPlayers(room); }
      return;
    }
    case 'start': {
      if (!me.isHost) return;
      room.started = true; clearTimeout(room.autoTimer);
      const mp = cleanMap(m.map); if (mp) room.map = mp;
      if (m.mode) room.mode = cleanMode(m.mode);
      if (room.mode === 'teams') assignTeams(room);
      broadcast(room, { t: 'start', map: room.map, mode: room.mode }, me.id);
      broadcastPlayers(room);
      log(`[sala ${room.code}] partida iniciada (${room.players.size})`);
      return;
    }
    case 'sig': {
      const to = room.players.get(m.to);
      if (to) send(to.ws, { t: 'sig', from: me.id, d: m.d });
      return;
    }
    case 'snap': case 'ev': {
      if (me.isHost) {
        const raw = JSON.stringify({ t, d: m.d });
        const only = Array.isArray(m.only) ? new Set(m.only) : null;
        for (const p of room.players.values()) {
          if (p.id === me.id || (only && !only.has(p.id))) continue;
          if (t === 'snap') sendLossy(p.ws, raw); else send(p.ws, raw);
        }
      } else if (t === 'ev') {
        const d = m.d || {};
        if (d.k === 'bossVote') broadcast(room, { t: 'ev', d }, me.id);
        else { const h = hostPlayer(room); if (h) send(h.ws, { t: 'ev', d }); }
      }
      return;
    }
    case 'in': {
      if (me.isHost) return;
      const h = hostPlayer(room);
      if (h && h.ws) sendLossy(h.ws, JSON.stringify({ t: 'in', id: me.id, d: m.d }));
      return;
    }
    case 'emote': {
      const h = hostPlayer(room);
      if (h && !me.isHost) send(h.ws, { t: 'emote', id: me.id, i: m.d && m.d.i });
      return;
    }
    case 'chat': {
      const s = String((m.d && m.d.s) || '').replace(/[\r\n]+/g, ' ').slice(0, 80);
      if (s) broadcast(room, { t: 'chat', n: me.name, s }, me.id);
      return;
    }
    case 'typing': {
      broadcast(room, { t: 'typing', id: me.id, d: { on: !!(m.d && m.d.on) } }, me.id);
      return;
    }
  }
}

wss.on('connection', ws => {
  ws.isAlive = true; ws.room = null; ws.player = null;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let m; try { m = JSON.parse(data.toString()); } catch (_) { return; }
    try { handle(ws, m); } catch (e) { console.error('handle error', e); }
  });
  ws.on('close', () => leaveRoom(ws, false));
  ws.on('error', () => {});
});

// latido: mantiene vivas las conexiones detrás de proxys y limpia las muertas
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { try { ws.terminate(); } catch (_) {} continue; }
    ws.isAlive = false; try { ws.ping(); } catch (_) {}
  }
}, 20000);

server.listen(PORT, '0.0.0.0', () => {
  console.log('==============================================');
  console.log(' ARENA DE CIRCULOS - servidor en línea');
  console.log(' Local:  http://localhost:' + PORT + '/');
  console.log('==============================================');
});
