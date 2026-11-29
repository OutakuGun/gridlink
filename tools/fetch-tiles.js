'use strict';
// 下载离线底图（开发时运行一次，结果提交到 public/earth/）
//   node tools/fetch-tiles.js [最大层级] [sat|night]
//   sat   卫星图，默认 0～5 级 → public/earth/sat
//         Sentinel-2 cloudless 2023 by EOX IT Services GmbH（CC BY-NC-SA 4.0，仅限非商业使用，需要署名）
//         （2016 版是 CC BY 4.0 可商用，但近岸有灰色光环、白色缺块和云，海峡会被连成“陆地”）
//   night 夜景城市灯光，默认 0～3 级 → public/earth/night
//         NASA VIIRS Black Marble 2016（NASA Earth Observatory / GIBS，公有领域）
const fs = require('fs');
const path = require('path');
const https = require('https');

const KIND = process.argv[3] || 'sat';
const SRC = {
  sat: { max: 5, ext: 'jpg', url: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2023_3857/default/g/${z}/${y}/${x}.jpg`,
    attribution: 'Sentinel-2 cloudless 2023 - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2023), licensed under CC BY-NC-SA 4.0 (non-commercial use only)\n' },
  night: { max: 3, ext: 'png', url: (z, x, y) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png`,
    attribution: 'VIIRS Black Marble 2016 - NASA Earth Observatory / NASA GIBS (public domain)\n' },
}[KIND];
if (!SRC) { console.error('来源只能是 sat 或 night'); process.exit(1); }
const MAX = parseInt(process.argv[2], 10) || SRC.max;
const OUT = path.resolve(__dirname, '..', 'public', 'earth', KIND);

function get(u) {
  return new Promise((resolve, reject) => {
    https.get(u, { headers: { 'User-Agent': 'GRIDLINK-offline-basemap/1.0' }, timeout: 30000 }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode)); return; }
      const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject).on('timeout', function () { this.destroy(new Error('timeout')); });
  });
}

(async () => {
  const jobs = [];
  for (let z = 0; z <= MAX; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) jobs.push([z, x, y]);
  let done = 0, bytes = 0, failed = 0;
  const worker = async () => {
    while (jobs.length) {
      const [z, x, y] = jobs.shift();
      const file = path.join(OUT, String(z), String(x), `${y}.${SRC.ext}`);
      if (fs.existsSync(file)) { done++; continue; }
      let buf = null;
      for (let i = 0; i < 3 && !buf; i++) { try { buf = await get(SRC.url(z, x, y)); } catch { await new Promise(r => setTimeout(r, 800)); } }
      if (!buf) { failed++; continue; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      done++; bytes += buf.length;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'ATTRIBUTION.txt'), SRC.attribution);
  console.log(`${KIND} 离线瓦片 0～${MAX} 级：完成 ${done}，失败 ${failed}，新下载 ${(bytes / 1048576).toFixed(1)} MB`);
  process.exit(failed ? 1 : 0);
})();
