'use strict';
// 下载离线底图（开发时运行一次，结果提交到 public/earth/sat/）
//   node tools/fetch-tiles.js [最大层级，默认 4]
// 来源：Sentinel-2 cloudless 2016 by EOX IT Services GmbH（CC BY 4.0，可商用，需要署名）
//       https://s2maps.eu  · Contains modified Copernicus Sentinel data 2016 & 2017
const fs = require('fs');
const path = require('path');
const https = require('https');

const MAX = parseInt(process.argv[2], 10) || 4;
const OUT = path.resolve(__dirname, '..', 'public', 'earth', 'sat');
const url = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/${z}/${y}/${x}.jpg`;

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
      const file = path.join(OUT, String(z), String(x), `${y}.jpg`);
      if (fs.existsSync(file)) { done++; continue; }
      let buf = null;
      for (let i = 0; i < 3 && !buf; i++) { try { buf = await get(url(z, x, y)); } catch { await new Promise(r => setTimeout(r, 800)); } }
      if (!buf) { failed++; continue; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buf);
      done++; bytes += buf.length;
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  fs.writeFileSync(path.join(OUT, 'ATTRIBUTION.txt'), 'Sentinel-2 cloudless 2016 - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017), licensed under CC BY 4.0\n');
  console.log(`离线底图 0～${MAX} 级：完成 ${done}，失败 ${failed}，新下载 ${(bytes / 1048576).toFixed(1)} MB`);
  process.exit(failed ? 1 : 0);
})();
