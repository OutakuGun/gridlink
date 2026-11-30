'use strict';
// config.json：服务器清单和设置。每次用到都重新读取，手动改文件不用重启。
// 密码只在本机后台使用，绝不发给浏览器（hostsForBrowser 只给 hasPassword）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CONFIG, CONFIG_EXAMPLE } = require('./paths');
const known = require('./known-hosts');

// 城市 / 云区域 → 经纬度（地球上画节点用；不在表里也可以直接写 lat / lon）
const CITIES = {
  '东京': [35.68, 139.69], tokyo: [35.68, 139.69], 'ap-northeast-1': [35.68, 139.69],
  '大阪': [34.69, 135.50], osaka: [34.69, 135.50], 'ap-northeast-3': [34.69, 135.50],
  '名古屋': [35.18, 136.91], nagoya: [35.18, 136.91],
  '浜松': [34.71, 137.73], '滨松': [34.71, 137.73], hamamatsu: [34.71, 137.73],
  '福冈': [33.59, 130.40], fukuoka: [33.59, 130.40],
  '札幌': [43.06, 141.35], sapporo: [43.06, 141.35],
  '首尔': [37.57, 126.98], seoul: [37.57, 126.98], 'ap-northeast-2': [37.57, 126.98],
  '北京': [39.90, 116.40], beijing: [39.90, 116.40],
  '上海': [31.23, 121.47], shanghai: [31.23, 121.47],
  '杭州': [30.27, 120.15], hangzhou: [30.27, 120.15],
  '深圳': [22.54, 114.06], shenzhen: [22.54, 114.06],
  '广州': [23.13, 113.26], guangzhou: [23.13, 113.26],
  '成都': [30.57, 104.07], chengdu: [30.57, 104.07],
  '香港': [22.32, 114.17], hongkong: [22.32, 114.17], 'ap-east-1': [22.32, 114.17],
  '台北': [25.03, 121.56], taipei: [25.03, 121.56],
  '新加坡': [1.35, 103.82], singapore: [1.35, 103.82], 'ap-southeast-1': [1.35, 103.82],
  '曼谷': [13.75, 100.50], bangkok: [13.75, 100.50],
  '雅加达': [-6.21, 106.85], jakarta: [-6.21, 106.85], 'ap-southeast-3': [-6.21, 106.85],
  '孟买': [19.08, 72.88], mumbai: [19.08, 72.88], 'ap-south-1': [19.08, 72.88],
  '悉尼': [-33.87, 151.21], sydney: [-33.87, 151.21], 'ap-southeast-2': [-33.87, 151.21],
  '法兰克福': [50.11, 8.68], frankfurt: [50.11, 8.68], 'eu-central-1': [50.11, 8.68],
  '伦敦': [51.51, -0.13], london: [51.51, -0.13], 'eu-west-2': [51.51, -0.13],
  '爱尔兰': [53.35, -6.26], ireland: [53.35, -6.26], 'eu-west-1': [53.35, -6.26],
  '巴黎': [48.86, 2.35], paris: [48.86, 2.35], 'eu-west-3': [48.86, 2.35],
  '阿姆斯特丹': [52.37, 4.90], amsterdam: [52.37, 4.90],
  '斯德哥尔摩': [59.33, 18.07], stockholm: [59.33, 18.07], 'eu-north-1': [59.33, 18.07],
  '弗吉尼亚': [38.95, -77.45], virginia: [38.95, -77.45], 'us-east-1': [38.95, -77.45],
  '俄亥俄': [39.96, -83.00], ohio: [39.96, -83.00], 'us-east-2': [39.96, -83.00],
  '纽约': [40.71, -74.01], newyork: [40.71, -74.01],
  '俄勒冈': [45.52, -122.68], oregon: [45.52, -122.68], 'us-west-2': [45.52, -122.68],
  '硅谷': [37.39, -122.08], california: [37.39, -122.08], 'us-west-1': [37.39, -122.08],
  '多伦多': [43.65, -79.38], toronto: [43.65, -79.38], 'ca-central-1': [43.65, -79.38],
  '圣保罗': [-23.55, -46.63], saopaulo: [-23.55, -46.63], 'sa-east-1': [-23.55, -46.63],
};
const cityKey = s => String(s || '').trim().toLowerCase().replace(/[\s_]/g, '');
function locate(city) { return CITIES[cityKey(city)] || CITIES[String(city || '').trim()] || null; }
// 下拉候选：只给中文名（一个城市一个）
const CITY_NAMES = Object.keys(CITIES).filter(k => /[一-龥]/.test(k));

const DEFAULTS = {
  me: { name: '我的电脑', city: '东京', auto: true },        // auto：按公网 IP 推断我的位置
  probe: { onStart: true, intervalSec: 0 },
  metrics: { enabled: true, intervalSec: 3 },
  session: { keepMinutes: 30 },                                 // 页面断开（切换网页被浏览器冻结、刷新、关掉）后，SSH 会话在后台保留多久
  geo: { enabled: true },                                       // 按 IP 在线推断服务器位置
  maps: { online: true },                                       // 联网时加载高清卫星图和 3D 地形
  importSshConfig: true,
  defaults: { user: '', port: 22 },
  hosts: [],
};

function ensureConfig() {
  if (fs.existsSync(CONFIG)) return;
  let text = JSON.stringify(DEFAULTS, null, 2);
  try { text = fs.readFileSync(CONFIG_EXAMPLE, 'utf8'); } catch { /* 用内置默认 */ }
  fs.writeFileSync(CONFIG, text);
}

function load() {
  ensureConfig();
  let c;
  try { c = JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^﻿/, '')); }
  catch (e) { const err = new Error(`config.json 格式有误：${e.message}`); err.code = 'BADCONFIG'; throw err; }
  return {
    ...DEFAULTS, ...c,
    me: { ...DEFAULTS.me, ...(c.me || {}) },
    probe: { ...DEFAULTS.probe, ...(c.probe || {}) },
    metrics: { ...DEFAULTS.metrics, ...(c.metrics || {}) },
    session: { ...DEFAULTS.session, ...(c.session || {}) },
    geo: { ...DEFAULTS.geo, ...(c.geo || {}) },
    maps: { ...DEFAULTS.maps, ...(c.maps || {}) },
    defaults: { ...DEFAULTS.defaults, ...(c.defaults || {}) },
    hosts: Array.isArray(c.hosts) ? c.hosts : [],
  };
}
function saveRaw(c) {
  const tmp = CONFIG + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2));
  fs.renameSync(tmp, CONFIG);
}
function readRaw() {
  ensureConfig();
  return JSON.parse(fs.readFileSync(CONFIG, 'utf8').replace(/^﻿/, ''));
}

// ~/.ssh/config 里的 Host（跳过通配符），只读，不会被修改
function parseSshConfig(text) {
  const out = [];
  let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(\S+?)\s*(?:=\s*|\s+)(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2].trim().replace(/^"(.*)"$/, '$1');
    if (k === 'host') {
      cur = null;
      const names = v.split(/\s+/).filter(n => n && !/[*?!]/.test(n));
      if (names.length) { cur = { name: names[0], host: names[0], group: 'SSH config', source: 'ssh-config' }; out.push(cur); }
      continue;
    }
    if (k === 'match') { cur = null; continue; }
    if (!cur) continue;
    if (k === 'hostname') cur.host = v;
    else if (k === 'user') cur.user = v;
    else if (k === 'port') cur.port = parseInt(v, 10) || 22;
    else if (k === 'identityfile' && !cur.key) cur.key = v;
    else if (k === 'proxyjump' && v.toLowerCase() !== 'none') cur.jump = v.split(',')[0].trim();
  }
  return out;
}
function sshConfigHosts() {
  try { return parseSshConfig(fs.readFileSync(path.join(os.homedir(), '.ssh', 'config'), 'utf8')); }
  catch { return []; }
}

function osUser() { try { return os.userInfo().username; } catch { return 'root'; } }

function normalize(h, c, source) {
  const loc = (typeof h.lat === 'number' && typeof h.lon === 'number') ? [h.lat, h.lon] : locate(h.city);
  return {
    name: String(h.name),
    group: h.group || (source === 'ssh-config' ? 'SSH config' : '未分组'),
    host: String(h.host || h.name),
    port: parseInt(h.port, 10) || c.defaults.port || 22,
    user: h.user || c.defaults.user || osUser(),
    key: h.key || '',
    agent: !!(h.agent ?? c.defaults.agent),
    password: typeof h.password === 'string' ? h.password : '', // 旧版明文（仍兼容）
    passwordEnc: typeof h.passwordEnc === 'string' ? h.passwordEnc : '',
    jump: h.jump || '',
    city: h.city || '',
    lat: loc ? loc[0] : null,
    lon: loc ? loc[1] : null,
    note: h.note || '',
    source,
  };
}

// 完整清单（含密码，只给后台用）
function inventory(c) {
  const list = [];
  const names = new Set();
  for (const h of c.hosts) {
    if (!h || !h.name || names.has(h.name)) continue;
    names.add(h.name);
    list.push(normalize(h, c, 'config'));
  }
  if (c.importSshConfig) {
    for (const h of sshConfigHosts()) {
      if (names.has(h.name)) continue;
      names.add(h.name);
      list.push(normalize(h, c, 'ssh-config'));
    }
  }
  return list;
}

// 跳板机：清单里的名字，或 ssh 写法 [user@]host[:port]
function resolveJump(list, spec, c) {
  const byName = list.find(h => h.name === spec);
  if (byName) return byName;
  const m = /^(?:([^@]+)@)?([^:@]+)(?::(\d+))?$/.exec(String(spec || '').trim());
  if (!m) return null;
  return normalize({ name: spec, user: m[1], host: m[2], port: m[3] }, c, 'adhoc');
}

// 发给浏览器的版本：去掉密码，只说有没有
function hostsForBrowser(list) {
  return list.map(h => {
    const k = known.get(h.host, h.port);
    return {
      name: h.name, group: h.group, host: h.host, port: h.port, user: h.user,
      key: h.key, agent: h.agent, hasPassword: !!(h.password || h.passwordEnc), plainPassword: !!h.password && !h.passwordEnc, jump: h.jump,
      city: h.city, lat: h.lat, lon: h.lon, note: h.note, source: h.source,
      fp: k ? k.fp : null,
    };
  });
}

function settingsForBrowser(c) {
  const loc = locate(c.me.city) || (typeof c.me.lat === 'number' ? [c.me.lat, c.me.lon] : CITIES['东京']);
  return {
    me: { name: c.me.name, city: c.me.city, auto: c.me.auto !== false, lat: loc[0], lon: loc[1], src: 'city', place: c.me.city },
    probe: c.probe, metrics: c.metrics, session: c.session, importSshConfig: !!c.importSshConfig,
    geo: { enabled: c.geo.enabled !== false }, maps: { online: c.maps.online !== false },
    defaults: { user: c.defaults.user || '', port: c.defaults.port || 22 },
    cities: CITY_NAMES,
  };
}

const NAME_RE = /^[^\s"'`\\/]{1,48}$/;
// 新增或修改（old = 原名字；改名时一起改其他主机的跳板引用）
function saveHost(input, old) {
  const raw = readRaw();
  raw.hosts = Array.isArray(raw.hosts) ? raw.hosts : [];
  const name = String(input.name || '').trim();
  const host = String(input.host || '').trim();
  const port = parseInt(input.port, 10) || 22;
  if (!NAME_RE.test(name)) throw new Error('名称不能为空，不能有空格和引号，最多 48 个字');
  if (!host || /\s/.test(host)) throw new Error('请填写服务器地址（IP 或域名）');
  if (port < 1 || port > 65535) throw new Error('端口要在 1～65535 之间');
  if (input.jump && input.jump === name) throw new Error('跳板机不能是它自己');
  const idx = raw.hosts.findIndex(h => h && h.name === (old || name));
  if (raw.hosts.some((h, i) => h && h.name === name && i !== idx)) throw new Error(`已经有一台叫 ${name} 的服务器了`);
  const prev = idx >= 0 ? raw.hosts[idx] : {};
  const next = { name, group: String(input.group || '').trim() || undefined, host, port, user: String(input.user || '').trim() || undefined };
  if (input.auth === 'key' && input.key) next.key = String(input.key).trim();
  if (input.auth === 'agent') next.agent = true;
  // 密码（server 已经加密成 passwordEnc）：给了新的就保存；clearPassword 清掉；都没有就保留原来的
  if (input.passwordEnc) next.passwordEnc = String(input.passwordEnc);
  else if (!input.clearPassword) {
    if (prev.passwordEnc) next.passwordEnc = prev.passwordEnc;
    else if (prev.password) next.password = prev.password;
  }
  if (input.jump) next.jump = String(input.jump).trim();
  if (input.city) next.city = String(input.city).trim();
  if (typeof prev.lat === 'number' && !input.city) { next.lat = prev.lat; next.lon = prev.lon; }
  if (input.note) next.note = String(input.note).trim();
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  if (idx >= 0) raw.hosts[idx] = next; else raw.hosts.push(next);
  if (old && old !== name) for (const h of raw.hosts) if (h && h.jump === old) h.jump = name;
  saveRaw(raw);
  return next;
}
// 登录时勾选“保存密码”：登录成功后写入加密后的密码（顺便去掉旧的明文）
function setPassword(name, enc) {
  const raw = readRaw();
  const h = (raw.hosts || []).find(x => x && x.name === name);
  if (!h) throw new Error(`配置里没有 ${name}`);
  h.passwordEnc = enc;
  delete h.password;
  saveRaw(raw);
}
function deleteHost(name) {
  const raw = readRaw();
  const before = (raw.hosts || []).length;
  raw.hosts = (raw.hosts || []).filter(h => h && h.name !== name);
  if (raw.hosts.length === before) throw new Error('配置文件里没有这台服务器（来自 ~/.ssh/config 的只能在那里删）');
  saveRaw(raw);
}
function saveSettings(s) {
  const raw = readRaw();
  raw.me = { ...(raw.me || {}), name: String(s.meName || '我的电脑').slice(0, 40), city: String(s.meCity || '东京'), auto: !!s.meAuto };
  raw.geo = { enabled: !!s.geoEnabled };
  raw.maps = { online: !!s.mapsOnline };
  raw.probe = { onStart: !!s.probeOnStart, intervalSec: Math.max(0, Math.min(3600, parseInt(s.probeIntervalSec, 10) || 0)) };
  if (raw.probe.intervalSec && raw.probe.intervalSec < 30) raw.probe.intervalSec = 30;
  raw.metrics = { enabled: !!s.metricsEnabled, intervalSec: Math.max(2, Math.min(60, parseInt(s.metricsIntervalSec, 10) || 3)) };
  raw.session = { keepMinutes: Math.max(0, Math.min(1440, parseInt(s.keepMinutes, 10) || 0)) };
  raw.importSshConfig = !!s.importSshConfig;
  raw.defaults = { ...(raw.defaults || {}), user: String(s.defaultUser || '').trim(), port: parseInt(s.defaultPort, 10) || 22 };
  saveRaw(raw);
}

module.exports = { load, inventory, resolveJump, hostsForBrowser, settingsForBrowser, saveHost, setPassword, deleteHost, saveSettings, parseSshConfig, locate };
