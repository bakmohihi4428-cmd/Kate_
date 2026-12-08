'use strict';
/*
 * CareRide 24 server: zero-dependency Node.js (v18+).
 * - Serves index.html
 * - JSON document store with realtime updates (Server-Sent Events)
 * - Data kept in DATA_DIR/db.json
 *
 * Env: PORT (3000), ADMIN_TOKEN (dispatcher password), DATA_DIR (./data), CORS_ORIGIN (optional)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CORS_ORIGIN = process.env.CORS_ORIGIN || '';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || (function () {
  const t = crypto.randomBytes(9).toString('hex');
  console.log('ADMIN_TOKEN is not set. Temporary dispatcher token for this run: ' + t);
  return t;
})();
const INDEX = path.join(__dirname, '..', 'index.html');
const FILE = path.join(DATA_DIR, 'db.json');
const MAX_BODY = 512 * 1024, MAX_DOCS = 20000, MAX_USERS = 5000;

fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { docs: {}, users: {} };
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { /* first run */ }
db.docs = db.docs || {}; db.users = db.users || {};

let timer = null;
function persist() {
  clearTimeout(timer);
  timer = setTimeout(function () {
    const tmp = FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), function (err) { if (!err) fs.rename(tmp, FILE, function () {}); });
  }, 300);
}
const sha = function (s) { return crypto.createHash('sha256').update(s).digest('hex'); };
function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* ---------- identity ---------- */
function who(req, q) {
  const h = req.headers;
  const adm = h['x-admin'] || q.get('admin') || '';
  const uid = h['x-uid'] || q.get('uid') || '';
  const key = h['x-key'] || q.get('k') || '';
  const w = { admin: !!adm && same(adm, ADMIN_TOKEN), uid: null };
  if (/^[A-Za-z0-9_-]{8,64}$/.test(uid) && key.length >= 16 && key.length <= 128) {
    const hk = sha(key);
    if (!db.users[uid]) {
      if (Object.keys(db.users).length < MAX_USERS) { db.users[uid] = hk; persist(); w.uid = uid; }
    } else if (same(db.users[uid], hk)) w.uid = uid;
  }
  return w;
}

/* ---------- paths and permissions ---------- */
const SEG = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
function cleanPath(p) {
  if (typeof p !== 'string' || !p) return null;
  const s = p.split('/');
  if (s.length > 8) return null;
  for (const x of s) if (!SEG.test(x) || x === '.' || x === '..') return null;
  return s;
}
function allowed(w, s) {
  if (s[0] === 'data' && s[1] === 'users' && s.length >= 3) return !!w.uid && w.uid === s[2];
  if (s[0] === 'requests') {
    if (s.length === 1) return w.admin;
    return w.admin || (!!w.uid && w.uid === s[1]);
  }
  return false;
}
const parent = function (p) { return p.split('/').slice(0, -1).join('/'); };

/* ---------- realtime ---------- */
const clients = new Set();
function broadcast(p) {
  const s = p.split('/');
  clients.forEach(function (c) {
    if (allowed(c.w, s)) c.res.write('data: ' + JSON.stringify({ p: p }) + '\n\n');
  });
}

/* ---------- helpers ---------- */
function send(res, code, obj, extra) {
  const b = JSON.stringify(obj);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, extra || {}));
  res.end(b);
}
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let n = 0; const chunks = [];
    req.on('data', function (c) { n += c.length; if (n > MAX_BODY) { reject({ status: 413, code: 'invalid_argument' }); req.destroy(); } else chunks.push(c); });
    req.on('end', function () {
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!v || typeof v !== 'object' || Array.isArray(v)) return reject({ status: 400, code: 'invalid_argument' });
        resolve(v);
      } catch (e) { reject({ status: 400, code: 'invalid_argument' }); }
    });
    req.on('error', function () { reject({ status: 400, code: 'invalid_argument' }); });
  });
}
function setDoc(p, data) {
  if (!db.docs[p] && Object.keys(db.docs).length >= MAX_DOCS) throw { status: 507, code: 'quota_exceeded' };
  db.docs[p] = data; persist(); broadcast(p);
}

/* ---------- server ---------- */
const server = http.createServer(async function (req, res) {
  const url = new URL(req.url, 'http://x');
  const cors = CORS_ORIGIN ? {
    'Access-Control-Allow-Origin': CORS_ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type, X-Uid, X-Key, X-Admin',
    'Access-Control-Allow-Methods': 'GET, PUT, PATCH, POST, DELETE, OPTIONS',
    'Vary': 'Origin'
  } : {};
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return fs.readFile(INDEX, function (err, buf) {
        if (err) return send(res, 500, { error: 'index.html not found' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(buf);
      });
    }
    if (!url.pathname.startsWith('/api/')) return send(res, 404, { error: 'not found' });

    const w = who(req, url.searchParams);

    if (url.pathname === '/api/health') return send(res, 200, { ok: true, admin: w.admin, user: !!w.uid }, cors);

    if (url.pathname === '/api/stream') {
      if (!w.uid && !w.admin) return send(res, 401, { code: 'revoked' }, cors);
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' }, cors));
      res.write('retry: 3000\n\n');
      const c = { res: res, w: w };
      clients.add(c);
      const ka = setInterval(function () { res.write(': ping\n\n'); }, 25000);
      req.on('close', function () { clearInterval(ka); clients.delete(c); });
      return;
    }

    const p = url.searchParams.get('path');
    const s = cleanPath(p);
    if (!s) return send(res, 400, { code: 'invalid_argument', error: 'bad path' }, cors);
    if (!allowed(w, s)) return send(res, 403, { code: 'revoked', error: 'forbidden' }, cors);

    if (url.pathname === '/api/doc') {
      if (s.length % 2 !== 0) return send(res, 400, { code: 'invalid_argument', error: 'doc path must have an even number of segments' }, cors);
      if (req.method === 'GET') {
        const d = db.docs[p];
        return send(res, 200, d === undefined ? { exists: false } : { exists: true, data: d }, cors);
      }
      if (req.method === 'PUT') { setDoc(p, await readBody(req)); return send(res, 200, { ok: true }, cors); }
      if (req.method === 'PATCH') {
        if (db.docs[p] === undefined) return send(res, 404, { code: 'invalid_argument', error: 'not found' }, cors);
        setDoc(p, Object.assign({}, db.docs[p], await readBody(req)));
        return send(res, 200, { ok: true }, cors);
      }
      if (req.method === 'DELETE') { delete db.docs[p]; persist(); broadcast(p); return send(res, 200, { ok: true }, cors); }
    }

    if (url.pathname === '/api/col') {
      if (s.length % 2 !== 1) return send(res, 400, { code: 'invalid_argument', error: 'collection path must have an odd number of segments' }, cors);
      if (req.method === 'POST') {
        const id = crypto.randomBytes(8).toString('hex');
        setDoc(p + '/' + id, await readBody(req));
        return send(res, 200, { id: id }, cors);
      }
      if (req.method === 'GET') {
        const f = url.searchParams.get('orderBy'), dir = url.searchParams.get('dir') === 'desc' ? -1 : 1;
        let n = Number(url.searchParams.get('limit')) || 1000; n = Math.max(1, Math.min(1000, n));
        let docs = Object.keys(db.docs).filter(function (k) { return parent(k) === p; }).map(function (k) { return { id: k.split('/').pop(), data: db.docs[k] }; });
        if (f) docs.sort(function (a, b) { const x = a.data[f], y = b.data[f]; return (x > y ? 1 : x < y ? -1 : 0) * dir; });
        else docs.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
        return send(res, 200, { docs: docs.slice(0, n) }, cors);
      }
    }
    return send(res, 405, { error: 'method not allowed' }, cors);
  } catch (e) {
    if (e && e.status) return send(res, e.status, { code: e.code || 'invalid_argument' }, cors);
    console.error(e);
    return send(res, 500, { code: 'unavailable' }, cors);
  }
});

server.listen(PORT, function () { console.log('CareRide 24 server listening on http://localhost:' + PORT); });
