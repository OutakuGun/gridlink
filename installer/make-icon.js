'use strict';
// 生成 GridLink.ico（16～256 多尺寸，32 位 BMP），图案与网页 favicon 相同：双层六边形 + 终端提示符。
// 纯 Node，无依赖：node installer/make-icon.js <输出路径>
const fs = require('fs');
const path = require('path');

const OUT = process.argv[2] || path.join(__dirname, 'GridLink.ico');
const SIZES = [16, 24, 32, 48, 64, 128, 256];
const hexOuter = [[16, 2], [29, 9.5], [29, 22.5], [16, 30], [3, 22.5], [3, 9.5]];
const hexInner = [[16, 8], [23.5, 12.3], [23.5, 19.7], [16, 24], [8.5, 19.7], [8.5, 12.3]];

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function inPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const polyEdges = poly => poly.map((p, i) => [p, poly[(i + 1) % poly.length]]);
const nearEdges = (px, py, edges, w) => edges.some(([a, b]) => segDist(px, py, a[0], a[1], b[0], b[1]) <= w / 2);

function render(size) {
  const k = size / 32;
  const sw = w => Math.max(w, 1.15 / k); // 小图标上线条至少约 1 像素
  const layers = [
    { rgb: [255, 236, 244], a: 1, hit: (x, y) => { const r = 7; const cx = Math.min(Math.max(x, r), 32 - r), cy = Math.min(Math.max(y, r), 32 - r); return Math.hypot(x - cx, y - cy) <= r; } },
    { rgb: [255, 158, 199], a: .35, hit: (x, y) => inPoly(x, y, hexInner) },
    { rgb: [240, 96, 158], a: 1, hit: (x, y) => nearEdges(x, y, polyEdges(hexOuter), sw(1.9)) },
    { rgb: [169, 139, 255], a: 1, hit: (x, y) => nearEdges(x, y, polyEdges(hexInner), sw(1.3)) },
    { rgb: [90, 39, 71], a: 1, hit: (x, y) => nearEdges(x, y, [[[12, 13.5], [15, 16]], [[15, 16], [12, 18.5]], [[16.5, 19], [20.5, 19]]], sw(1.8)) },
  ];
  const N = 4, px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (const L of layers) {
      let cov = 0;
      for (let sy = 0; sy < N; sy++) for (let sx = 0; sx < N; sx++) {
        if (L.hit((x + (sx + .5) / N) / k, (y + (sy + .5) / N) / k)) cov++;
      }
      const la = L.a * cov / (N * N);
      if (!la) continue;
      const na = la + a * (1 - la);
      r = (L.rgb[0] * la + r * a * (1 - la)) / na; g = (L.rgb[1] * la + g * a * (1 - la)) / na; b = (L.rgb[2] * la + b * a * (1 - la)) / na; a = na;
    }
    const i = ((size - 1 - y) * size + x) * 4; // BMP 自下而上
    px[i] = Math.round(b); px[i + 1] = Math.round(g); px[i + 2] = Math.round(r); px[i + 3] = Math.round(a * 255);
  }
  const maskRow = Math.ceil(size / 32) * 4;
  const hdr = Buffer.alloc(40);
  hdr.writeUInt32LE(40, 0); hdr.writeInt32LE(size, 4); hdr.writeInt32LE(size * 2, 8);
  hdr.writeUInt16LE(1, 12); hdr.writeUInt16LE(32, 14); hdr.writeUInt32LE(px.length + maskRow * size, 20);
  return Buffer.concat([hdr, px, Buffer.alloc(maskRow * size)]);
}

const images = SIZES.map(render);
const head = Buffer.alloc(6 + 16 * SIZES.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(SIZES.length, 4);
let offset = head.length;
SIZES.forEach((s, i) => {
  const o = 6 + i * 16;
  head.writeUInt8(s >= 256 ? 0 : s, o); head.writeUInt8(s >= 256 ? 0 : s, o + 1);
  head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(images[i].length, o + 8); head.writeUInt32LE(offset, o + 12);
  offset += images[i].length;
});
fs.writeFileSync(OUT, Buffer.concat([head, ...images]));
console.log('icon written:', OUT);
