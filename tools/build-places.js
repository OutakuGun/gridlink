'use strict';
// 生成地球上的地名（开发时运行一次，结果提交到 public/earth/places.json）
//   node tools/build-places.js <Natural Earth geojson 所在目录>
// 需要的文件（来自 github.com/nvkelso/natural-earth-vector/geojson，Natural Earth，公有领域）：
//   ne_10m_populated_places.geojson            城市（7000+，含中文名、首都标记、人口、显示级别）
//   ne_10m_admin_1_label_points_details.geojson 省 / 州（4600+）
//   ne_10m_geography_regions_points.geojson     岛屿、海角、瀑布
//   ne_10m_geography_regions_polys.geojson      山脉、高原、沙漠、盆地（多边形，取中心）
//   ne_10m_geography_regions_elevation_points.geojson 山峰（含海拔）
//   ne_10m_geography_marine_polys.geojson       海洋、海、海湾（多边形，取最大那块的中心）
// 输出：{ c: 城市 [名, 经, 纬, 级别, 首都(0/1/2)], a: 省州, g: 山脉/沙漠/岛屿等 [.., 类型, 最大显示级别（多边形才有）], p: 山峰 [.., 海拔], m: 海域 [.., 最大显示级别] }
const fs = require('fs');
const path = require('path');

const dir = process.argv[2];
if (!dir) { console.error('用法：node tools/build-places.js <geojson 目录>'); process.exit(1); }
const find = name => {
  for (const p of [path.join(dir, name), path.join(dir, name.replace('.geojson', ''), name)]) if (fs.existsSync(p)) return p;
  throw new Error('找不到 ' + name);
};
const load = name => JSON.parse(fs.readFileSync(find(name), 'utf8')).features;
const r2 = v => Math.round(v * 100) / 100;
const zh = p => String(p.name_zh || p.NAME_ZH || p.name || p.NAME || '').trim();
const zoom = (...v) => { for (const x of v) { const n = Number(x); if (Number.isFinite(n) && n > 0) return Math.round(n * 10) / 10; } return 6; };

// 城市
const cities = load('ne_10m_populated_places.geojson').map(f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  const cap = p.ADM0CAP === 1 ? 2 : /capital/i.test(p.FEATURECLA || '') ? 1 : 0; // 2 国家首都，1 省会等
  return [zh(p), r2(lon), r2(lat), zoom(p.MIN_ZOOM, p.LABELRANK), cap];
}).filter(c => c[0]);

// 省 / 州
const admin = load('ne_10m_admin_1_label_points_details.geojson').map(f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  return [zh(p), r2(lon), r2(lat), zoom(p.min_zoom, p.min_label, 5)];
}).filter(a => a[0]);

// 地理名称（类型：m 山脉，d 沙漠/平原/高原/盆地，o 岛屿/海角/瀑布等）
const kindOf = c => (/range|mtn|mountain/i.test(c) ? 'm' : /desert|plain|plateau|basin|lowland|tundra|valley|delta|wetland/i.test(c) ? 'd' : 'o');
const geoPts = load('ne_10m_geography_regions_points.geojson').map(f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  return [zh(p), r2(lon), r2(lat), zoom(p.min_zoom, p.scalerank), kindOf(p.featurecla || '')];
}).filter(g => g[0]);
// 山脉、沙漠、高原……是多边形：取最大那块里“离边界最远的点”，最后一项是最大显示级别（拉得更近时隐藏）
const geoPolys = load('ne_10m_geography_regions_polys.geojson').map(f => {
  const p = f.properties, c = labelPoint(f.geometry);
  return c ? [zh(p), r2(c[0]), r2(c[1]), zoom(p.MIN_LABEL, p.min_label, p.SCALERANK), kindOf(p.FEATURECLA || p.featurecla || ''), zoom(p.MAX_LABEL, p.max_label, 12)] : null;
}).filter(g => g && g[0]);
const geo = [...geoPolys, ...geoPts];

// 山峰：[名, 经, 纬, 级别, 海拔米]
const peaks = load('ne_10m_geography_regions_elevation_points.geojson').map(f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  return /mountain|pass|plateau/i.test(p.featurecla || '') && p.name_zh ? [String(p.name_zh), r2(lon), r2(lat), zoom(p.min_zoom, p.scalerank, 6), Math.round(p.elevation || 0)] : null;
}).filter(Boolean);

// 多边形的标注点：面积最大的那块里“离边界最远的点”（polylabel 算法，一定在区域内部）
// 以前取面积重心：弯曲、细长的区域重心会落到外面——东非大裂谷西支是一条弧，重心掉进了坦桑尼亚草原；
// 喜马拉雅、安第斯、古巴岛、大堡礁、白海、长江等 50 多个地名都标到了区域外
function ringArea(ring) { let a = 0; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]; return a / 2; }
function labelPoint(geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  let poly = null, bestA = 0;
  for (const p of polys) { const a = Math.abs(ringArea(p[0])); if (a > bestA) { bestA = a; poly = p; } }
  if (!poly) return null;
  // 有些海峡在数据里只是几条面积几乎为 0 的碎片（德雷克海峡按碎片算会落到南极半岛上）：改用整体范围的中心
  if (bestA < 1e-4) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of polys) for (const [x, y] of p[0]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return [(x0 + x1) / 2, (y0 + y1) / 2];
  }
  // 经度按纬度缩放，距离才接近真实（高纬度的经度一度很短）
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of poly[0]) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const k = Math.cos((minY + maxY) / 2 * Math.PI / 180) || 1;
  const P = poly.map(r => r.map(([x, y]) => [x * k, y]));
  const pt = polylabel(P, 0.005);
  return [pt[0] / k, pt[1]];
}
// 到多边形边界的带符号距离（在里面为正）
function pointToPolyDist(x, y, poly) {
  let inside = false, minD = Infinity;
  for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
      let px = b[0], py = b[1], dx = a[0] - px, dy = a[1] - py;
      if (dx || dy) { const t = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy))); px += dx * t; py += dy * t; }
      minD = Math.min(minD, (x - px) ** 2 + (y - py) ** 2);
    }
  }
  return (inside ? 1 : -1) * Math.sqrt(minD);
}
function polylabel(poly, precision) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of poly[0]) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
  const size = Math.min(maxX - minX, maxY - minY);
  if (!size) return [minX, minY];
  const cell = (x, y, h) => { const d = pointToPolyDist(x, y, poly); return { x, y, h, d, max: d + h * Math.SQRT2 }; };
  const queue = [];
  for (let x = minX; x < maxX; x += size) for (let y = minY; y < maxY; y += size) queue.push(cell(x + size / 2, y + size / 2, size / 2));
  // 先用面积重心当起点
  let a = 0, cx = 0, cy = 0; const r = poly[0];
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const f = r[j][0] * r[i][1] - r[i][0] * r[j][1]; a += f; cx += (r[j][0] + r[i][0]) * f; cy += (r[j][1] + r[i][1]) * f; }
  let best = a ? cell(cx / (3 * a), cy / (3 * a), 0) : cell(r[0][0], r[0][1], 0);
  const bb = cell(minX + (maxX - minX) / 2, minY + (maxY - minY) / 2, 0); if (bb.d > best.d) best = bb;
  while (queue.length) {
    let bi = 0; for (let i = 1; i < queue.length; i++) if (queue[i].max > queue[bi].max) bi = i; // 取上限最大的格子
    const c = queue[bi]; queue[bi] = queue[queue.length - 1]; queue.pop();
    if (c.d > best.d) best = c;
    if (c.max - best.d <= precision) continue;
    const h = c.h / 2;
    queue.push(cell(c.x - h, c.y - h, h), cell(c.x + h, c.y - h, h), cell(c.x - h, c.y + h, h), cell(c.x + h, c.y + h, h));
  }
  return [best.x, best.y];
}
// 数据本身画错位置的，手动指定（吕宋海峡的多边形只是台湾南端外的一小条）
const FIX = { 'Luzon Strait': [121.0, 20.6] };
// 海域：[名, 经, 纬, 级别, 最大显示级别]
const marine = load('ne_10m_geography_marine_polys.geojson').map(f => {
  const p = f.properties, c = FIX[p.name] || labelPoint(f.geometry);
  return c ? [zh(p), r2(c[0]), r2(c[1]), zoom(p.min_label, p.scalerank), zoom(p.max_label, 12)] : null;
}).filter(m => m && m[0]);

const out = path.resolve(__dirname, '..', 'public', 'earth', 'places.json');
fs.writeFileSync(out, JSON.stringify({ c: cities, a: admin, g: geo, p: peaks, m: marine }));
console.log(`城市 ${cities.length}，省州 ${admin.length}，地理 ${geo.length}，山峰 ${peaks.length}，海域 ${marine.length} → ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
