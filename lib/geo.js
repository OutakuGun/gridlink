'use strict';
// IP 定位（在线，可在设置里关闭）：
//   服务器：地址 → DNS 解析成 IP → 内网 IP 不查 → 公网 IP 查询城市和经纬度（ipwho.is，失败再试 ipapi.co）
//   我自己：查询本机的公网出口位置
// 结果缓存在数据目录 geo-cache.json（服务器 30 天，我自己 6 小时），避免反复查询。
// 环境变量 GRIDLINK_OFFLINE=1 时不发任何请求（测试用）。
const dns = require('dns').promises;
const https = require('https');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { DATA } = require('./paths');

const CACHE_FILE = path.join(DATA, 'geo-cache.json');
const TTL_HOST = 30 * 86400e3;
const TTL_ME = 6 * 3600e3;
const OFFLINE = process.env.GRIDLINK_OFFLINE === '1';

let cache = null;
function loadCache() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {}; } catch { cache = {}; }
  return cache;
}
function saveCache() {
  try { const tmp = CACHE_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(cache)); fs.renameSync(tmp, CACHE_FILE); } catch { /* 只读目录时不缓存 */ }
}

function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s.startsWith('::ffff:')) return isPrivate(s.slice(7));
    return s === '::1' || s === '::' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s);
  }
  return true;
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'GRIDLINK/1.0', Accept: 'application/json' }, timeout: 8000 }, res => {
      let body = '';
      res.on('data', d => { body += d; if (body.length > 65536) res.destroy(); });
      res.on('end', () => { try { resolve({ status: res.statusCode, json: JSON.parse(body) }); } catch (e) { reject(new Error('返回内容无法解析')); } });
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('请求超时')); });
  });
}

// 请求排队，间隔 250ms，避免被定位服务限流
let chain = Promise.resolve();
function queued(fn) {
  const p = chain.then(fn, fn);
  chain = p.then(() => new Promise(r => setTimeout(r, 250)), () => new Promise(r => setTimeout(r, 250)));
  return p;
}

async function query(ip) {
  if (OFFLINE) throw new Error('离线模式');
  const target = ip ? encodeURIComponent(ip) : '';
  try {
    const r = await getJson(`https://ipwho.is/${target}?fields=success,message,ip,city,region,country,country_code,latitude,longitude,connection`);
    const j = r.json;
    if (j && j.success && typeof j.latitude === 'number') {
      return { ip: j.ip, lat: j.latitude, lon: j.longitude, city: j.city || j.region || '', country: j.country || '', cc: j.country_code || '', org: (j.connection && (j.connection.org || j.connection.isp)) || '', via: 'ipwho.is' };
    }
  } catch { /* 换下一个服务 */ }
  const r2 = await getJson(`https://ipapi.co/${target ? target + '/' : ''}json/`);
  const k = r2.json;
  if (k && !k.error && typeof k.latitude === 'number') {
    return { ip: k.ip, lat: k.latitude, lon: k.longitude, city: k.city || k.region || '', country: k.country_name || '', cc: k.country_code || '', org: k.org || '', via: 'ipapi.co' };
  }
  throw new Error((k && k.reason) || '定位服务没有返回结果');
}

// host：服务器地址（IP 或域名）→ { ip, private, geo|null, error }
async function locateHost(host) {
  let ip = host;
  if (!net.isIP(host)) {
    try { ip = (await dns.lookup(host)).address; } catch { return { ip: null, private: false, geo: null, error: '域名解析失败' }; }
  }
  if (isPrivate(ip)) return { ip, private: true, geo: null, error: null };
  const c = loadCache();
  const hit = c['ip:' + ip];
  if (hit && Date.now() - hit.at < TTL_HOST) return { ip, private: false, geo: hit, error: null };
  try {
    const g = await queued(() => query(ip));
    c['ip:' + ip] = { ...g, at: Date.now() };
    saveCache();
    return { ip, private: false, geo: c['ip:' + ip], error: null };
  } catch (e) {
    if (hit) return { ip, private: false, geo: hit, error: null }; // 过期的也比没有好
    return { ip, private: false, geo: null, error: e.message };
  }
}

async function locateMe() {
  const c = loadCache();
  const hit = c.me;
  if (hit && Date.now() - hit.at < TTL_ME) return hit;
  try {
    const g = await queued(() => query(''));
    c.me = { ...g, at: Date.now() };
    saveCache();
    return c.me;
  } catch (e) {
    if (hit) return hit;
    throw e;
  }
}

module.exports = { locateHost, locateMe, isPrivate };
