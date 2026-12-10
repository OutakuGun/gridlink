'use strict';
// 拉近后的详细地名：区、镇、村、街区、街道、车站、景点、山峰、湖泊河流。
// 数据来自 OpenFreeMap 的公开矢量瓦片（OpenStreetMap 数据，免费、不用注册和密钥）。
// 一块矢量瓦片有几百 KB，里面大部分是房屋和道路的形状，用不到：在后台只取出名字和坐标，
// 转成几 KB 的 JSON 给页面，并存进 tile-cache/labels/（看过的地方断网也有地名）。
//   返回 [[名字, 类别, 经度, 纬度, 重要程度（越小越重要）], …]
const fsp = require('fs').promises;
const path = require('path');
const https = require('https');
const zlib = require('zlib');
const { CACHE_DIR, OFFLINE, saveToCache, slot, release } = require('./tiles');

const HOST = 'https://tiles.openfreemap.org/';
const MIN_Z = 8, MAX_Z = 14;
const DIR = path.join(CACHE_DIR, 'labels-1'); // 提取规则改了就换一个目录名，旧缓存自然淘汰

function get(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (map labels)', 'Accept-Encoding': 'gzip' }, timeout: 15000 }, res => {
      if (res.statusCode === 204) { res.resume(); resolve(Buffer.alloc(0)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode })); return; }
      const chunks = []; let n = 0;
      res.on('data', c => { chunks.push(c); n += c.length; if (n > 6 * 1048576) res.destroy(new Error('too large')); });
      res.on('end', () => {
        const b = Buffer.concat(chunks);
        if (b[0] === 0x1f && b[1] === 0x8b) zlib.gunzip(b, { maxOutputLength: 32 * 1048576 }, (e, out) => (e ? reject(e) : resolve(out)));
        else resolve(b);
      });
      res.on('error', reject);
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

// 瓦片网址里带数据版本号（每周更新），从说明文件里取；取到后一天内不再问，失败了一分钟后再试
let tpl = null, tplAt = 0, tplErr = 0, tplBusy = null;
function template() {
  if (tpl && Date.now() - tplAt < 86400000) return Promise.resolve(tpl);
  if (Date.now() - tplErr < 60000) return tpl ? Promise.resolve(tpl) : Promise.reject(new Error('地名服务暂时连不上'));
  if (!tplBusy) {
    tplBusy = get(HOST + 'planet').then(b => {
      const u = (JSON.parse(b.toString('utf8')).tiles || [])[0];
      if (typeof u !== 'string' || !u.startsWith(HOST)) throw new Error('地名服务返回的网址不对');
      tpl = u; tplAt = Date.now();
      return tpl;
    }).catch(e => { tplErr = Date.now(); if (tpl) return tpl; throw e; }).finally(() => { tplBusy = null; });
  }
  return tplBusy;
}

/* ---------------- 矢量瓦片（Mapbox Vector Tile，protobuf 格式）的最小解码器 ---------------- */
function reader(buf, pos = 0, end = buf.length) {
  return {
    more: () => pos < end,
    varint() {
      let v = 0, m = 1, b;
      do { if (pos >= end) throw new Error('瓦片数据不完整'); b = buf[pos++]; v += (b & 127) * m; m *= 128; } while (b > 127);
      return v;
    },
    // 一段带长度的内容 → [开始, 结束]
    span() { const n = this.varint(), s = pos; pos += n; if (pos > end) throw new Error('瓦片数据不完整'); return [s, pos]; },
    skip(type) { if (type === 0) this.varint(); else if (type === 1) pos += 8; else if (type === 2) this.span(); else if (type === 5) pos += 4; else throw new Error('瓦片格式不对'); },
  };
}
function fields(buf, s, e, on) { const r = reader(buf, s, e); while (r.more()) { const k = r.varint(), id = Math.floor(k / 8), t = k % 8; if (!on(id, t, r)) r.skip(t); } }
const zig = n => (n % 2 ? -(n + 1) / 2 : n / 2);

function value(buf, s, e) {
  let v = null;
  fields(buf, s, e, (id, t, r) => {
    if (id === 1) { const [a, b] = r.span(); v = buf.toString('utf8', a, b); return true; }
    if (id === 4 || id === 5) { v = r.varint(); return true; }
    if (id === 6) { v = zig(r.varint()); return true; }
    if (id === 7) { v = !!r.varint(); return true; }
    return false; // 小数用不到
  });
  return v;
}
// 读一个图层：对每个要素调用 cb(属性, 取几何的函数, 瓦片边长)
function readLayer(buf, s, e, cb) {
  const keys = [], vals = [], feats = [];
  let extent = 4096;
  fields(buf, s, e, (id, t, r) => {
    if (id === 2) { feats.push(r.span()); return true; }
    if (id === 3) { const [a, b] = r.span(); keys.push(buf.toString('utf8', a, b)); return true; }
    if (id === 4) { vals.push(r.span()); return true; }
    if (id === 5) { extent = r.varint(); return true; }
    return false;
  });
  const cache = [];
  const val = i => (i in cache ? cache[i] : (cache[i] = vals[i] ? value(buf, vals[i][0], vals[i][1]) : null));
  for (const [a, b] of feats) {
    const p = {}; let geo = null;
    fields(buf, a, b, (id, t, r) => {
      if (id === 2) { const [x, y] = r.span(), q = reader(buf, x, y); while (q.more()) { const k = q.varint(), v = q.varint(); p[keys[k]] = val(v); } return true; }
      if (id === 4) { geo = r.span(); return true; }
      return false;
    });
    if (geo) cb(p, () => geometry(buf, geo[0], geo[1]), extent);
  }
}
// 几何 → 若干条折线（点要素每个点一条）
function geometry(buf, s, e) {
  const r = reader(buf, s, e), lines = []; let x = 0, y = 0, cur = null;
  while (r.more()) {
    const c = r.varint(), cmd = c % 8, n = Math.floor(c / 8);
    if (cmd === 7) continue; // 闭合
    for (let i = 0; i < n; i++) {
      x += zig(r.varint()); y += zig(r.varint());
      if (cmd === 1) { cur = [[x, y]]; lines.push(cur); } else if (cur) cur.push([x, y]);
    }
  }
  return lines;
}

/* ---------------- 挑出要显示的名字 ---------------- */
const HAN = /[㐀-鿿豈-﫿]/;
// 优先简体中文；没有中文名但本地名带汉字（日本的地名）就用本地名；其他用英文名
function nameOf(p) {
  const zh = p['name:zh-Hans'] || p['name:zh'] || p['name:zh-Hant'];
  let n = zh || (HAN.test(p.name || '') ? p.name : p.name_en || p.name_int || p.name);
  if (typeof n !== 'string') return '';
  n = n.split(/[;\n]/)[0].trim(); // 有的写了好几个名字，取第一个
  return n.length > 28 ? n.slice(0, 27) + '…' : n;
}
// 类别：c 城市 t 镇 s 区 v 村 q 街区 h 小村落 i 岛 w 湖 r 河 p 山峰 a 机场 S 车站 R 大路 d 街道 g 公园绿地 o 景点和设施
const PLACE = { city: 'c', town: 't', borough: 's', suburb: 's', village: 'v', quarter: 'q', neighbourhood: 'q', hamlet: 'h', isolated_dwelling: 'h', island: 'i' };
const ROAD = { motorway: 'R', trunk: 'R', primary: 'R', secondary: 'R', tertiary: 'd', minor: 'd' };
const ROAD_RANK = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, minor: 6 };
// 兴趣点只要认路用得上的：车站、医院、学校、景点、政府、商场等；便利店、餐厅、停车场、小诊所太多太碎，不要
const POI = new Set(['railway', 'hospital', 'college', 'school', 'attraction', 'museum', 'castle', 'stadium', 'town_hall', 'library', 'place_of_worship', 'zoo', 'aquarium', 'theme_park', 'harbor', 'ferry_terminal', 'shop', 'art_gallery', 'monument', 'park', 'cemetery', 'golf']);
const POI_SUB = { railway: ['station', 'halt', 'subway'], shop: ['mall', 'department_store'], hospital: ['hospital'], school: ['school'] }; // 这几类再按小类筛（车站不要出入口，学校不要幼儿园）
const RAMP = /(出口|入口|匝道|on-?ramp|off-?ramp|ramp)$/i; // 高速的出入口匝道不当路名显示
const LIMIT = { o: 60, d: 80, q: 120, g: 30 }; // 每块瓦片每类最多几个

function extract(buf, z, x, y) {
  const out = [], roads = new Map(), n = 2 ** z;
  const push = (name, kind, px, py, ext, rank) => {
    if (!name || px < 0 || py < 0 || px >= ext || py >= ext) return; // 瓦片四周多带了一圈相邻瓦片的内容，不要（否则重复）
    const lon = (x + px / ext) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + py / ext) / n))) * 180 / Math.PI;
    out.push([name, kind, +lon.toFixed(5), +lat.toFixed(5), Number.isFinite(rank) ? rank : 20]);
  };
  // 线（道路、河流）：同名的只留最长的一段，名字放在中间
  const line = (name, kind, geo, ext, rank) => {
    if (!name) return;
    for (const l of geo()) {
      let len = 0; const seg = [0];
      for (let i = 1; i < l.length; i++) { len += Math.hypot(l[i][0] - l[i - 1][0], l[i][1] - l[i - 1][1]); seg.push(len); }
      const key = kind + name, old = roads.get(key);
      if (len < ext * 0.04 || (old && old.len >= len)) continue;
      let i = 1; while (i < l.length - 1 && seg[i] < len / 2) i++;
      const t = (len / 2 - seg[i - 1]) / Math.max(1e-6, seg[i] - seg[i - 1]);
      roads.set(key, { name, kind, len, ext, rank, px: l[i - 1][0] + (l[i][0] - l[i - 1][0]) * t, py: l[i - 1][1] + (l[i][1] - l[i - 1][1]) * t });
    }
  };
  const on = {
    place(p, geo, ext) {
      const k = PLACE[p.class], nm = nameOf(p); if (!k || /埋め?立て?地/.test(nm)) return; // 东京湾里几十块“○号埋立地”，没人用来认路
      const g = geo()[0]; push(nm, k, g[0][0], g[0][1], ext, p.capital === 2 ? 0 : p.rank);
    },
    water_name(p, geo, ext) {
      if (p.class === 'ocean' || p.class === 'sea') return; // 海名用自带的地名库
      const g = geo()[0], m = g[g.length >> 1]; push(nameOf(p), 'w', m[0], m[1], ext, 5);
    },
    waterway(p, geo, ext) {
      const nm = nameOf(p); if ((p.class !== 'river' && p.class !== 'canal') || /暗渠|下水/.test(nm)) return; // 地下水道看不见，不要
      line(nm, 'r', geo, ext, p.class === 'river' ? 3 : 8);
    },
    mountain_peak(p, geo, ext) {
      const nm = nameOf(p); if (!nm || (p.class !== 'peak' && p.class !== 'volcano') || /坂$/.test(nm) || (z < 13 && !(p.ele >= 150))) return; // 坡道不是山；远看时不显示市区里几十米的小土包
      const g = geo()[0]; push(`▲ ${nm}${p.ele ? ' ' + Math.round(p.ele) + 'm' : ''}`, 'p', g[0][0], g[0][1], ext, p.rank);
    },
    aerodrome_label(p, geo, ext) {
      if (p.class !== 'international' && p.class !== 'public' && p.class !== 'regional' && !p.iata) return;
      const g = geo()[0]; push(nameOf(p), 'a', g[0][0], g[0][1], ext, p.iata ? 1 : 9);
    },
    transportation_name(p, geo, ext) { const k = ROAD[p.class], nm = k ? nameOf(p) : ''; if (nm && !RAMP.test(nm)) line(nm, k, geo, ext, ROAD_RANK[p.class]); },
    poi(p, geo, ext) {
      if (!POI.has(p.class) || (POI_SUB[p.class] && !POI_SUB[p.class].includes(p.subclass))) return;
      const g = geo()[0], k = p.class === 'railway' ? 'S' : p.class === 'park' || p.class === 'cemetery' || p.class === 'golf' ? 'g' : 'o';
      let nm = nameOf(p);
      if (k === 'S' && HAN.test(nm) && !/[站駅]/.test(nm)) nm += '站'; // “大手町” → “大手町站”，和地名区分开
      push(nm, k, g[0][0], g[0][1], ext, p.rank);
    },
  };
  fields(buf, 0, buf.length, (id, t, r) => {
    if (id !== 3) return false;
    const [s, e] = r.span();
    let name = '';
    fields(buf, s, e, (i, ty, q) => { if (i !== 1 || name) return false; const [a, b] = q.span(); name = buf.toString('utf8', a, b); return true; });
    if (Object.prototype.hasOwnProperty.call(on, name)) readLayer(buf, s, e, on[name]);
    return true;
  });
  for (const r of roads.values()) push(r.name, r.kind, r.px, r.py, r.ext, r.rank);
  // 同一类里重要的在前；太多的类别只留前面的；同名同类的（一个车站每条线各一个点）只留第一个
  out.sort((a, b) => a[4] - b[4]);
  const cnt = {}, seen = new Set();
  return out.filter(([nm, k]) => { const key = k + nm; if (seen.has(key)) return false; seen.add(key); cnt[k] = (cnt[k] || 0) + 1; return !LIMIT[k] || cnt[k] <= LIMIT[k]; });
}

const inflight = new Map();
// → JSON 文本，或 null（参数不对 / 离线且没缓存 / 下载失败）
async function getLabels(z, x, y, online) {
  if (![z, x, y].every(Number.isInteger) || z < MIN_Z || z > MAX_Z || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return null;
  const file = path.join(DIR, String(z), String(x), `${y}.json`);
  try { return await fsp.readFile(file, 'utf8'); } catch { /* 没缓存 */ }
  if (!online || OFFLINE) return null;
  if (!inflight.has(file)) {
    inflight.set(file, (async () => {
      await slot('labels');
      try {
        const url = (await template()).replace('{z}', z).replace('{x}', x).replace('{y}', y);
        const buf = await get(url).catch(e => { if (e.status === 404) return Buffer.alloc(0); throw e; }); // 404：海上，本来就没有东西
        const json = JSON.stringify(extract(buf, z, x, y));
        saveToCache(file, Buffer.from(json));
        return json;
      } catch { return null; } finally { release('labels'); inflight.delete(file); }
    })());
  }
  return inflight.get(file);
}

module.exports = { getLabels, extract, nameOf };
