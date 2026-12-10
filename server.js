'use strict';
// GRIDLINK 后台：只监听 127.0.0.1，浏览器页面通过 WebSocket 打开真实的 SSH 终端。
// 一个页面可以同时开多个会话；页面关闭时它的会话全部断开。
const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const WebSocket = require('ws');
const { StringDecoder } = require('string_decoder');
const P = require('./lib/paths');
const config = require('./lib/config');
const known = require('./lib/known-hosts');
const { connectChain, friendly, isNetworkError } = require('./lib/connect');
const metrics = require('./lib/metrics');
const audit = require('./lib/audit');
const secrets = require('./lib/secrets');
const geo = require('./lib/geo');
const tiles = require('./lib/tiles');
const labels = require('./lib/labels');
const upload = require('./lib/upload');
const search = require('./lib/search');
const crypto = require('crypto');

const VERSION = require('./package.json').version;
const PORT = parseInt(process.env.PORT, 10) || 3200;
const BIND = '127.0.0.1';
const LAUNCHED = process.env.GRIDLINK_LAUNCHED === '1';
const EXIT_TOKEN = process.env.GRIDLINK_EXIT_TOKEN || '';

// 由启动器在后台启动时没有控制台窗口：日志写到 logs/server.log
if (LAUNCHED) {
  const out = fs.createWriteStream(path.join(P.LOGS, 'server.log'), { flags: 'a' });
  const w = lvl => (...a) => out.write(`[${new Date().toISOString()}] ${lvl} ${a.map(x => (x && x.stack) || String(x)).join(' ')}\n`);
  console.log = w('INFO'); console.warn = w('WARN'); console.error = w('ERROR');
}
process.on('uncaughtException', e => console.error('uncaughtException', e));
process.on('unhandledRejection', e => console.error('unhandledRejection', e));

const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.xml': 'application/xml', '.ktx2': 'image/ktx2', '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8',
};
const VENDOR = {
  '/vendor/xterm.js': 'node_modules/xterm/lib/xterm.js',
  '/vendor/xterm.css': 'node_modules/xterm/css/xterm.css',
  '/vendor/xterm-addon-fit.js': 'node_modules/xterm-addon-fit/lib/xterm-addon-fit.js',
};
function serveFile(res, file, cache) {
  fs.readFile(file, (e, buf) => {
    if (e) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': cache || 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
    res.end(buf);
  });
}
const server = http.createServer((req, res) => {
  // 只接受 127.0.0.1 / localhost 访问（防 DNS 重绑定）
  if (!ALLOWED_HOSTS.has(String(req.headers.host || ''))) { res.writeHead(403); res.end(); return; }
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
  if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('GridLink ' + VERSION); return; }
  if (p === '/internal/shutdown' && req.method === 'POST') {
    if (!EXIT_TOKEN || req.headers['x-gridlink-exit-token'] !== EXIT_TOKEN) { res.writeHead(403); res.end(); return; }
    res.writeHead(200); res.end('bye');
    shutdown('从开始菜单退出');
    return;
  }
  if (p === '/upload' && req.method === 'POST') { handleUpload(req, res); return; }
  if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
  if (VENDOR[p]) { serveFile(res, path.join(P.APP, VENDOR[p])); return; }
  // 地点搜索：/api/geocode?q=…（设置里关掉“地图联网”时不发出去）
  if (p === '/api/geocode') {
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
    if (!mapsOnline) { send(200, { results: [], offline: true }); return; }
    search.search(q).then(d => send(200, d), e => send(502, { results: [], error: '地点搜索服务暂时连不上（' + e.message + '）' }));
    return;
  }
  // 地图瓦片：离线底图 → 缓存 → 联网下载
  const tm = /^\/tiles\/(sat|hi|dem|gsi|night)\/(\d+)\/(\d+)\/(\d+)\.(jpg|png)$/.exec(p);
  if (tm) {
    tiles.getTile(tm[1], +tm[2], +tm[3], +tm[4], mapsOnline).then(t => {
      if (!t) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
      res.writeHead(200, { 'Content-Type': t.type, 'Cache-Control': 'public, max-age=604800' });
      res.end(t.buf);
    }, () => { res.writeHead(500); res.end(); });
    return;
  }
  // 拉近后的详细地名（区、镇、村、街道、车站…）
  const lm = /^\/tiles\/labels\/(\d+)\/(\d+)\/(\d+)\.json$/.exec(p);
  if (lm) {
    labels.getLabels(+lm[1], +lm[2], +lm[3], mapsOnline).then(t => {
      if (t == null) { res.writeHead(404, { 'Cache-Control': 'no-store' }); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=604800' });
      res.end(t);
    }, () => { res.writeHead(500); res.end(); });
    return;
  }
  // 本地第三方库：地球引擎 Cesium、3D 太空人 three.js
  const vm = /^\/vendor\/(cesium|three)\//.exec(p);
  if (vm) {
    const base = path.join(P.VENDOR, vm[1]);
    const f = path.resolve(base, '.' + p.slice(vm[0].length - 1));
    if (!f.startsWith(base + path.sep)) { res.writeHead(403); res.end(); return; }
    serveFile(res, f, 'public, max-age=86400');
    return;
  }
  const file = path.resolve(P.PUBLIC, '.' + (p === '/' ? '/index.html' : p));
  if (!file.startsWith(P.PUBLIC + path.sep)) { res.writeHead(403); res.end(); return; }
  serveFile(res, file);
});

/* ---------------- 上传文件到服务器 ---------------- */
// 浏览器 POST /upload?sid=&dir=&rel=&batch=&overwrite=，请求体就是文件内容。
// 必须带上本页面 WebSocket 连接时拿到的令牌（X-GridLink-Token），而且只能传到这个页面自己打开的会话。
const upTokens = new Map(); // 令牌 → WebSocket 连接
function handleUpload(req, res) {
  const reply = (code, obj) => {
    if (res.headersSent) return;
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(obj));
  };
  const refuse = (code, msg) => { req.resume(); reply(code, { ok: false, msg }); };
  // 带了 Origin 就必须是本机页面（有的浏览器同源 POST 不带 Origin）；真正的凭证是令牌：只能从本机页面的 WebSocket 拿到
  if (req.headers.origin && !ALLOWED_ORIGINS.has(String(req.headers.origin))) return refuse(403, '请求来源不对');
  const ws = upTokens.get(String(req.headers['x-gridlink-token'] || ''));
  if (!ws) return refuse(403, '页面已过期，请刷新后再上传');
  let q;
  try { q = new URL(req.url, 'http://x').searchParams; } catch { return refuse(400, '参数不对'); }
  const s = ws.sessions.get(String(q.get('sid') || ''));
  if (!s || s.closed || !s.stream) return refuse(409, '会话已断开，请重新连接后再上传');
  const size = parseInt(req.headers['content-length'], 10);
  const key = String(q.get('batch') || '').slice(0, 40);
  const b = ws.upBatches.get(key) || { name: s.name, dir: '', n: 0, bytes: 0, fail: 0, replaced: 0 };
  if (key) ws.upBatches.set(key, b);
  upload.receive(s, req, { dir: q.get('dir'), rel: q.get('rel'), size, overwrite: q.get('overwrite') === '1' }).then(r => {
    b.n++; b.bytes += r.bytes; if (r.replaced) b.replaced++; b.dir = b.dir || path.posix.dirname(r.path);
    s.tx += r.bytes;
    reply(200, { ok: true, ...r });
  }, e => {
    b.fail++;
    req.resume();
    reply(e.code === 409 ? 409 : 500, { ok: false, msg: e.message, exists: !!e.exists });
  });
}
const fmtSize = n => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB');

/* ---------------- 状态 ---------------- */
const clients = new Set();
const status = new Map();     // 主机名 → { st: ok|down|via, rtt, msg, at }
const collectors = new Map(); // 主机名 → 正在采集指标的会话
let askSeq = 0;

const send = (ws, m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const broadcastAll = m => { for (const ws of clients) send(ws, m); };
audit.onEvent(ev => broadcastAll({ t: 'audit', ev }));
const two = n => String(n).padStart(2, '0');
const dur = ms => { const s = Math.floor(ms / 1000); return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
const clampInt = (v, a, b, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(a, Math.min(b, n)) : d; };

/* ---------------- 位置（手动城市 > IP 定位 > 跟随跳板机 > 放在我附近） ---------------- */
const geoHosts = new Map(); // 服务器地址 → { ip, private, geo, error, at }
let meGeo = null, meGeoErr = null;
let mapsOnline = true;
function placeOf(h, byName, depth = 0) {
  if (typeof h.lat === 'number') return { lat: h.lat, lon: h.lon, src: 'manual', place: h.city };
  const g = geoHosts.get(h.host);
  if (g && g.geo) return { lat: g.geo.lat, lon: g.geo.lon, src: 'ip', place: [g.geo.city, g.geo.country].filter(Boolean).join(' · '), ip: g.ip, org: g.geo.org || '' };
  if (h.jump && depth < 5 && byName[h.jump]) {
    const p = placeOf(byName[h.jump], byName, depth + 1);
    if (p.lat != null) return { ...p, src: 'jump', place: `跟随跳板机 ${h.jump}（${p.place || '位置未知'}）`, ip: g && g.ip, org: '' };
  }
  return { lat: null, lon: null, src: g ? (g.private ? 'private' : 'error') : 'pending', place: '', ip: g && g.ip, error: g && g.error };
}
function hostsMessage() {
  let c;
  try { c = config.load(); } catch (e) { return { t: 'hosts', error: e.message, hosts: [], settings: null, status: {}, launched: LAUNCHED, version: VERSION }; }
  mapsOnline = c.maps.online !== false;
  const inv = config.inventory(c);
  const byName = Object.fromEntries(inv.map(h => [h.name, h]));
  const hosts = config.hostsForBrowser(inv).map((b, i) => {
    const p = placeOf(inv[i], byName);
    return { ...b, lat: p.lat, lon: p.lon, geo: { src: c.geo.enabled === false && p.src !== 'manual' ? 'off' : p.src, place: p.place, ip: p.ip || null, org: p.org || '', error: p.error || null } };
  });
  const settings = config.settingsForBrowser(c);
  if (c.me.auto !== false && meGeo) Object.assign(settings.me, { lat: meGeo.lat, lon: meGeo.lon, src: 'ip', place: [meGeo.city, meGeo.country].filter(Boolean).join(' · ') });
  else if (c.me.auto !== false && meGeoErr) settings.me.geoError = meGeoErr;
  return {
    t: 'hosts',
    hosts,
    settings,
    status: Object.fromEntries(status),
    launched: LAUNCHED,
    version: VERSION,
    dataDir: P.DATA,
  };
}

// 按 IP 推断位置：有手动城市的不查；查过的 1 小时内不重查（缓存文件另有 30 天有效期）
let geoBusy = false, geoAgain = false;
async function refreshGeo() {
  if (geoBusy) { geoAgain = true; return; }
  geoBusy = true;
  try {
    do {
      geoAgain = false;
      const c = config.load();
      if (c.me.auto !== false) {
        try { meGeo = await geo.locateMe(); meGeoErr = null; } catch (e) { meGeoErr = e.message; }
        broadcastAll(hostsMessage());
      }
      if (c.geo.enabled !== false) {
        let n = 0;
        for (const h of config.inventory(c)) {
          if (typeof h.lat === 'number') continue;
          const prev = geoHosts.get(h.host);
          if (prev && (prev.geo || prev.private) && Date.now() - prev.at < 3600e3) continue;
          geoHosts.set(h.host, { ...(await geo.locateHost(h.host)), at: Date.now() });
          if (++n % 3 === 0) broadcastAll(hostsMessage()); // 边查边更新地图
        }
        if (n) broadcastAll(hostsMessage());
      }
    } while (geoAgain);
  } catch (e) {
    console.error('geo', e);
  } finally {
    geoBusy = false;
  }
}

/* ---------------- 连通性检测（TCP 连 SSH 端口，不登录） ---------------- */
function tcpProbe(host, port, timeout = 4000) {
  return new Promise(resolve => {
    const t0 = process.hrtime.bigint();
    const s = net.connect({ host, port });
    let done = false;
    const end = ok => { if (done) return; done = true; s.destroy(); resolve(ok ? Number(process.hrtime.bigint() - t0) / 1e6 : null); };
    s.setTimeout(timeout, () => end(false));
    s.once('connect', () => end(true));
    s.once('error', () => end(false));
  });
}
function setStatus(name, s) {
  const prev = status.get(name);
  const v = { ...s, at: Date.now() };
  status.set(name, v);
  broadcastAll({ t: 'status', name, s: v });
  if (prev && prev.st !== v.st && (prev.st === 'down' || v.st === 'down')) {
    audit(v.st === 'down' ? 'fail' : 'net', v.st === 'down' ? `${name} 变为不可达：${v.msg || '端口不通'}` : `${name} 恢复可达`);
  }
}
let probing = false;
async function probeAll(only) {
  if (probing) return;
  probing = true;
  broadcastAll({ t: 'probing', on: true });
  try {
    const c = config.load();
    const inv = config.inventory(c).filter(h => !only || h.name === only);
    const queue = inv.filter(h => !h.jump);
    const worker = async () => {
      while (queue.length) {
        const h = queue.shift();
        const rtt = await tcpProbe(h.host, h.port);
        setStatus(h.name, rtt == null ? { st: 'down', msg: `${h.host}:${h.port} 不通` } : { st: 'ok', rtt: Math.max(1, Math.round(rtt)) });
      }
    };
    await Promise.all(Array.from({ length: Math.min(12, queue.length) }, worker));
    for (const h of inv.filter(x => x.jump)) {
      const j = status.get(h.jump);
      if (!status.has(h.name) || status.get(h.name).st !== 'ok') setStatus(h.name, { st: 'via', msg: `经跳板 ${h.jump}${j && j.st === 'down' ? '（跳板不通）' : ''}` });
    }
    if (!only) {
      const ok = inv.filter(h => (status.get(h.name) || {}).st === 'ok').length;
      audit('net', `连通性检测完成：可达 ${ok} / 共 ${inv.length}`);
    }
  } catch (e) {
    console.error('probe', e);
  } finally {
    probing = false;
    broadcastAll({ t: 'probing', on: false });
  }
}
let probeTimer = null;
function scheduleProbe() {
  clearInterval(probeTimer);
  try {
    const c = config.load();
    if (c.probe.intervalSec > 0) probeTimer = setInterval(() => probeAll(), Math.max(30, c.probe.intervalSec) * 1000);
  } catch { /* 配置有误时不定时检测 */ }
}

/* ---------------- 实时指标 ---------------- */
function startCollector(s) {
  let mc;
  try { mc = config.load().metrics; } catch { return; }
  if (!mc.enabled || collectors.has(s.name) || !s.client) return;
  collectors.set(s.name, s);
  let prev = null, fails = 0;
  const schedule = () => { s.mTimer = setTimeout(tick, Math.max(2, mc.intervalSec) * 1000); };
  const fail = () => {
    if (++fails >= 2) { collectors.delete(s.name); broadcastAll({ t: 'metrics', name: s.name, unsupported: true }); return; }
    schedule();
  };
  function tick() {
    if (s.closed || collectors.get(s.name) !== s) return;
    try {
      s.client.exec(metrics.SCRIPT, (err, stream) => {
        if (err) return fail();
        let out = '';
        stream.on('data', d => { out += d; if (out.length > 262144) stream.close(); });
        stream.stderr.on('data', () => {});
        stream.on('close', () => {
          const p = metrics.parse(out, prev);
          if (!p) return fail();
          fails = 0; prev = p.cur;
          broadcastAll({ t: 'metrics', name: s.name, m: p.out });
          schedule();
        });
      });
    } catch { fail(); }
  }
  s.mTimer = setTimeout(tick, 1500); // 先让终端提示符出来，再开始采集（慢的服务器上不和打开终端抢时间）
}
function stopCollector(s) {
  clearTimeout(s.mTimer);
  if (collectors.get(s.name) !== s) return;
  collectors.delete(s.name);
  for (const ws of clients) for (const o of ws.sessions.values()) {
    if (o !== s && o.name === s.name && o.stream && !o.closed) { startCollector(o); return; }
  }
  broadcastAll({ t: 'metrics', name: s.name, stopped: true });
}

/* ---------------- 会话 ---------------- */
// 页面断开后会话不马上关：切换到别的网页时浏览器会冻结 / 休眠后台标签页，页面和后台的连接就断了，
// 以前这时会立刻关掉这个页面上所有的 SSH。现在已连上的会话转到后台保留（设置里可调，默认 30 分钟），
// 其间的终端输出存起来；页面重新连上后接回原来的标签并补上漏掉的输出，超时还没回来才真正断开。
// 补输出按“页面实际收到了多少字”来算：连接断开前的一瞬间发出去的输出也可能没送到（发进了已经断掉的连接），
// 页面接回时报上自己收到的字数，这里从最近的输出里补上差的那一段（页面刷新过就是 0，补最近一整段）。
const byKey = new Map();     // 会话钥匙 → 会话（所有还活着的会话）
const ended = new Map();     // 会话钥匙 → 结束原因（页面回来时告诉它为什么没了）
const TAIL_MAX = 2 * 1024 * 1024; // 每个会话保留最近 2M 字的输出
const keepMs = () => { try { return Math.max(0, config.load().session.keepMinutes) * 60000; } catch { return 30 * 60000; } };
const fmtKeep = ms => (ms >= 3600000 ? `${+(ms / 3600000).toFixed(1)} 小时` : `${Math.round(ms / 60000)} 分钟`);
// 终端输出：同一轮事件循环里收到的几段合成一条消息再发（不增加延迟；大量输出时消息数少很多）。
// 其他消息发出前先把攒着的输出发掉，保证先后顺序不乱
function emit(s, msg) {
  if (msg.t === 'out') {
    s.outTotal += msg.d.length;
    s.tail += msg.d;
    if (s.tail.length > TAIL_MAX * 1.25) s.tail = s.tail.slice(-TAIL_MAX);
    if (!s.ws) return;
    s.obuf += msg.d;
    if (!s.oflush) s.oflush = setImmediate(flushOut, s);
    return;
  }
  flushOut(s);
  if (s.ws) send(s.ws, msg);
}
function flushOut(s) {
  if (s.oflush) { clearImmediate(s.oflush); s.oflush = null; }
  const d = s.obuf; s.obuf = '';
  if (d && s.ws) send(s.ws, { t: 'out', sid: s.sid, d });
}
// 流量控制：页面来不及显示（比如 cat 一个大文件）时页面说“停一下”，这里暂停读 SSH 输出，
// 服务器那边的程序就像在真终端里一样等着；页面跟上了再继续。这样浏览器不会被灌爆卡死，Ctrl+C 也能马上生效。
// 保险：暂停超过 30 秒没收到“继续”就自动继续（消息丢了也不会一直卡住）
function setFlow(s, on) {
  clearTimeout(s.flowT); s.flowT = null;
  if (!on && s.stream && !s.closed) s.flowT = setTimeout(() => setFlow(s, true), 30000);
  if (!s.stream || s.flowOn === on) return;
  s.flowOn = on;
  try {
    if (on) { s.stream.resume(); s.stream.stderr.resume(); } else { s.stream.pause(); s.stream.stderr.pause(); }
  } catch { /* */ }
}
function detach(s, keep) {
  flushOut(s);
  setFlow(s, true); // 没有页面时照常读输出（存进 tail），不能让服务器上的程序一直等着
  if (s.ws) s.ws.sessions.delete(s.sid);
  s.ws = null; s.detachedAt = Date.now();
  clearTimeout(s.detachTimer);
  s.detachTimer = setTimeout(() => closeSession(s, `页面断开超过 ${fmtKeep(keep)}，已自动断开`), keep);
}
// recv：页面这个标签已经收到的输出字数
function attach(ws, s, sid, recv, cols, rows) {
  if (s.ws && s.ws !== ws) s.ws.sessions.delete(s.sid); // 同一个页面换了新连接（旧连接还没被发现断开）
  clearTimeout(s.detachTimer);
  // 还没发出去的输出已经算在 outTotal / tail 里，下面按页面收到的字数一起补，这里丢掉免得重复
  if (s.oflush) { clearImmediate(s.oflush); s.oflush = null; }
  s.obuf = '';
  s.rx = 0; s.tx = 0; // 断开期间攒下的字节数不算进“每秒流量”，否则接回时地球上会闪一下很大的流量
  setFlow(s, true);
  s.ws = ws; s.sid = sid; s.detachedAt = 0;
  ws.sessions.set(sid, s);
  send(ws, { t: 'state', sid, state: 'connected', infos: s.infos, chain: s.chain, key: s.key, t0: s.t0, resumed: true });
  const need = Math.max(0, s.outTotal - Math.max(0, Number(recv) || 0));
  const back = need ? s.tail.slice(-Math.min(need, s.tail.length)) : '';
  if (back) send(ws, { t: 'out', sid, d: back });
  if (cols && rows) {
    s.cols = clampInt(cols, 20, 500, s.cols); s.rows = clampInt(rows, 5, 200, s.rows);
    try { s.stream.setWindow(s.rows, s.cols, 0, 0); } catch { /* */ }
  }
}
function ask(ws, sid, kind, data) {
  return new Promise(resolve => {
    const qid = ++askSeq;
    const timer = setTimeout(() => { ws.asks.delete(qid); send(ws, { t: 'askCancel', qid }); resolve(null); }, 180000);
    ws.asks.set(qid, v => { clearTimeout(timer); ws.asks.delete(qid); resolve(v); });
    send(ws, { t: 'ask', qid, sid, kind, ...data });
  });
}

async function openSession(ws, m) {
  const sid = String(m.sid);
  let c, inv;
  try { c = config.load(); inv = config.inventory(c); } catch (e) { send(ws, { t: 'state', sid, state: 'error', msg: e.message }); return; }
  const target = inv.find(h => h.name === m.name);
  if (!target) { send(ws, { t: 'state', sid, state: 'error', msg: `找不到服务器 ${m.name}，配置可能刚被修改` }); return; }
  const s = { sid, ws, key: crypto.randomBytes(12).toString('hex'), name: target.name, cols: clampInt(m.cols, 20, 500, 80), rows: clampInt(m.rows, 5, 200, 24), rx: 0, tx: 0, closed: false, client: null, jumps: [], stream: null, t0: Date.now(), tail: '', outTotal: 0, obuf: '', oflush: null, flowOn: true, flowT: null };
  ws.sessions.set(sid, s);
  send(ws, { t: 'state', sid, state: 'connecting' });
  let trusted = false; // 这次连接新信任 / 更新了主机指纹（审计类型 key）：连上后要让页面刷新主机信息
  const ui = {
    ask: (kind, data) => ask(ws, sid, kind, data),
    note: (text, ok) => { if (!s.closed) emit(s, { t: 'out', sid: s.sid, d: `\x1b[${ok ? '32' : '90'}m${text}\x1b[0m\r\n` }); },
    audit: (type, msg) => { if (type === 'key') trusted = true; audit(type, msg); },
    savePassword: async (h, pw) => {
      try {
        config.setPassword(h.name, await secrets.protect(pw));
        audit('cfg', `已加密保存 ${h.name} 的密码，下次自动登录`);
        ui.note(`✓ 已保存 ${h.name} 的密码（Windows 账户加密），下次自动登录`, true);
        broadcastAll(hostsMessage());
      } catch (e) { ui.note(`密码保存失败：${e.message}`); }
    },
  };
  let r;
  try {
    r = await connectChain(target, spec => config.resolveJump(inv, spec, c), ui);
  } catch (e) {
    const msg = friendly(e);
    if (!s.closed) { // 走 emit：先把攒着的连接过程提示发掉，顺序不乱
      emit(s, { t: 'out', sid, d: `\x1b[31m✕ ${msg}\x1b[0m\r\n` });
      emit(s, { t: 'state', sid, state: 'error', msg });
    }
    audit('fail', `连接 ${target.name} 失败：${msg}`);
    if (isNetworkError(e) && e.hop && inv.some(h => h.name === e.hop.name)) setStatus(e.hop.name, { st: 'down', msg });
    ws.sessions.delete(sid);
    return;
  }
  if (s.closed) { for (const x of [r.client, ...r.jumps]) { try { x.end(); } catch { /* */ } } return; }
  s.client = r.client;
  s.jumps = r.jumps;
  r.client.on('close', () => closeSession(s, '连接已断开'));
  r.client.on('error', e => emit(s, { t: 'out', sid: s.sid, d: `\r\n\x1b[31m${friendly(e)}\x1b[0m\r\n` }));
  for (const j of r.jumps) j.on('close', () => closeSession(s, '跳板机连接已断开'));
  r.client.shell({ term: 'xterm-256color', cols: s.cols, rows: s.rows }, (err, stream) => {
    if (err) {
      const msg = '服务器不允许打开终端：' + err.message;
      emit(s, { t: 'out', sid: s.sid, d: `\x1b[31m✕ ${msg}\x1b[0m\r\n` });
      audit('fail', `${target.name}：${msg}`);
      closeSession(s, msg);
      return;
    }
    if (s.closed) { stream.close(); return; }
    s.stream = stream;
    const dec = new StringDecoder('utf8'), dec2 = new StringDecoder('utf8');
    stream.on('data', d => { s.rx += d.length; emit(s, { t: 'out', sid: s.sid, d: dec.write(d) }); });
    stream.stderr.on('data', d => { s.rx += d.length; emit(s, { t: 'out', sid: s.sid, d: dec2.write(d) }); });
    stream.on('close', () => closeSession(s, '会话已结束'));
    const chain = r.hops.map(h => h.name);
    const last = r.infos[r.infos.length - 1];
    s.infos = r.infos; s.chain = chain;
    byKey.set(s.key, s);
    emit(s, { t: 'state', sid: s.sid, state: 'connected', infos: r.infos, chain, key: s.key, t0: s.t0 });
    audit('conn', `连接 ${target.name}（${target.user}@${target.host}:${target.port}${chain.length > 1 ? '，经 ' + chain.slice(0, -1).join(' → ') : ''}）· ${last.auth || '无需认证'}`);
    const st = status.get(target.name);
    if (!st || st.st !== 'ok') setStatus(target.name, { st: 'ok', rtt: st && st.rtt });
    if (trusted) broadcastAll(hostsMessage()); // 新信任的指纹要显示出来（以前每次连接都让所有页面整个重绘一遍）
    startCollector(s);
  });
}

function closeSession(s, reason, silent) {
  if (s.closed) return;
  s.closed = true;
  flushOut(s);
  if (s.ws) s.ws.sessions.delete(s.sid);
  clearTimeout(s.detachTimer); clearTimeout(s.flowT);
  if (byKey.delete(s.key)) { ended.set(s.key, reason); if (ended.size > 300) ended.delete(ended.keys().next().value); }
  stopCollector(s);
  upload.closeSftp(s);
  try { if (s.stream) s.stream.close(); } catch { /* */ }
  for (const x of [s.client, ...s.jumps]) { try { if (x) x.end(); } catch { /* */ } }
  if (!silent && s.ws) send(s.ws, { t: 'state', sid: s.sid, state: 'closed', msg: reason });
  if (s.client) audit('conn', `断开 ${s.name} · ${reason} · 时长 ${dur(Date.now() - s.t0)}`);
}

async function handle(ws, m) {
  const s = m.sid != null ? ws.sessions.get(String(m.sid)) : null;
  switch (m.t) {
    case 'open': return openSession(ws, m);
    case 'in':
      if (s && s.stream && typeof m.d === 'string') { s.stream.write(m.d); s.tx += Buffer.byteLength(m.d); }
      return;
    case 'resize':
      if (!s) return;
      s.cols = clampInt(m.cols, 20, 500, s.cols); s.rows = clampInt(m.rows, 5, 200, s.rows);
      if (s.stream) { try { s.stream.setWindow(s.rows, s.cols, 0, 0); } catch { /* */ } }
      return;
    case 'flow': if (s) setFlow(s, !!m.on); return; // 页面显示跟不上 / 跟上了
    case 'close': if (s) closeSession(s, '已关闭', true); return;
    case 'attach': // 页面重新连上：接回还在后台保留的会话。recv：这个标签已经收到的输出字数（新开的标签是 0）
      for (const it of Array.isArray(m.list) ? m.list.slice(0, 50) : []) {
        const sid = String(it.sid || ''), o = byKey.get(String(it.key || ''));
        if (!sid) continue;
        if (!o || o.closed) { send(ws, { t: 'state', sid, state: 'closed', msg: ended.get(String(it.key)) || '后台会话已经结束（可能后台服务重启过）' }); continue; }
        attach(ws, o, sid, it.recv, it.cols, it.rows);
      }
      return;
    case 'answer': { const r = ws.asks.get(m.qid); if (r) r(m.value); return; }
    case 'probe': probeAll(m.name || null); return;
    case 'reload': send(ws, hostsMessage()); refreshGeo(); return;
    case 'saveHost':
      try {
        const input = { ...(m.host || {}) };
        if (input.password) input.passwordEnc = await secrets.protect(String(input.password));
        delete input.password; // 不落明文
        const h = config.saveHost(input, m.old || null);
        audit('cfg', m.old ? `修改服务器 ${m.old === h.name ? h.name : m.old + ' → ' + h.name}` : `添加服务器 ${h.name}（${h.host}:${h.port}）`);
        if (m.old && m.old !== h.name) status.delete(m.old);
        send(ws, { t: 'saved', ok: true, name: h.name });
        broadcastAll(hostsMessage());
        probeAll(h.name);
        refreshGeo();
      } catch (e) { send(ws, { t: 'saved', ok: false, msg: e.message }); }
      return;
    case 'deleteHost':
      try {
        config.deleteHost(m.name);
        status.delete(m.name);
        audit('cfg', `删除服务器 ${m.name}`);
        send(ws, { t: 'saved', ok: true, deleted: m.name });
        broadcastAll(hostsMessage());
        refreshGeo();
      } catch (e) { send(ws, { t: 'saved', ok: false, msg: e.message }); }
      return;
    case 'forgetKey':
      try {
        const h = config.inventory(config.load()).find(x => x.name === m.name);
        if (h && known.forget(h.host, h.port)) audit('key', `删除 ${h.name} 已信任的主机指纹，下次连接会重新确认`);
        broadcastAll(hostsMessage());
      } catch (e) { send(ws, { t: 'saved', ok: false, msg: e.message }); }
      return;
    case 'saveSettings':
      try {
        config.saveSettings(m.settings || {});
        audit('cfg', '修改设置');
        scheduleProbe();
        send(ws, { t: 'saved', ok: true, settings: true });
        broadcastAll(hostsMessage());
        refreshGeo();
      } catch (e) { send(ws, { t: 'saved', ok: false, msg: e.message }); }
      return;
    case 'broadcast':
      audit('cast', m.on ? `开启广播输入：${(m.names || []).join(', ')}` : '关闭广播输入');
      return;
    case 'upCheck': // 上传前：解析目标目录、看哪些文件已经存在
      if (!s || !s.stream) { send(ws, { t: 'upCheck', rid: m.rid, ok: false, msg: '会话已断开，请重新连接后再上传' }); return; }
      try {
        const r = await upload.check(s, m.dir, Array.isArray(m.files) ? m.files.map(String) : []);
        send(ws, { t: 'upCheck', rid: m.rid, ok: true, ...r });
      } catch (e) { send(ws, { t: 'upCheck', rid: m.rid, ok: false, msg: e.message }); }
      return;
    case 'upDone': { // 一批上传结束：按服务器实际收到的内容记审计日志
      const b = ws.upBatches.get(String(m.batch || ''));
      if (!b) return;
      ws.upBatches.delete(String(m.batch));
      if (b.n || b.fail) audit('file', `上传到 ${b.name}：${b.n} 个文件（${fmtSize(b.bytes)}）→ ${b.dir || '—'}${b.replaced ? `，覆盖 ${b.replaced} 个` : ''}${b.fail ? `，失败 ${b.fail} 个` : ''}${m.cancelled ? '，中途取消' : ''}`);
      return;
    }
    case 'quit':
      if (LAUNCHED) shutdown('在页面里退出');
      return;
    default:
  }
}

const wss = new WebSocket.Server({ noServer: true, maxPayload: 2 * 1024 * 1024 });
server.on('upgrade', (req, sock, head) => {
  let p = '';
  try { p = new URL(req.url, 'http://x').pathname; } catch { /* */ }
  if (p !== '/ws' || !ALLOWED_HOSTS.has(String(req.headers.host || '')) || !ALLOWED_ORIGINS.has(String(req.headers.origin || ''))) { sock.destroy(); return; }
  wss.handleUpgrade(req, sock, head, ws => wss.emit('connection', ws, req));
});
wss.on('connection', ws => {
  clients.add(ws);
  ws.sessions = new Map();
  ws.asks = new Map();
  ws.upBatches = new Map();
  ws.upToken = crypto.randomBytes(24).toString('hex'); // 上传文件用的令牌，只在这个页面有效
  upTokens.set(ws.upToken, ws);
  send(ws, { t: 'hello', upToken: ws.upToken });
  send(ws, hostsMessage());
  send(ws, { t: 'auditHistory', list: audit.recent() });
  // 还在后台保留、没有页面的会话：页面刷新 / 重新打开后可以接回来
  send(ws, { t: 'detached', list: [...byKey.values()].filter(s => !s.ws && !s.closed).map(s => ({ key: s.key, name: s.name, since: s.detachedAt })) });
  const traffic = setInterval(() => {
    const list = [];
    for (const s of ws.sessions.values()) { list.push({ sid: s.sid, name: s.name, rx: s.rx, tx: s.tx }); s.rx = 0; s.tx = 0; }
    if (list.length) send(ws, { t: 'traffic', list });
  }, 1000);
  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    handle(ws, m).catch(e => console.error('handle', e));
  });
  ws.on('close', () => {
    clearInterval(traffic);
    clients.delete(ws);
    upTokens.delete(ws.upToken);
    // 已连上的会话转到后台保留；还在连接中的直接取消
    const keep = keepMs();
    const kept = [];
    for (const s of [...ws.sessions.values()]) {
      if (keep > 0 && s.stream && !s.closed) { detach(s, keep); kept.push(s.name); } else closeSession(s, '页面已关闭', true);
    }
    if (kept.length) audit('conn', `页面断开，${kept.join('、')} 的会话在后台保留 ${fmtKeep(keep)}，页面回来时自动接上`);
    for (const r of [...ws.asks.values()]) r(null);
  });
});

let stopping = false;
function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  audit('conn', `GRIDLINK 退出（${reason}）`);
  for (const s of [...byKey.values()]) if (!s.ws) closeSession(s, '程序退出');
  for (const ws of clients) { for (const s of [...ws.sessions.values()]) closeSession(s, '程序退出'); try { ws.close(1001, 'bye'); } catch { /* */ } }
  server.close();
  setTimeout(() => process.exit(0), 400);
}
process.on('SIGINT', () => shutdown('Ctrl+C'));

server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error(`端口 ${PORT} 已被占用：GRIDLINK 可能已经在运行，直接打开 http://127.0.0.1:${PORT}`);
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, BIND, () => {
  console.log(`GRIDLINK ${VERSION} 已启动：http://127.0.0.1:${PORT}`);
  console.log(`配置文件：${P.CONFIG}`);
  audit('net', `GRIDLINK ${VERSION} 启动`);
  scheduleProbe();
  try { if (config.load().probe.onStart) setTimeout(() => probeAll(), 300); } catch (e) { console.error(e.message); }
  setTimeout(refreshGeo, 500);
  // 已保存的密码提前在后台解密好：第一次连接时省掉启动 PowerShell 的 1 秒多
  setTimeout(() => {
    let list = [];
    try { list = config.inventory(config.load()).map(h => h.passwordEnc).filter(Boolean); } catch { return; }
    secrets.warm(list).catch(e => console.error('预热密码失败', e.message));
  }, 1500);
});
