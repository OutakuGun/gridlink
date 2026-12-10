'use strict';
// 地图瓦片：离线底图 → 本地缓存 → 联网下载（并写入缓存）。看过的地方以后断网也能看。
//   sat：卫星图 Sentinel-2 cloudless 2023（EOX，CC BY-NC-SA 4.0，仅限非商业使用），0～5 级随程序自带
//   hi：高清航拍 Esri World Imagery（城市里约 0.3～0.6 米一个像素，能看清每栋楼；个人非商业使用，需署名），只在线，拉近时才用
//   dem：地形高程 AWS Terrain Tiles（Terrarium 编码，开放数据），只在线
// 缓存放在数据目录 tile-cache/，超过 1 GB 时删掉最久没用的。
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { DATA, PUBLIC } = require('./paths');

const OFFLINE = process.env.GRIDLINK_OFFLINE === '1';
const CACHE_DIR = process.env.GRIDLINK_TILE_CACHE ? path.resolve(process.env.GRIDLINK_TILE_CACHE) : path.join(DATA, 'tile-cache'); // 宣传演示时和正式程序共用缓存
const CACHE_CAP = 1024 * 1048576;
const SOURCES = {
  sat: { ext: 'jpg', type: 'image/jpeg', maxZ: 16, offline: path.join(PUBLIC, 'earth', 'sat'), cache: 'sat-2023', // 换过底图版本：用新的缓存目录，不和旧版瓦片混在一起
    url: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/${z}/${y}/${x}.jpg` },
  hi: { ext: 'jpg', type: 'image/jpeg', maxZ: 20, offline: null,
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
    // 主图库在很多地方没有最高一两级（返回灰色占位图），地球只能把上一级（另一批年份的照片）放大，又糊又和旁边颜色不一样。
    // 这时去 Esri 的 Clarity 图库补同一级：存着更清晰的历史影像，会跳转到 Esri Wayback 历史影像库；没有就直接 404
    fallback: (z, x, y) => `https://clarity.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}` },
  // 日本的裸地高程：国土地理院 数値標高モデル（不含楼房和树木；AWS 的高程在城市里把楼也算成了地面，航拍贴上去房子会扭曲）
  //   14 级及以下 DEM10B（10 米，覆盖全日本），15 级 DEM5A（5 米激光测量，主要是平原和城市）。只在线，需注明出处
  gsi: { ext: 'png', type: 'image/png', maxZ: 15, offline: null,
    url: (z, x, y) => `https://cyberjapandata.gsi.go.jp/xyz/${z >= 15 ? 'dem5a_png' : 'dem_png'}/${z}/${x}/${y}.png` },
  dem: { ext: 'png', type: 'image/png', maxZ: 15, offline: null,
    url: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png` },
  // 夜景城市灯光：NASA VIIRS Black Marble 2016（公有领域），0～3 级随程序自带
  night: { ext: 'png', type: 'image/png', maxZ: 8, offline: path.join(PUBLIC, 'earth', 'night'),
    url: (z, x, y) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png` },
};

// 每个图源各自最多同时下载 6 块（以前所有图源共用 6 个名额，拉近时高清航拍排在地形、夜景后面，画面长时间是糊的）
const inflight = new Map();
const pools = new Map();
const poolOf = kind => pools.get(kind) || (pools.set(kind, { active: 0, waiting: [] }), pools.get(kind));
const slot = kind => new Promise(r => { const p = poolOf(kind); if (p.active < 6) { p.active++; r(); } else p.waiting.push(r); });
const release = kind => { const p = poolOf(kind), n = p.waiting.shift(); if (n) n(); else p.active--; };

// Esri 在没有这一级数据的地方（海上、偏远地区拉得很近）不返回 404，而是返回一张灰底 “Map data not yet available” 的图。
// 认出来当成“没有这块”：不缓存、返回 404，地球会自动拿上一级的图放大来填，不会出现灰块
const md5 = b => crypto.createHash('md5').update(b).digest('hex');
const PLACEHOLDER = { hi: new Set(['f27d9de7f80c13501f470595e327aa6d']) };
const isPlaceholder = (kind, buf) => !!PLACEHOLDER[kind] && buf.length < 20000 && PLACEHOLDER[kind].has(md5(buf));
const missing = new Set(); // 本次运行里确认没有的瓦片，不再重复去下载
// 启动时清掉以前缓存下来的占位图（后台慢慢做，不卡）
async function purgePlaceholders() {
  for (const kind of Object.keys(PLACEHOLDER)) {
    const walk = async d => {
      let es; try { es = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else { try { const st = await fsp.stat(p); if (st.size < 20000 && isPlaceholder(kind, await fsp.readFile(p))) await fsp.unlink(p); } catch { /* */ } }
      }
    };
    await walk(path.join(CACHE_DIR, SOURCES[kind].cache || kind));
  }
}

function download(url, hops = 0) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'GRIDLINK/1.0' }, timeout: 15000 }, res => {
      // 跳转只跟 Esri 自己的域名（Clarity → Wayback），最多 3 次
      if ([301, 302, 307, 308].includes(res.statusCode) && hops < 3 && res.headers.location) {
        res.resume();
        let next; try { next = new URL(res.headers.location, url); } catch { reject(new Error('bad redirect')); return; }
        if (next.protocol === 'https:' && /(^|\.)arcgis(online)?\.com$/.test(next.hostname)) { download(next.href, hops + 1).then(resolve, reject); return; }
        reject(new Error('redirect not allowed')); return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode })); return; }
      const chunks = []; let n = 0;
      res.on('data', c => { chunks.push(c); n += c.length; if (n > 4 * 1048576) res.destroy(new Error('too large')); });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

// 缓存大小控制：全部异步，不卡后台（以前同步遍历 2 万多个文件要 10 秒，期间终端输入输出全部停住）。
// 启动后第一次写缓存时在后台数一遍总大小，之后每写一块就累加；超过上限才再遍历一次、删掉最久没用的
const fsp = fs.promises;
let cacheBytes = -1, pruning = false;
async function prune() {
  if (pruning) return;
  pruning = true;
  try {
    const files = [];
    const walk = async d => {
      let es; try { es = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const e of es) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else { try { const s = await fsp.stat(p); files.push([p, s.size, s.atimeMs || s.mtimeMs]); } catch { /* */ } }
      }
    };
    await walk(CACHE_DIR);
    let total = files.reduce((a, f) => a + f[1], 0);
    if (total > CACHE_CAP) {
      files.sort((a, b) => a[2] - b[2]);
      for (const [p, size] of files) { if (total <= CACHE_CAP * 0.8) break; try { await fsp.unlink(p); total -= size; } catch { /* */ } }
    }
    cacheBytes = total;
  } finally { pruning = false; }
}
function saveToCache(file, buf) {
  fsp.mkdir(path.dirname(file), { recursive: true }).then(() => fsp.writeFile(file, buf)).then(() => {
    if (cacheBytes < 0 || (cacheBytes += buf.length) > CACHE_CAP) prune().catch(() => {});
  }, () => { /* 写不了缓存也能用 */ });
}

// → { buf, type } 或 null（没有这块瓦片 / 离线且没缓存）
async function getTile(kind, z, x, y, online) {
  const src = SOURCES[kind];
  if (!src || ![z, x, y].every(Number.isInteger) || z < 0 || z > src.maxZ || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return null;
  const rel = path.join(String(z), String(x), `${y}.${src.ext}`);
  if (src.offline) { try { return { buf: await fsp.readFile(path.join(src.offline, rel)), type: src.type }; } catch { /* 不在离线包里 */ } }
  const cached = path.join(CACHE_DIR, src.cache || kind, rel);
  const key = `${kind}/${rel}`;
  try { const buf = await fsp.readFile(cached); if (!isPlaceholder(kind, buf)) return { buf, type: src.type }; } catch { /* 没缓存 */ }
  if (!online || OFFLINE || missing.has(key)) return null;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      await slot(kind);
      try {
        let buf = await download(src.url(z, x, y)).catch(e => { if (src.fallback && e.status === 404) return null; throw e; });
        if ((!buf || isPlaceholder(kind, buf)) && src.fallback) buf = await download(src.fallback(z, x, y)).catch(() => null);
        if (!buf || isPlaceholder(kind, buf)) { if (missing.size > 20000) missing.clear(); missing.add(key); return null; }
        saveToCache(cached, buf);
        return { buf, type: src.type };
      } catch { return null; } finally { release(kind); inflight.delete(key); }
    })());
  }
  return inflight.get(key);
}

setTimeout(() => purgePlaceholders().catch(() => {}), 3000).unref();

module.exports = { getTile, isPlaceholder, CACHE_DIR, OFFLINE, saveToCache, slot, release }; // 后几个给 labels.js 用
