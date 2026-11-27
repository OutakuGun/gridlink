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
// 输出：{ c: 城市 [名, 经, 纬, 级别, 首都(0/1/2)], a: 省州, g: 山脉/沙漠/岛屿等 [.., 类型], p: 山峰 [.., 海拔], m: 海域 }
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
// 山脉、沙漠、高原……是多边形：取最大那块的面积中心
const geoPolys = load('ne_10m_geography_regions_polys.geojson').map(f => {
  const p = f.properties, c = centroid(f.geometry);
  return c ? [zh(p), r2(c[0]), r2(c[1]), zoom(p.MIN_LABEL, p.min_label, p.SCALERANK), kindOf(p.FEATURECLA || p.featurecla || '')] : null;
}).filter(g => g && g[0]);
const geo = [...geoPolys, ...geoPts];

// 山峰：[名, 经, 纬, 级别, 海拔米]
const peaks = load('ne_10m_geography_regions_elevation_points.geojson').map(f => {
  const p = f.properties, [lon, lat] = f.geometry.coordinates;
  return /mountain|pass|plateau/i.test(p.featurecla || '') && p.name_zh ? [String(p.name_zh), r2(lon), r2(lat), zoom(p.min_zoom, p.scalerank, 6), Math.round(p.elevation || 0)] : null;
}).filter(Boolean);

// 海域：多边形 → 取面积最大的那块外环的面积中心
function centroid(geom) {
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  let best = null, bestA = -1;
  for (const poly of polys) {
    const ring = poly[0]; let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
      a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
    }
    if (Math.abs(a) > bestA && a !== 0) { bestA = Math.abs(a); best = [cx / (3 * a), cy / (3 * a)]; }
  }
  return best;
}
const marine = load('ne_10m_geography_marine_polys.geojson').map(f => {
  const p = f.properties, c = centroid(f.geometry);
  return c ? [zh(p), r2(c[0]), r2(c[1]), zoom(p.min_label, p.scalerank)] : null;
}).filter(m => m && m[0]);

const out = path.resolve(__dirname, '..', 'public', 'earth', 'places.json');
fs.writeFileSync(out, JSON.stringify({ c: cities, a: admin, g: geo, p: peaks, m: marine }));
console.log(`城市 ${cities.length}，省州 ${admin.length}，地理 ${geo.length}，山峰 ${peaks.length}，海域 ${marine.length} → ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
