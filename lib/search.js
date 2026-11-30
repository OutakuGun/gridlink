'use strict';
// 地点搜索（地理编码）：输入地名 / 地址 / 车站 → 经纬度。只在用户按回车搜索时调用（不做边打字边搜）。
//   ① OpenStreetMap Nominatim：中日文、车站、景点都很准（“日本千叶的柏” → 柏站）。使用规定：每秒最多 1 次、要带程序名
//   ② 没结果时用 Esri World Geocoder 补（比如中文的“柏站”，Nominatim 找不到日文的“柏駅”）
// 结果在内存里缓存 24 小时；发出去的只有搜索词。
const https = require('https');

const UA = 'GRIDLINK/1.0 (desktop SSH manager map)';
const cache = new Map(); // 搜索词 → { at, results }
const DAY = 86400000;

function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, timeout: 12000 }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      const chunks = []; let n = 0;
      res.on('data', c => { chunks.push(c); n += c.length; if (n > 2 * 1048576) res.destroy(new Error('too large')); });
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

// Nominatim 每秒最多一次：所有请求排队，间隔至少 1.1 秒
let lastNom = 0, chain = Promise.resolve();
function nominatim(q) {
  const run = async () => {
    const wait = lastNom + 1100 - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    lastNom = Date.now();
    const u = 'https://nominatim.openstreetmap.org/search?' + new URLSearchParams({ q, format: 'jsonv2', limit: '8', addressdetails: '0', 'accept-language': 'zh-CN,zh,ja,en' });
    const list = await getJson(u);
    return (Array.isArray(list) ? list : []).map(r => {
      const parts = String(r.display_name || '').split(',').map(s => s.trim()).filter(Boolean);
      const bb = Array.isArray(r.boundingbox) ? r.boundingbox.map(Number) : null; // [南, 北, 西, 东]
      return {
        name: r.name || parts[0] || q,
        detail: parts.slice(1).join('，'),
        type: KIND[r.type] || KIND[r.category] || '',
        lat: +r.lat, lon: +r.lon,
        bbox: bb && bb.every(Number.isFinite) ? { s: bb[0], n: bb[1], w: bb[2], e: bb[3] } : null,
      };
    });
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}

async function esri(q) {
  const u = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?' +
    new URLSearchParams({ SingleLine: q, f: 'json', maxLocations: '6', outFields: 'Addr_type,Type,Place_addr,PlaceName', langCode: 'ZH' });
  const j = await getJson(u);
  return (j.candidates || []).filter(c => c.score >= 75).map(c => {
    const a = c.attributes || {}, x = c.extent;
    return {
      name: a.PlaceName || c.address, detail: a.Place_addr && a.Place_addr !== (a.PlaceName || c.address) ? a.Place_addr : '',
      type: KIND[String(a.Type || '').toLowerCase()] || (a.Addr_type === 'POI' ? '地点' : ''),
      lat: c.location.y, lon: c.location.x,
      bbox: x ? { s: x.ymin, n: x.ymax, w: x.xmin, e: x.xmax } : null,
    };
  });
}

// 常见类型的中文说明（列表里显示）
const KIND = {
  train_station: '车站', station: '车站', halt: '车站', subway_entrance: '地铁口', 'train station': '车站', 'metro station': '地铁站',
  aerodrome: '机场', airport: '机场', city: '城市', town: '城镇', village: '村', suburb: '城区', neighbourhood: '街区', quarter: '街区',
  administrative: '行政区', state: '省 / 州', country: '国家', peak: '山峰', volcano: '火山', island: '岛', lake: '湖', river: '河',
  tower: '塔', attraction: '景点', museum: '博物馆', park: '公园', university: '大学', school: '学校', hospital: '医院', hotel: '酒店',
  building: '建筑', house: '门牌', road: '道路', residential: '道路', primary: '道路', secondary: '道路', pedestrian: '步行街',
};

// 结果和搜索词的相关度：名称 / 地址里出现了搜索词里的几个字（中日文按字算，英文按词算）
// “站 / 駅”等通用字不计分（不然“百站”也算和“柏站”相关）
const SKIP = new Set(['的', ' ', ',', '，', '、', '市', '县', '縣', '区', '區', '省', '站', '駅']);
const CJK = /[぀-ヿ㐀-鿿]/; // 平假名、片假名、汉字
function relevance(q, r) {
  const hay = (r.name + ' ' + r.detail).toLowerCase(), name = String(r.name).toLowerCase();
  const toks = CJK.test(q) ? [...q].filter(c => !SKIP.has(c)) : q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return 1;
  let s = 0;
  for (const t of toks) { if (name.includes(t.toLowerCase())) s += 2; else if (hay.includes(t.toLowerCase())) s += 1; }
  let v = s / (toks.length * 2);
  if (/[站駅]$|station/i.test(q) && r.type === '车站') v += 0.3; // 搜车站时车站优先
  return v;
}

// → { results: [{ name, detail, type, lat, lon, bbox }] }
async function search(q) {
  q = String(q || '').trim().slice(0, 200);
  if (!q) return { results: [] };
  const hit = cache.get(q);
  if (hit && Date.now() - hit.at < DAY) return hit.data;
  // 中文的“××站”在日本叫“××駅”：两种写法都搜一下
  const alt = /站$/.test(q) ? q.replace(/站$/, '駅') : null;
  const errs = [];
  const safe = p => p.catch(e => { errs.push(e); return []; });
  const [n1, e1, n2, e2] = await Promise.all([
    safe(nominatim(q)), safe(esri(q)),
    alt ? safe(nominatim(alt)) : [], alt ? safe(esri(alt)) : [],
  ]);
  // 合并去重（同名且相距 300 米以内算同一个），按相关度排序，完全不相关的去掉
  const all = [];
  for (const r of [...n1, ...n2, ...e1, ...e2]) {
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    const dup = all.find(o => Math.abs(o.lat - r.lat) < 0.003 && Math.abs(o.lon - r.lon) < 0.003 * 1.3);
    if (dup) continue;
    r.score = Math.max(relevance(q, r), alt ? relevance(alt, r) : 0);
    all.push(r);
  }
  // 中日文搜索词：按相关度排序并去掉完全不相关的（同分时 Nominatim 在前）；
  // 英文搜索词：返回的名字是中文，按字比不了，保持服务自己的排序
  let results = all;
  if (CJK.test(q)) { results = all.filter(r => r.score > 0); results.sort((a, b) => b.score - a.score); }
  results = results.slice(0, 8).map(({ score, ...r }) => r);
  if (!results.length && errs.length === (alt ? 4 : 2)) throw errs[0];
  const data = { results };
  cache.set(q, { at: Date.now(), data });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return data;
}

module.exports = { search };
