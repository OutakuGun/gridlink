// 拉近后的详细地名：区、镇、村、街区、街道、车站、景点、山峰、河湖（数据见 lib/labels.js，OpenStreetMap）。
//   · 看的地方离相机 150 公里以内时接管，自带的地名库（全球 7 千多个城市）此时隐藏，避免同一个地方出现两个名字；
//     这一带还没下载到数据（或离线没缓存）时不接管，继续用自带的
//   · 名字贴着地面放（自带的地名固定在 3000 米高，相机拉到比这还低时就跑到背后看不见了）
//   · 按重要程度一个个放，和已经放好的重叠就不放；越近显示得越细
// 挑选和排版是纯计算，Node 里可以 require 进来做测试。
(function (root) {
  'use strict';
  const ACTIVE_DIST = 1.5e5; // 米
  const MAX_SHOW = 90;       // 同时最多显示几个
  const KEEP = 70;           // 内存里最多留几块瓦片的地名

  // 类别 → pr 基础优先级（越小越先放）、max 离相机多远以内才显示（米）、px 字号、s 样式
  const KIND = {
    c: { pr: 0, max: 2.2e5, px: 15, s: 'city' },   // 城市
    a: { pr: 8, max: 1e5, px: 12, s: 'air' },      // 机场
    t: { pr: 10, max: 1.2e5, px: 13, s: 'town' },  // 镇
    s: { pr: 14, max: 5e4, px: 13, s: 'town' },    // 区
    i: { pr: 24, max: 8e4, px: 12, s: 'town' },    // 岛
    p: { pr: 18, max: 5e4, px: 11, s: 'peak' },    // 山峰
    S: { pr: 20, max: 1e4, px: 12, s: 'sta' },     // 车站
    q: { pr: 23, max: 9e3, px: 12, s: 'area' },    // 街区
    w: { pr: 25, max: 6e4, px: 12, s: 'water' },   // 湖
    v: { pr: 26, max: 3e4, px: 12, s: 'area' },    // 村
    h: { pr: 28, max: 1e4, px: 12, s: 'area' },    // 小村落
    r: { pr: 32, max: 4e4, px: 12, s: 'water' },   // 河
    R: { pr: 34, max: 2.4e4, px: 11, s: 'road' },  // 大路
    g: { pr: 42, max: 5e3, px: 11, s: 'park' },    // 公园
    o: { pr: 46, max: 3e3, px: 11, s: 'poi' },     // 景点、学校、医院
    d: { pr: 56, max: 2.2e3, px: 11, s: 'street' }, // 街道
  };
  const prio = (kind, rank) => KIND[kind].pr + Math.min(9, (rank || 0) * 0.35);
  // 大路再按等级收紧：高速 24 公里、国道 18、主干道 12、次干道 7 公里以内；运河（等级 8）8 公里以内
  const maxDist = (kind, rank) => (kind === 'R' ? [2.4e4, 1.8e4, 1.2e4, 7e3][Math.min(3, rank || 0)] : kind === 'r' && rank > 5 ? 8e3 : KIND[kind].max);

  const CIRC = 40075016;
  const tileX = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const tileY = (lat, z) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
  const lonOf = (x, z) => x / 2 ** z * 360 - 180;
  const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
  // 一块瓦片的边长大约是视距的一半：屏幕上横竖各两三块
  const zoomFor = (dist, lat) => Math.max(8, Math.min(14, Math.round(Math.log2(CIRC * Math.cos(lat * Math.PI / 180) / (dist * 0.5)))));
  // 以看的点为中心 5×5 块，从近到远
  function tilesAround(lon, lat, z) {
    const n = 2 ** z, fx = tileX(lon, z), fy = tileY(lat, z), cx = Math.floor(fx), cy = Math.floor(fy), out = [];
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const y = cy + dy; if (y < 0 || y >= n) continue;
      out.push({ z, x: ((cx + dx) % n + n) % n, y, d: Math.hypot(cx + dx + 0.5 - fx, y + 0.5 - fy) });
    }
    return out.sort((a, b) => a.d - b.d);
  }
  const textWidth = (text, px) => { let w = 0; for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? 1 : 0.58; return w * px; };

  // 排版：cands = [{ text, kind, rank, x, y, on }]（x / y 屏幕像素，on：现在正显示着）→ 选中的那些
  // 正显示着的稍微优先，镜头轻轻动一下时不会来回换。block：被界面挡住、不放地名的区域 [{ l, t, r, b }]
  function layout(cands, W, H, block = [], max = MAX_SHOW) {
    const list = cands.filter(c => c.x > -60 && c.y > -20 && c.x < W + 60 && c.y < H + 20)
      .map(c => ({ c, p: prio(c.kind, c.rank) - (c.on ? 3 : 0) })).sort((a, b) => a.p - b.p);
    const placed = [], names = new Map();
    for (const { c } of list) {
      if (placed.length >= max) break;
      const px = KIND[c.kind].px, w = textWidth(c.text, px) / 2 + 7, h = px / 2 + 6;
      if (block.some(b => c.x + w > b.l && c.x - w < b.r && c.y + h > b.t && c.y - h < b.b)) continue;
      const same = names.get(c.text); // 同一条路、同一条河在相邻瓦片里各有一个名字：离得近的只留一个
      if (same && same.some(s => Math.hypot(s.x - c.x, s.y - c.y) < 320)) continue;
      if (placed.some(b => Math.abs(b.x - c.x) < b.w + w && Math.abs(b.y - c.y) < b.h + h)) continue;
      placed.push({ c, x: c.x, y: c.y, w, h });
      if (same) same.push(c); else names.set(c.text, [c]);
    }
    return placed.map(b => b.c);
  }

  // ctx = { C, scene, camera, globe, font, groundAt(carto)→米, blocked()→[{l,t,r,b}], onActive(bool) }
  function create(ctx) {
    const { C, scene, camera, globe } = ctx;
    const css = (c, a = 1) => C.Color.fromCssColorString(c).withAlpha(a);
    const STYLE = {
      city: ['800', '#ffffff', '#000000', 4], town: ['700', '#eaf5ff', '#000000', 4], area: ['700', '#cfe3f5', '#000000', 3],
      sta: ['700', '#7df0ff', '#00131c', 4], air: ['700', '#cdb6ff', '#12082a', 4], peak: ['700', '#ffd9a8', '#2a1808', 3],
      water: ['italic 600', '#a6dcff', '#06233d', 3], road: ['600', '#ffe2a0', '#1f1500', 3], street: ['600', '#e3e9f0', '#0b0f14', 3],
      park: ['600', '#a8f0c6', '#05210f', 3], poi: ['600', '#f0d6ff', '#1a0a24', 3],
    };
    for (const k in STYLE) { const s = STYLE[k]; STYLE[k] = { w: s[0], fill: css(s[1]), out: css(s[2], 0.95), ow: s[3] }; }
    const labels = scene.primitives.add(new C.LabelCollection({ scene }));
    const tiles = new Map(); // z/x/y → { items | null, at, err }
    let show = true, active = false, shown = new Set(), busy = 0, queue = [];
    let timer = 0, dirty = true, groundVer = 1;
    const lastPos = new C.Cartesian3(), lastDir = new C.Cartesian3();

    const keyOf = t => `${t.z}/${t.x}/${t.y}`;
    const mark = () => { dirty = true; scene.requestRender(); };
    function setActive(on) { if (on === active) return; active = on; ctx.onActive(on); }
    function hideItem(it) { if (it.label) { labels.remove(it.label); it.label = null; } shown.delete(it); }
    function clear() { for (const it of [...shown]) hideItem(it); }

    /* ---- 下载：最多同时 4 块，离中心近的先下 ---- */
    function pump() {
      while (busy < 4 && queue.length) {
        const key = queue.shift();
        if (tiles.has(key)) continue;
        const rec = { items: null, err: 0, at: performance.now() };
        tiles.set(key, rec); busy++;
        fetch(`/tiles/labels/${key}.json`).then(r => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))).then(list => {
          rec.items = list.filter(a => KIND[a[1]]).map(([text, kind, lon, lat, rank]) => ({ text, kind, rank, carto: C.Cartographic.fromDegrees(lon, lat), pos: null, ver: 0, label: null }));
        }).catch(() => { rec.err = performance.now(); }).finally(() => { busy--; mark(); pump(); });
      }
    }
    function want(list) {
      const now = performance.now();
      queue = [];
      for (const t of list) {
        const key = keyOf(t), rec = tiles.get(key);
        if (rec && rec.err && now - rec.err > 30000) tiles.delete(key); // 失败的 30 秒后再试
        if (tiles.has(key)) tiles.get(key).at = now; else queue.push(key);
      }
      pump();
    }
    const ready = key => { const r = tiles.get(key); return r && r.items ? r : null; };
    // 这块还没下载好时，先用已经有的上级或下级瓦片顶着，放大缩小时地名不会整片消失
    function standIn(t, out) {
      for (let z = t.z - 1, s = 1; z >= 8 && s <= 4; z--, s++) { const k = `${z}/${t.x >> s}/${t.y >> s}`; if (ready(k)) { out.add(k); return; } }
      if (t.z < 14) for (let i = 0; i < 4; i++) { const k = `${t.z + 1}/${t.x * 2 + (i & 1)}/${t.y * 2 + (i >> 1)}`; if (ready(k)) out.add(k); }
    }
    function evict(used) {
      if (tiles.size <= KEEP) return;
      const old = [...tiles].filter(([k, r]) => !used.has(k) && (r.items || r.err)).sort((a, b) => a[1].at - b[1].at);
      for (const [k, r] of old) { if (tiles.size <= KEEP) break; if (r.items) r.items.forEach(hideItem); tiles.delete(k); }
    }

    /* ---- 每次镜头动了 / 数据到了：重新挑一遍 ---- */
    const win = new C.Cartesian2(), tmp = new C.Cartesian3(), tmpC = new C.Cartographic();
    function run() {
      dirty = false;
      C.Cartesian3.clone(camera.positionWC, lastPos); C.Cartesian3.clone(camera.directionWC, lastDir);
      const off = () => { if (shown.size) { clear(); scene.requestRender(); } setActive(false); };
      if (!show || camera.positionCartographic.height > ACTIVE_DIST * 1.2) { off(); return; }
      const W = scene.canvas.clientWidth, H = scene.canvas.clientHeight;
      if (!W || !H) return;
      win.x = W / 2; win.y = H / 2;
      const ray = camera.getPickRay(win);
      const hit = (ray && globe.pick(ray, scene, tmp)) || camera.pickEllipsoid(win, undefined, tmp);
      const at = hit ? C.Cartographic.fromCartesian(hit, undefined, tmpC) : C.Cartographic.clone(camera.positionCartographic, tmpC); // 中间是天空：按脚下算
      const dist = hit ? C.Cartesian3.distance(camera.positionWC, hit) : camera.positionCartographic.height;
      if (dist > ACTIVE_DIST) { off(); return; }
      const lon = C.Math.toDegrees(at.longitude), lat = C.Math.toDegrees(at.latitude), ground = hit ? Math.max(0, at.height) : 0;

      // 视野里的瓦片（按镜头的对角视角粗略判断）
      const z = zoomFor(dist, lat), size = CIRC * Math.cos(lat * Math.PI / 180) / 2 ** z;
      const half = Math.tan((camera.frustum.fov || 1.05) / 2), cone = Math.atan(Math.hypot(half, half * Math.min(W, H) / Math.max(W, H)));
      const need = tilesAround(lon, lat, z).filter(t => {
        const c = C.Cartesian3.fromDegrees(lonOf(t.x + 0.5, z), latOf(t.y + 0.5, z), ground, undefined, new C.Cartesian3());
        const v = C.Cartesian3.subtract(c, camera.positionWC, c), d = C.Cartesian3.magnitude(v), r = size * 0.75;
        return d <= r || Math.acos(Math.max(-1, Math.min(1, C.Cartesian3.dot(v, camera.directionWC) / d))) - Math.asin(r / d) < cone;
      });
      want(need);
      const use = new Set();
      for (const t of need) { const k = keyOf(t); if (ready(k)) use.add(k); else standIn(t, use); }
      evict(new Set([...use, ...need.map(keyOf)]));
      // 正中间这一带有数据了才接管；移动途中新瓦片还没到时维持原状，不来回切换
      if (!use.size) { if (!busy) off(); return; }

      const cands = [];
      for (const k of use) for (const it of ready(k).items) {
        if (!it.pos) it.pos = C.Cartesian3.fromRadians(it.carto.longitude, it.carto.latitude, ground + 5);
        if (C.Cartesian3.distance(it.pos, camera.positionWC) > maxDist(it.kind, it.rank)) continue;
        const p = C.SceneTransforms.worldToWindowCoordinates(scene, it.pos, win); // 在镜头背后时没有结果
        if (p) cands.push({ text: it.text, kind: it.kind, rank: it.rank, x: p.x, y: p.y, on: !!it.label, it });
      }
      const pick = new Set(layout(cands, W, H, ctx.blocked()).map(c => c.it));
      for (const it of [...shown]) if (!pick.has(it)) hideItem(it);
      for (const it of pick) {
        if (it.ver !== groundVer) { // 贴到地面上；地形还没加载好时先用画面中间的高度，加载好了再校正
          const g = ctx.groundAt(it.carto);
          if (g != null) { it.ver = groundVer; C.Cartesian3.fromRadians(it.carto.longitude, it.carto.latitude, g + 5, undefined, it.pos); if (it.label) it.label.position = it.pos; }
        }
        if (it.label) continue;
        const K = KIND[it.kind], s = STYLE[K.s];
        it.label = labels.add({
          position: it.pos, text: it.text, font: `${s.w} ${K.px}px ${ctx.font}`, fillColor: s.fill, outlineColor: s.out, outlineWidth: s.ow,
          style: C.LabelStyle.FILL_AND_OUTLINE, horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: C.VerticalOrigin.CENTER,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        shown.add(it);
      }
      setActive(true);
      scene.requestRender();
    }
    const kick = () => { if (!timer) timer = setTimeout(() => { timer = 0; try { run(); } catch (e) { console.error('地名', e); } }, 160); };
    // 只在镜头真的动了（或数据、地形有变化）时才重新排，画面不动时不花时间
    scene.postRender.addEventListener(() => {
      if (!dirty && C.Cartesian3.equalsEpsilon(camera.positionWC, lastPos, 0, 0.5) && C.Cartesian3.equalsEpsilon(camera.directionWC, lastDir, 0, 1e-4)) return;
      kick();
    });
    globe.tileLoadProgressEvent.addEventListener(n => { if (n === 0 && active) { groundVer++; mark(); } });
    addEventListener('resize', mark);

    return {
      setShow(on) { show = on; mark(); },
      setOnline() { for (const [k, r] of tiles) if (r.err) tiles.delete(k); mark(); },
      regroundAll() { groundVer++; mark(); }, // 地形放大倍数变了
      get active() { return active; },
      get count() { return shown.size; },
    };
  }

  const api = { create, layout, zoomFor, tilesAround, maxDist, KIND };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PlaceNames = api;
})(typeof window !== 'undefined' ? window : globalThis);
