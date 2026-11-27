'use strict';
// 生成地球用的国界线和中文国名（开发时运行一次，结果提交到 public/earth/）
//   node tools/build-geo.js <world-atlas 目录> <world-countries 目录> <topojson-client 目录>
// 数据来源：world-atlas（Natural Earth 1:50m，公有领域）、world-countries（ODbL，含中文名和中心点）
const fs = require('fs');
const path = require('path');
const [atlasDir, countriesDir, topoDir] = process.argv.slice(2);
if (!topoDir) { console.error('用法：node tools/build-geo.js <world-atlas> <world-countries> <topojson-client>'); process.exit(1); }
const topojson = require(path.resolve(topoDir, 'dist/topojson-client.js'));
const world = JSON.parse(fs.readFileSync(path.resolve(atlasDir, 'countries-50m.json'), 'utf8'));
const countries = JSON.parse(fs.readFileSync(path.resolve(countriesDir, 'countries.json'), 'utf8'));
const OUT = path.resolve(__dirname, '..', 'public', 'earth');
fs.mkdirSync(OUT, { recursive: true });

// 国界：只要国与国之间的边界线（海岸线卫星图上本来就看得到）
const mesh = topojson.mesh(world, world.objects.countries, (a, b) => a !== b);
// 每条线：[lon, lat, lon, lat, ...]，保留 2 位小数（约 1 km）
const lines = mesh.coordinates.map(line => line.flatMap(([lon, lat]) => [Math.round(lon * 100) / 100, Math.round(lat * 100) / 100])).filter(l => l.length >= 4);
fs.writeFileSync(path.join(OUT, 'borders.json'), JSON.stringify(lines));

// 国名：中文名 + 中心点 + 面积（面积用来决定缩放到多远时显示）
const labels = countries
  .filter(c => Array.isArray(c.latlng) && c.latlng.length === 2)
  .map(c => ({
    n: (c.translations && c.translations.zho && c.translations.zho.common) || c.name.common,
    en: c.name.common,
    lat: c.latlng[0],
    lon: c.latlng[1],
    a: Math.round(c.area || 0),
  }))
  .sort((x, y) => y.a - x.a);
fs.writeFileSync(path.join(OUT, 'labels.json'), JSON.stringify(labels));
console.log(`borders: ${lines.length} 条线，${(fs.statSync(path.join(OUT, 'borders.json')).size / 1024).toFixed(0)} KB`);
console.log(`labels: ${labels.length} 个国家/地区，${(fs.statSync(path.join(OUT, 'labels.json')).size / 1024).toFixed(0)} KB`);
