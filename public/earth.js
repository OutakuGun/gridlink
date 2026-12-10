// 真实地球（CesiumJS，本地文件，不用 Cesium ion）
//   底图：/tiles/sat/…（离线底图 0～5 级 → 本地缓存 → 联网下载高清）
//   地形：/tiles/dem/…（联网时，AWS Terrain Tiles，放大 1.6 倍更显山势）
//   国界 + 中文国名：/earth/borders.json、/earth/labels.json
// 对外接口与旧版 globe.js 相同：setData / focus / toggleSpin / spinning / onSelect，另有 zoom / home / setOnline
(function () {
  'use strict';
  const COL = { live: '#2ee6b6', connecting: '#ffd27a', ok: '#5cf2ff', down: '#ff4d6a', via: '#7fa6ff', unknown: '#7fa6ff', private: '#7fa6ff', me: '#ffffff' };
  const RANK = { unknown: 0, via: 1, down: 2, ok: 3, connecting: 4, live: 5 };
  const FONT = '"Nunito","Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif';
  const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

  window.Globe = function (container, opts = {}) {
    const C = window.Cesium;
    const api = { onSelect: null };
    const noop = () => {};
    const stub = Object.assign(api, { setData: noop, focus: noop, toggleSpin: () => false, spinning: () => false, zoom: noop, home: noop, setOnline: noop, setPlaces: noop, rotateBy: noop, reframe: noop, zoomAt: noop, searchLocal: () => [], flyToPlace: noop, clearPlace: noop, viewCenter: () => null });
    if (!C) { container.innerHTML = '<div class="globe-fail">地球引擎没有加载成功（vendor/cesium 缺失）</div>'; return stub; }
    const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let online = opts.online !== false;
    const color = (css, a = 1) => C.Color.fromCssColorString(css).withAlpha(a);

    /* ---------- 底图 + 地形 ---------- */
    const satProvider = on => new C.UrlTemplateImageryProvider({
      url: '/tiles/sat/{z}/{x}/{y}.jpg', tilingScheme: new C.WebMercatorTilingScheme(), maximumLevel: on ? 16 : 5,
      credit: new C.Credit('卫星图 Sentinel-2 cloudless 2023 © EOX IT Services（CC BY-NC-SA 4.0），含修改后的 Copernicus Sentinel 2023 数据'),
    });
    const satLayer = on => new C.ImageryLayer(satProvider(on), { brightness: 1.08, saturation: 1.15, contrast: 1.05, nightAlpha: 0.0 }); // 白天的卫星图：夜晚那一侧不显示
    // 月光卫星图：同一套卫星瓦片（和白天图层同一批网址，浏览器有缓存，不会重复下载），只在夜晚那一侧显示。
    //   夜面会被光照统一压到 30%，这里调亮、降低饱和度，看起来像月光下的山川和城市。
    //   一直开着（离得远时被夜景底色盖住）：以前只在拉近时才打开，手里没有低一级的瓦片可以先垫着，
    //   高清瓦片下载完之前（或下载失败时）就露出地球的黑色底色，夜里拉近会出现大块黑色
    const moonLayer = on => new C.ImageryLayer(satProvider(on), { dayAlpha: 0.0, nightAlpha: 1.0, brightness: 2.3, saturation: 0.6, contrast: 1.2 });
    // 夜景：城市灯光（NASA Black Marble 2016，最高 8 级 ≈ 500 米一个像素），只在夜晚那一侧显示
    // 逐像素加工 NASA 夜景图（原图：灯光偏暖 R>B，陆地 / 海洋 / 冰雪偏蓝 B>R），拆成两张图、两个图层：
    //   ① 底色（不透明）：月光下的大地，亮度压到统一的很暗范围（不同层级的瓦片亮度不一样，不压会拼出明暗色块；冰雪也不会发亮）
    //      拉近时这一层逐渐变透明，露出下面的月光卫星图（NASA 夜景放大后只剩一片糊，看不到山和城市）
    //   ② 灯光（透明底）：只挑“偏暖且够亮”的像素，做成金色大光晕 + 内光晕 + 暖白灯芯
    //      层级越高（放得越大）光晕越小，城市灯光不会糊成一大团
    function processNight(img, level) {
      const w = img.width, h = img.height, c = document.createElement('canvas');
      c.width = w; c.height = h;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, w, h);
      const lc = document.createElement('canvas'); lc.width = w; lc.height = h;
      let src;
      try { src = g.getImageData(0, 0, w, h); } catch { return { base: c, lights: lc }; }
      const d = src.data, lit = g.createImageData(w, h), L = lit.data;
      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], gr = d[i + 1], bl = d[i + 2], l = (r + gr + bl) / 3;
        // 灯光 = 偏暖 或 亮到发白：高层级瓦片里大城市中心亮到饱和，是纯白（R≈B），只认暖色会把市中心漏掉，
        // 结果城区一片黑、周围昏黄的郊区反而亮（像负片）。冰雪在原图里偏蓝、远没这么亮，不会被当成灯光
        const warm = Math.max(Math.min(1, Math.max(0, (r - bl - 4) / 22)), Math.min(1, Math.max(0, (Math.min(r, gr, bl) - 165) / 50)));
        const k = warm * Math.min(1, Math.max(0, (l - 38) / 160));        // 灯光强度 0~1
        const base = l > 0 ? (26 * (1 - Math.exp(-l / 26))) / l * (1 - k) : 0; // 底色压缩系数
        d[i] = r * base; d[i + 1] = gr * base; d[i + 2] = bl * base * 1.1;
        L[i] = 255; L[i + 1] = 190; L[i + 2] = 96; L[i + 3] = 255 * k;  // 透明底，灯光的不透明度 = 强度
      }
      g.putImageData(src, 0, 0);
      const raw = document.createElement('canvas'); raw.width = w; raw.height = h;
      raw.getContext('2d').putImageData(lit, 0, 0);
      const lg = lc.getContext('2d');
      // 7 级以上是拉得很近时用的：一个灯光像素约 1 公里，三层光晕叠满会变成发白的大方块、盖住城市。
      // 这里只画一层轻微柔化的暖橙色半透明“灯光染色”，下面月光卫星图里的街区、河流能透出来
      if (level >= 7) {
        const tint = document.createElement('canvas'); tint.width = w; tint.height = h;
        const tg = tint.getContext('2d'); tg.drawImage(raw, 0, 0);
        tg.globalCompositeOperation = 'source-in'; tg.fillStyle = 'rgb(255,168,70)'; tg.fillRect(0, 0, w, h);
        lg.globalAlpha = 0.8; lg.filter = 'blur(1.2px)'; lg.drawImage(tint, 0, 0); lg.filter = 'none'; lg.globalAlpha = 1;
        return { base: c, lights: lc };
      }
      // 层级越高（放得越大）光晕半径越小、越淡
      const big = level <= 5 ? 5 : 3.5;     // 光晕半径（瓦片像素）
      const gb = level <= 5 ? 1 : 0.7;      // 光晕亮度
      lg.globalCompositeOperation = 'lighter';
      lg.filter = `blur(${big}px) brightness(${1.6 * gb})`; lg.drawImage(raw, 0, 0);       // 大光晕：城市群连成一片
      lg.filter = `blur(${big * 0.3}px) brightness(${1.3 * gb})`; lg.drawImage(raw, 0, 0); // 内光晕
      lg.filter = 'none'; lg.drawImage(raw, 0, 0);                                   // 灯芯（三层叠加后中心接近暖白）
      return { base: c, lights: lc };
    }
    // 两个图层（底色、灯光）共用同一次下载和加工：谁先要这块瓦片谁去取，另一个直接拿结果
    // 注意方向：Cesium 拿到的是解码时已经上下翻转好的 ImageBitmap（WebGL 上传 ImageBitmap 时不再翻转）。
    // 加工后的画布如果直接交回去，Cesium 会按普通图片再翻一次 → 每块瓦片上下颠倒，灯光错位、拼出空白。
    // 所以加工完再转回同样方向的 ImageBitmap（不预乘透明度，和 Cesium 自己解码的一致），和原图走完全一样的路径。
    function nightProviders(on) {
      const mk = () => new C.UrlTemplateImageryProvider({
        url: '/tiles/night/{z}/{x}/{y}.png', tilingScheme: new C.WebMercatorTilingScheme(), maximumLevel: on ? 8 : 3,
        credit: new C.Credit('夜景 NASA VIIRS Black Marble 2016（公有领域）'),
      });
      const base = mk(), lights = mk(), fetchRaw = base.requestImage.bind(base), cache = new Map();
      const get = (x, y, level, request, which) => {
        const key = level + '/' + x + '/' + y;
        let e = cache.get(key);
        if (!e) {
          const r = fetchRaw(x, y, level, request);
          if (!r) return undefined; // 请求太多被限流：Cesium 稍后会再要
          e = {
            left: 2,
            p: Promise.resolve(r).then(img => {
              if (!img) return null;
              const o = processNight(img, level);
              if (!(typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap && window.createImageBitmap)) return o;
              return Promise.all([createImageBitmap(o.base), createImageBitmap(o.lights, { premultiplyAlpha: 'none' })]).then(([b, l]) => ({ base: b, lights: l }));
            }),
          };
          cache.set(key, e);
          // 只是让“底色 / 灯光”两个图层共用同一次加工，两边都取走就删；被取消、只取了一边的最多留 64 个（以前 300 个 × 两张图）
          if (cache.size > 64) cache.delete(cache.keys().next().value);
        }
        if (--e.left <= 0) cache.delete(key);
        return e.p.then(o => o && o[which]);
      };
      base.requestImage = (x, y, level, request) => get(x, y, level, request, 'base');
      lights.requestImage = (x, y, level, request) => get(x, y, level, request, 'lights');
      return { base, lights };
    }
    // 夜面会被光照压到 30%（×0.3），夜景两层 ×3.3 补回到原亮度
    function addNightLayers(on) {
      const p = nightProviders(on);
      // （imageryLayers.add 没有返回值，所以先建好图层再加进去）
      L.moon = moonLayer(on);
      L.nightBase = new C.ImageryLayer(p.base, { dayAlpha: 0.0, nightAlpha: 1.0, brightness: 3.3 });
      L.lights = new C.ImageryLayer(p.lights, { dayAlpha: 0.0, nightAlpha: 1.0, brightness: 3.3 });
      [L.moon, L.nightBase, L.lights].forEach(l => viewer.imageryLayers.add(l));
    }
    const L = {};

    /* ---------- 拉近后的高清图层（只在联网时） ----------
       Sentinel-2 最细 10 米一个像素，看不清楼；拉近到地形第 HI_MIN 级以上时叠上 Esri 高清航拍（城市里约 0.3～0.6 米）。
       夜里没有楼栋级别的真实夜景照片，所以用同一张航拍图合成：屋顶、马路、桥这类灰色 / 亮色的人造表面发出暖光，
       植被和水面保持黑暗；哪里亮、亮多少由 NASA 夜景决定（市中心亮、郊区暗、荒野不亮）。
       灯光落在楼和路上，而不是一层飘在空中的黄雾。 */
    // 白天：以前“地形第 12 级以上的地块才叠航拍”，斜着看或刚拉近时，相邻地块一块是航拍（Esri，偏黄、清晰）、
    //   一块是 Sentinel（偏绿、模糊），拼出一块块颜色不同的补丁。现在联网时白天从全球到街道全部用 Esri 高清航拍，
    //   画面里只有一种图源；Sentinel 留在下面垫底（高清还没下载完或离线时看到的是它，不会露黑）。
    //   夜里的合成灯光要用 NASA 8 级数据、逐像素加工很费 CPU，仍从第 12 级开始
    const HI_MIN = 12, HI_MAX = 19; // 19 级约 0.3 米一个像素（没有这一级的地方自动用 18 级放大）
    const hiProvider = (minLevel = HI_MIN - 1) => {
      const p = new C.UrlTemplateImageryProvider({
        url: '/tiles/hi/{z}/{x}/{y}.jpg', tilingScheme: new C.WebMercatorTilingScheme(), minimumLevel: minLevel, maximumLevel: HI_MAX,
        credit: new C.Credit('高清航拍 Esri World Imagery（Esri、Maxar、Earthstar Geographics 及 GIS 用户社区）'),
      });
      p.errorEvent.addEventListener(() => {}); // 没有数据的地方后台返回 404，地球自动用上一级的图放大来填；不在控制台刷错误
      return p;
    };
    // NASA 夜景 8 级瓦片 → 每个像素的灯光强度 0～1（自己下载解码，地理方向：第 0 行在北边）
    const nasaCache = new Map();
    function nasaK(x8, y8) {
      const key = x8 + '/' + y8;
      if (!nasaCache.has(key)) {
        nasaCache.set(key, fetch(`/tiles/night/8/${x8}/${y8}.png`).then(r => (r.ok ? r.blob() : null)).then(b => b && createImageBitmap(b)).then(bmp => {
          if (!bmp) return null;
          const c = document.createElement('canvas'); c.width = c.height = 256;
          const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0, 256, 256); if (bmp.close) bmp.close();
          const d = g.getImageData(0, 0, 256, 256).data, k = new Float32Array(256 * 256);
          for (let i = 0, p = 0; p < k.length; i += 4, p++) {
            const r = d[i], gr = d[i + 1], bl = d[i + 2], l = (r + gr + bl) / 3;
            const warm = Math.max(Math.min(1, Math.max(0, (r - bl - 4) / 22)), Math.min(1, Math.max(0, (Math.min(r, gr, bl) - 165) / 50)));
            k[p] = warm * Math.min(1, Math.max(0, (l - 30) / 150));
          }
          return k;
        }).catch(() => null));
        if (nasaCache.size > 48) nasaCache.delete(nasaCache.keys().next().value);
      }
      return nasaCache.get(key);
    }
    const hash2 = (a, b) => { let h = Math.imul(a, 374761393) + Math.imul(b, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
    const cl = v => (v < 0 ? 0 : v > 1 ? 1 : v);
    // img：Cesium 解码好的航拍瓦片；flipped：Cesium 自己解码的 ImageBitmap 已经上下翻转（第 0 行在南边）
    function nightCity(img, x, y, level, flipped, k) {
      const w = 256, c = document.createElement('canvas'); c.width = c.height = w;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, w, w);
      let src; try { src = g.getImageData(0, 0, w, w); } catch { return c; }
      const d = src.data, lit = g.createImageData(w, w), Ld = lit.data;
      const n = 1 << (level - 8), ox = (x % n) * 256, oy = (y % n) * 256;
      for (let j = 0; j < w; j++) {
        const gy = flipped ? w - 1 - j : j;                       // 地理方向的行号
        const v = Math.min(255, Math.max(0, (oy + gy + 0.5) / n - 0.5)), v0 = Math.floor(v), v1 = Math.min(255, v0 + 1), fv = v - v0;
        for (let i = 0; i < w; i++) {
          const p = (j * w + i) * 4, r = d[p], gr = d[p + 1], bl = d[p + 2];
          // NASA 灯光强度（双线性插值：放大后是平滑过渡，不是 500 米的方块）
          let N = 0;
          if (k) {
            const u = Math.min(255, Math.max(0, (ox + i + 0.5) / n - 0.5)), u0 = Math.floor(u), u1 = Math.min(255, u0 + 1), fu = u - u0;
            N = (k[v0 * 256 + u0] * (1 - fu) + k[v0 * 256 + u1] * fu) * (1 - fv) + (k[v1 * 256 + u0] * (1 - fu) + k[v1 * 256 + u1] * fu) * fv;
          }
          const lum = 0.299 * r + 0.587 * gr + 0.114 * bl, mx = Math.max(r, gr, bl), sat = mx ? (mx - Math.min(r, gr, bl)) / mx : 0;
          const veg = cl((gr - Math.max(r, bl)) / 14);                // 偏绿 = 植被
          const water = cl((bl - r - 6) / 20) * cl((120 - lum) / 50); // 偏蓝又暗 = 水
          // 俯视的城市夜景：街道是一条条橙色路灯光带，楼顶大多偏暗、零星亮着窗户和灯，每栋楼亮度不同
          const gray = cl(1.2 - sat * 2.4) * (1 - veg) * (1 - water);  // 灰色的人造表面
          // 中性灰（红蓝接近、饱和度很低）：柏油路、水泥、阴影。冬天的树林和土地偏褐色，不算（不然整座山都亮着橙光）
          const neutral = cl(1 - Math.abs(r - bl) / 16) * cl(1.25 - sat * 4.5);
          const roof = cl((lum - 70) / 90) * gray * (0.4 + 0.6 * neutral); // 亮的：屋顶、广场
          const street = cl((lum - 12) / 25) * cl((95 - lum) / 35) * gray * neutral; // 暗灰的：马路、楼间（多在阴影里）
          const city = cl(N * 1.8);
          const gx = x * 256 + i, gyy = y * 256 + gy;
          const block = 0.35 + 0.9 * hash2(gx >> 3, gyy >> 3);           // 每栋楼（约 8 像素一块）亮度不同
          const spark = hash2(gx, gyy) > 0.994 - city * 0.014 ? 1 : 0;    // 窗户、路灯：越繁华越多
          const lRoof = cl(roof * city * 0.5 * block + spark * (roof + street * 0.6) * city * 1.6);
          const lStreet = cl(street * city * 1.05);
          const li = cl(lRoof + lStreet);
          // 灯光颜色：屋顶 / 灯点暖白，街道钠灯橙
          const sw = li > 0 ? lStreet / li : 0;
          const lr = 255, lg = 222 * (1 - sw) + 150 * sw, lb = 170 * (1 - sw) + 62 * sw;
          // 月光下的底色：降低饱和度、偏蓝。没灯的郊野和月光图层一样亮（看得清山），越繁华底色越暗（灯光更突出）
          const mf = 0.6 - 0.48 * city, dr = lum + (r - lum) * 0.6, dg = lum + (gr - lum) * 0.6, db = lum + (bl - lum) * 0.6;
          const br = dr * mf * 0.9, bg = dg * mf, bb = db * mf * 1.25 + 4;
          d[p] = br + (lr - br) * li; d[p + 1] = bg + (lg - bg) * li; d[p + 2] = bb + (lb - bb) * li;
          Ld[p] = lr; Ld[p + 1] = lg; Ld[p + 2] = lb; Ld[p + 3] = 255 * li;
        }
      }
      g.putImageData(src, 0, 0);
      // 贴着建筑的小光晕（半径很小，不是一层雾）
      const lc = document.createElement('canvas'); lc.width = lc.height = w;
      lc.getContext('2d').putImageData(lit, 0, 0);
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = 0.55; g.filter = 'blur(2.5px)'; g.drawImage(lc, 0, 0);
      g.globalAlpha = 1; g.filter = 'none'; g.globalCompositeOperation = 'source-over';
      return c;
    }
    function nightCityProvider() {
      const p = hiProvider(), orig = p.requestImage.bind(p);
      p.requestImage = (x, y, level, request) => {
        const r = orig(x, y, level, request);
        if (!r) return r;
        const kp = level >= 8 ? nasaK(x >> (level - 8), y >> (level - 8)) : Promise.resolve(null);
        return Promise.all([r, kp]).then(([img, k]) => {
          if (!img) return img;
          const isBmp = typeof ImageBitmap !== 'undefined' && img instanceof ImageBitmap;
          const c = nightCity(img, x, y, level, isBmp, k);
          return isBmp && window.createImageBitmap ? createImageBitmap(c) : c;
        });
      };
      return p;
    }
    function addHiLayers(on) {
      if (!on) { L.hiDay = L.hiNight = null; return; } // 切到离线时旧图层已被 removeAll 销毁
      L.hiDay = new C.ImageryLayer(hiProvider(1), { nightAlpha: 0.0, brightness: 1.05, saturation: 1.1 });
      L.hiNight = new C.ImageryLayer(nightCityProvider(), { dayAlpha: 0.0, nightAlpha: 1.0, minimumTerrainLevel: HI_MIN, brightness: 3.3 }); // 夜面 ×0.3，补回原亮度
      viewer.imageryLayers.add(L.hiDay); viewer.imageryLayers.add(L.hiNight);
    }
    const W = 65, zeros = new Float32Array(W * W);
    const dcv = document.createElement('canvas'); dcv.width = dcv.height = 256;
    const dctx = dcv.getContext('2d', { willReadFrequently: true });
    // 解码一块高程瓦片（Terrarium 编码）→ 256×256 高度（米），最近用过的留在内存里
    const demCache = new Map();
    const pixelsOf = url => fetch(url).then(r => (r.ok ? r.blob() : null)).then(b => b && createImageBitmap(b)).then(bmp => {
      if (!bmp) return null;
      dctx.drawImage(bmp, 0, 0, 256, 256); if (bmp.close) bmp.close();
      return dctx.getImageData(0, 0, 256, 256).data;
    }).catch(() => null);
    // 瓦片中心在不在日本（大致范围）：在的话用国土地理院的裸地高程
    const inJapan = (level, x, y) => {
      const n = 2 ** level, lon = (x + 0.5) / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / n))) * 180 / Math.PI;
      return lon > 122.9 && lon < 154 && lat > 20.4 && lat < 45.6;
    };
    // AWS 的高程（SRTM 等）在城市里把楼房也算成了地面：川崎站一带实际只有 2～4 米高，AWS 里却有一个个几十米的“小山包”，
    // 平面的航拍图贴在这些斜坡上，房子就扭曲了。日本范围内改用国土地理院的裸地高程（不含楼和树），缺数据的地方用 AWS 补
    function demTile(level, x, y) {
      const key = level + '/' + x + '/' + y;
      if (!demCache.has(key)) {
        const jp = level >= 9 && inJapan(level, x, y);
        demCache.set(key, Promise.all([pixelsOf(`/tiles/dem/${level}/${x}/${y}.png`), jp ? pixelsOf(`/tiles/gsi/${level}/${x}/${y}.png`) : null]).then(([d, g]) => {
          if (!d && !g) return null;
          const hs = new Float32Array(256 * 256);
          for (let i = 0, p = 0; p < hs.length; i += 4, p++) {
            let h = d ? d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768 : 0;
            if (g) { // 国土地理院：高度 × 100 存成 24 位整数；(128,0,0) 表示没有数据
              const v = g[i] * 65536 + g[i + 1] * 256 + g[i + 2];
              if (v !== 8388608) h = (v < 8388608 ? v : v - 16777216) * 0.01;
            }
            hs[p] = h > 0 ? h : 0;
          }
          return hs;
        }));
        if (demCache.size > 64) demCache.delete(demCache.keys().next().value);
      }
      return demCache.get(key);
    }
    // 高程数据最细 15 级；更细的地形块从 15 级那块里截一小片插值出来（以前直接返回 0，放到最大时山会被压平）
    async function loadDem(x, y, level) {
      if (!online || level < 4) return zeros; // 低层级看不出起伏，省请求
      const L15 = Math.min(level, 15), sh = level - L15, n = 1 << sh;
      const hs = await demTile(L15, x >> sh, y >> sh);
      if (!hs) return zeros;
      const ox = (x % n) * 255 / n, oy = (y % n) * 255 / n, span = 255 / n, out = new Float32Array(W * W);
      for (let j = 0; j < W; j++) {
        const py = oy + j * span / (W - 1), y0 = Math.floor(py), y1 = Math.min(255, y0 + 1), fy = py - y0;
        for (let i = 0; i < W; i++) {
          const px = ox + i * span / (W - 1), x0 = Math.floor(px), x1 = Math.min(255, x0 + 1), fx = px - x0;
          out[j * W + i] = (hs[y0 * 256 + x0] * (1 - fx) + hs[y0 * 256 + x1] * fx) * (1 - fy) + (hs[y1 * 256 + x0] * (1 - fx) + hs[y1 * 256 + x1] * fx) * fy;
        }
      }
      return out;
    }
    const terrain = on => (on ? new C.CustomHeightmapTerrainProvider({
      width: W, height: W, tilingScheme: new C.WebMercatorTilingScheme(), callback: loadDem,
      credit: new C.Credit('地形 AWS Terrain Tiles（Mapzen 开放数据：SRTM、GMTED、ETOPO1 等）；日本：国土地理院 数値標高モデル'),
    }) : new C.EllipsoidTerrainProvider());

    const credits = document.createElement('div'); credits.className = 'credits';
    (document.getElementById('netmap') || container.parentElement).appendChild(credits);
    let viewer;
    try {
      viewer = new C.Viewer(container, {
        baseLayer: satLayer(online), terrainProvider: terrain(online),
        animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
        navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, vrButton: false,
        creditContainer: credits, requestRenderMode: true,
        skyBox: false, // 不要天空盒（连带太阳、月亮也不建）：背景是页面自己的星空，以前建了再隐藏
        useBrowserRecommendedResolution: false, // 按屏幕真实像素渲染：Windows 开了 125% / 150% 缩放时不再被拉糊
        // 省电三件套（以前和上一行的注释写在同一行，被注释掉了：地球每一帧都在重画、不限帧率、4 倍抗锯齿，显卡一直满载）
        maximumRenderTimeChange: 30, targetFrameRate: 30, msaaSamples: 2,
        contextOptions: { webgl: { alpha: true, powerPreference: 'high-performance' } }, // 透明：和终端共用同一片星空
      });
    } catch (e) {
      container.innerHTML = '<div class="globe-fail">这台电脑的浏览器不支持 WebGL，地球显示不了（终端照常可用）</div>';
      console.error(e);
      return stub;
    }
    const scene = viewer.scene, camera = viewer.camera, globe = scene.globe;
    scene.backgroundColor = C.Color.TRANSPARENT;
    addNightLayers(online);
    addHiLayers(online);
    // 实时昼夜：按电脑当前时间算太阳位置；拉近看时也保持昼夜（不让光照在近处自动关掉）
    viewer.clock.clockStep = C.ClockStep.SYSTEM_CLOCK;
    viewer.clock.shouldAnimate = true;
    globe.enableLighting = true;
    globe.dynamicAtmosphereLighting = true;
    globe.dynamicAtmosphereLightingFromSun = true;
    globe.lightingFadeOutDistance = 1; globe.lightingFadeInDistance = 2;
    // 地面大气的两个距离（Cesium 源码确认过）：
    //   · 相机距离 > nightFadeOutDistance 时散射逐像素计算，否则按瓦片顶点计算
    //     （按顶点算时大瓦片跨过晨昏线，白天的亮蓝会被插值到夜面，拼成淡蓝色方块）→ 设成 1 米，永远逐像素
    //   · 夜面“已照亮”程度 = clamp((距离 - InDistance) / (OutDistance - InDistance), 0.05, 1)
    //     （为 0.05 时夜面地表 95% 被暗色大气替换，城市灯光就看不见了）→ InDistance 设成 0.5，结果永远是 1，灯光完整保留
    globe.nightFadeOutDistance = 1; globe.nightFadeInDistance = 0.5;
    scene.verticalExaggeration = 1.6; // 远看时山势放大 1.6 倍；拉近后逐渐回到真实高度（见下面的 preUpdate）
    globe.baseColor = color('#03070f');
    globe.showGroundAtmosphere = true; // 白天一侧的蓝色大气感
    globe.atmosphereHueShift = 0; globe.atmosphereSaturationShift = 0.05;
    if (scene.skyAtmosphere) { scene.skyAtmosphere.hueShift = 0; scene.skyAtmosphere.saturationShift = 0.1; scene.skyAtmosphere.brightnessShift = 0; } // 自然的蓝色大气
    globe.depthTestAgainstTerrain = false;
    // 屏幕外的瓦片留多少块（每块瓦片要叠 4～6 个图层的贴图，都占显存）。Cesium 默认 100；
    // 以前设 250，转一圈后显存一直不放。转回来时瓦片从硬盘缓存重新读，很快
    globe.tileCacheSize = 100;
    globe.maximumScreenSpaceError = 2; // 越小越清晰（加载更高一级的瓦片），2 是清晰和流畅之间的折中
    globe.preloadSiblings = false;
    scene.fog.enabled = true;
    scene.screenSpaceCameraController.minimumZoomDistance = 200; // 能拉到离地 200 米，看清单栋房子
    // 360 度自由旋转：不把相机锁在南北轴上，上下拖动可以越过两极一直翻转（点 ⌂ 回到北方朝上的全貌）
    camera.constrainedAxis = undefined;
    scene.screenSpaceCameraController.inertiaSpin = 0.93;
    scene.screenSpaceCameraController.maximumZoomDistance = 6e7; // 实际上限由 refit() 按地图区大小设置
    // 地球画布铺满整个屏幕（所有信息浮在它上面）。默认让地球完整地落在中间的地图区：
    //   相机高度按屏幕大小算，地球落在屏幕正中间（北方朝上）。
    const R_EARTH = 6378137;
    const region = document.getElementById('netmap'), centerEl = document.getElementById('center');
    function frame() {
      const cr = scene.canvas.getBoundingClientRect(), Wd = cr.width, H = cr.height;
      const fov = camera.frustum.fov || Math.PI / 3, a = Wd / Math.max(1, H);
      const fovy = a >= 1 ? 2 * Math.atan(Math.tan(fov / 2) / a) : fov;
      const f = (H / 2) / Math.tan(fovy / 2);                         // 像素焦距
      // 地球永远在整个屏幕的正中间（左边终端、右边列表是透明的，地球从它们背后透出来）
      return { Wd, H, f, mapW: Wd, mapH: H, cx: Wd / 2, cy: H / 2 };
    }
    function fitHeight() {
      const { Wd, H, f, mapW, mapH } = frame();
      if (!Wd || !H) return 2.4e7;
      const r = 0.78 * Math.min(mapH / 2, mapW / 2);                    // 地球在屏幕上的半径（像素），上下留一圈看得到大气
      return R_EARTH / Math.sin(Math.atan(r / f)) - R_EARTH;
    }
    // 从 camPos 看向 target，并让 target 显示在 frame() 给的中心点（现在就是屏幕中心）
    const rotV = (v, axis, ang) => C.Matrix3.multiplyByVector(C.Matrix3.fromQuaternion(C.Quaternion.fromAxisAngle(axis, -ang)), v, new C.Cartesian3());
    function aim(camPos, target) {
      const { Wd, H, f, cx, cy } = frame();
      let dir = C.Cartesian3.normalize(C.Cartesian3.subtract(target, camPos, new C.Cartesian3()), new C.Cartesian3());
      let ref = C.Ellipsoid.WGS84.geodeticSurfaceNormal(camPos, new C.Cartesian3());
      if (Math.abs(C.Cartesian3.dot(dir, ref)) > 0.995) { // 垂直往下看时，用正北当“上”
        const enu = C.Transforms.eastNorthUpToFixedFrame(camPos);
        ref = C.Cartesian3.fromCartesian4(C.Matrix4.getColumn(enu, 1, new C.Cartesian4()));
      }
      const right = C.Cartesian3.normalize(C.Cartesian3.cross(dir, ref, new C.Cartesian3()), new C.Cartesian3());
      let up = C.Cartesian3.normalize(C.Cartesian3.cross(right, dir, new C.Cartesian3()), new C.Cartesian3());
      if (H && f) {
        const ay = Math.atan((H / 2 - cy) / f), ax = Math.atan((Wd / 2 - cx) / f);
        dir = rotV(dir, right, ay); up = rotV(up, right, ay);       // 视线往下偏：目标显示得更靠上（同 camera.lookDown）
        dir = rotV(dir, up, ax);                                      // 视线往右偏：目标显示得更靠左（同 camera.lookRight）
      }
      return { direction: dir, up };
    }
    function overviewAt(lon, lat, height) {
      const dest = C.Cartesian3.fromDegrees(lon, lat, height);
      return { destination: dest, orientation: aim(dest, C.Cartesian3.fromDegrees(lon, lat, 0)) };
    }
    let maxH = 3.6e7, userMoved = false;
    function refit() {
      maxH = Math.max(3.6e7, fitHeight() * 1.4);
      scene.screenSpaceCameraController.maximumZoomDistance = maxH;
      if (!userMoved && me) camera.setView(overviewAt(me.ll[0], me.ll[1], fitHeight()));
    }
    const ro = new ResizeObserver(refit);
    ro.observe(container);
    if (region) ro.observe(region);
    if (centerEl) ro.observe(centerEl); // 终端最大化时也重新适配
    const zoneEl = document.getElementById('globezone'); if (zoneEl) ro.observe(zoneEl);
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_CLICK);

    /* ---------- 国界 + 国名 ---------- */
    fetch('/earth/borders.json').then(r => r.json()).then(lines => {
      const instances = lines.map(l => new C.GeometryInstance({ geometry: new C.GroundPolylineGeometry({ positions: C.Cartesian3.fromDegreesArray(l), width: 1.4 }) }));
      scene.groundPrimitives.add(new C.GroundPolylinePrimitive({
        geometryInstances: instances, asynchronous: true,
        appearance: new C.PolylineMaterialAppearance({ material: C.Material.fromType('Color', { color: color('#a8e9ff', 0.45) }) }),
      }));
    }).catch(() => {});
    const countryLabels = scene.primitives.add(new C.LabelCollection({ scene }));
    fetch('/earth/labels.json').then(r => r.json()).then(list => {
      for (const c of list) {
        const far = c.a > 2e6 ? 6e7 : c.a > 5e5 ? 1.5e7 : c.a > 1e5 ? 6.5e6 : c.a > 2e4 ? 2.6e6 : 9e5; // 大国看全貌时也显示
        countryLabels.add({
          position: C.Cartesian3.fromDegrees(c.lon, c.lat, 4000), text: c.n,
          font: `700 ${c.a > 5e5 ? 15 : 13}px ${FONT}`, fillColor: color('#f2f9ff'), outlineColor: color('#000000', 0.9), outlineWidth: 4,
          style: C.LabelStyle.FILL_AND_OUTLINE, horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: C.VerticalOrigin.CENTER,
          distanceDisplayCondition: new C.DistanceDisplayCondition(0, far), scaleByDistance: new C.NearFarScalar(1.5e6, 1.05, 4.5e7, 0.7),
          translucencyByDistance: new C.NearFarScalar(far * 0.7, 1, far, 0), disableDepthTestDistance: 2.5e6,
        });
      }
    }).catch(() => {});

    /* ---------- 地名：城市、省州、山脉、山峰、海域（Natural Earth，公有领域） ----------
       每个地名带“从哪一级开始显示”，换算成相机距离：越重要越早出现，快到距离时淡出 */
    const placeLabels = scene.primitives.add(new C.LabelCollection({ scene }));
    const placeDots = scene.primitives.add(new C.PointPrimitiveCollection());
    const farOf = (z, base) => base / Math.pow(2, Math.max(0, z - 1));
    const STY = {
      cap: { font: `800 14px ${FONT}`, fill: '#ffffff', out: '#000000', ow: 4 },
      city: { font: `700 12px ${FONT}`, fill: '#e6f4ff', out: '#000000', ow: 3 },
      admin: { font: `600 12px ${FONT}`, fill: '#a9cfff', out: '#000000', ow: 3 },
      range: { font: `italic 700 12px ${FONT}`, fill: '#ffd9a8', out: '#3d2410', ow: 3 },
      desert: { font: `italic 600 12px ${FONT}`, fill: '#fff0c8', out: '#3d2a10', ow: 3 },
      other: { font: `600 11px ${FONT}`, fill: '#d9f3ff', out: '#123049', ow: 3 },
      peak: { font: `700 11px ${FONT}`, fill: '#fff4d6', out: '#3d2410', ow: 3 },
      sea: { font: `italic 600 13px ${FONT}`, fill: '#bfe9ff', out: '#0b2a4a', ow: 3 },
    };
    const colorCache = {};
    const col = c => colorCache[c] || (colorCache[c] = color(c));
    // near：比这更近就隐藏（山脉、裂谷、海域这种大区域，拉得很近时名字挂在哪个点上都不对）
    function addPlace(text, lon, lat, far, sty, h, dy, near = 0) {
      placeLabels.add({
        position: C.Cartesian3.fromDegrees(lon, lat, h), text, font: sty.font,
        fillColor: col(sty.fill), outlineColor: col(sty.out), outlineWidth: sty.ow, style: C.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: dy ? C.VerticalOrigin.BOTTOM : C.VerticalOrigin.CENTER,
        pixelOffset: new C.Cartesian2(0, dy || 0),
        distanceDisplayCondition: new C.DistanceDisplayCondition(near, far), translucencyByDistance: new C.NearFarScalar(far * 0.75, 1, far, 0),
        disableDepthTestDistance: 2.5e6,
      });
    }
    function addDot(lon, lat, far, capital) {
      placeDots.add({
        position: C.Cartesian3.fromDegrees(lon, lat, 3000), pixelSize: capital ? 7 : 4,
        color: col(capital ? '#5cf2ff' : '#ffffff'), outlineColor: col(capital ? '#ffffff' : '#000000'), outlineWidth: capital ? 2 : 1.5,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, far), disableDepthTestDistance: 2.5e6,
      });
    }
    let placesData = null; // 本地地名库，搜索时用
    fetch('/earth/places.json').then(r => r.json()).then(P => {
      placesData = P;
      const jobs = [], add = (far, fn) => jobs.push({ far, fn });
      // 最大显示级别 zx：拉近到超过这一级就隐藏（数据里有的才用）
      const nearOf = (zx, base) => (zx ? farOf(zx + 1, base) : 0);
      for (const [n, lon, lat, z, zx] of P.m || []) { const far = farOf(z, 6e7); add(far, () => addPlace(n, lon, lat, far, STY.sea, 0, 0, nearOf(zx, 6e7))); }
      for (const [n, lon, lat, z] of P.a || []) { const far = farOf(z, 3e7); add(far, () => addPlace(n, lon, lat, far, STY.admin, 3000)); }
      for (const [n, lon, lat, z, k, zx] of P.g || []) { const far = farOf(z, 4.2e7); add(far, () => addPlace(n, lon, lat, far, k === 'm' ? STY.range : k === 'd' ? STY.desert : STY.other, 3000, 0, nearOf(zx, 4.2e7))); }
      for (const [n, lon, lat, z, e] of P.p || []) { const far = farOf(z, 3e7); add(far, () => addPlace(`▲ ${n} ${e}m`, lon, lat, far, STY.peak, 6000)); }
      for (const [n, lon, lat, z, cap] of P.c || []) { const far = farOf(z, 4.2e7); add(far, () => { addDot(lon, lat, far, cap === 2); addPlace(n, lon, lat, far, cap === 2 ? STY.cap : STY.city, 3000, -8); }); }
      // 按需创建：一万四千个地名以前一打开就全部建好（每个字都要画进文字贴图、占一块显存），
      // 其实远看时只显示几百个。现在按“从多远开始显示”排好，相机拉到差不多的距离才建出来，建过的不再删
      // （地名离相机至少有相机的高度那么远，所以 far 比 0.8 倍高度还小的，现在肯定显示不出来）
      jobs.sort((a, b) => b.far - a.far);
      let i = 0;
      scene.postRender.addEventListener(function fill() {
        if (i >= jobs.length) { scene.postRender.removeEventListener(fill); return; }
        const need = camera.positionCartographic.height * 0.8;
        if (jobs[i].far < need) return;
        for (let n = 0; n < 700 && i < jobs.length && jobs[i].far >= need; n++) jobs[i++].fn(); // 一次最多建 700 个，不卡页面
        scene.requestRender();
      });
      scene.requestRender();
    }).catch(() => {});
    // 拉近后（150 公里以内）换成更细的地名：区、镇、街道、车站…（placenames.js）。它接管时自带的地名和国名先藏起来
    let placesOn = true, detail = null;
    const applyPlaces = () => {
      const near = !!(detail && detail.active);
      placeLabels.show = placeDots.show = placesOn && !near; countryLabels.show = !near;
      scene.requestRender();
    };
    if (window.PlaceNames) {
      detail = window.PlaceNames.create({
        C, scene, camera, globe, font: FONT, onActive: applyPlaces,
        groundAt: c => { const g = globe.getHeight(c); return g == null ? null : Math.max(0, g); },
        blocked: () => { // 右边栏（服务器列表、主机情报）底下不放地名，免得和上面的字叠在一起
          const el = document.querySelector('.side'), r = el && el.getBoundingClientRect(), o = scene.canvas.getBoundingClientRect();
          return r && r.width && r.height ? [{ l: r.left - o.left, t: r.top - o.top, r: r.right - o.left, b: r.bottom - o.top }] : [];
        },
      });
      viewer.creditDisplay.addStaticCredit(new C.Credit('地名 © OpenStreetMap 贡献者，OpenFreeMap、OpenMapTiles'));
    }
    api.setPlaces = on => { placesOn = on; if (detail) detail.setShow(on); applyPlaces(); };

    /* ---------- 我 / 服务器 / 链路 ---------- */
    const nodes = new Map(); // name → { ent, lonlat }
    const arcs = new Map();  // 'a>b' → { ent, pts, packets: [], state }
    let me = null, selected = null, meEnt = null;
    const t0 = performance.now();

    function arcPositions(a, b) {
      const ca = C.Cartographic.fromDegrees(a[0], a[1]), cb = C.Cartographic.fromDegrees(b[0], b[1]);
      const geo = new C.EllipsoidGeodesic(ca, cb), dist = geo.surfaceDistance;
      if (!(dist > 1.3e5)) return null;
      const maxH = Math.min(2.8e6, dist * 0.22) + 6e4, n = 72, pts = [];
      for (let i = 0; i <= n; i++) {
        const t = i / n, p = geo.interpolateUsingFraction(t);
        pts.push(C.Cartesian3.fromRadians(p.longitude, p.latitude, Math.sin(Math.PI * t) * maxH));
      }
      return pts;
    }
    function nodeEntity(id, lonlat, label, css, big) {
      return viewer.entities.add({
        id, position: C.Cartesian3.fromDegrees(lonlat[0], lonlat[1]),
        point: {
          pixelSize: new C.CallbackProperty(() => {
            return (big ? 14 : 10) + (selected === id.slice(2) ? 4 : 0);
          }, false),
          color: color(css), outlineColor: color('#ffffff', 0.95), outlineWidth: 2.5,
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: label, font: `800 13px ${FONT}`, fillColor: color('#ffffff'), outlineColor: color('#000000'), outlineWidth: 3,
          style: C.LabelStyle.FILL_AND_OUTLINE, showBackground: true, backgroundColor: color(css, 0.28), backgroundPadding: new C.Cartesian2(9, 5),
          pixelOffset: new C.Cartesian2(0, -22), heightReference: C.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY, scaleByDistance: new C.NearFarScalar(1e6, 1, 3e7, 0.78),
        },
      });
    }
    const near = (name, m) => { // 没有位置的服务器：放在“我”附近，按名字固定一个方位
      const k = hash(name), a = (k % 360) * Math.PI / 180, r = 3 + ((k >>> 9) % 40) / 10;
      return [m[0] + Math.cos(a) * r / Math.max(0.25, Math.cos(m[1] * Math.PI / 180)), Math.max(-80, Math.min(80, m[1] + Math.sin(a) * r))];
    };
    function arcMaterial(st, sel) {
      if (st === 'live') return new C.PolylineGlowMaterialProperty({ glowPower: 0.28, taperPower: 0.9, color: color(COL.live, 0.95) });
      if (st === 'ok') return new C.ColorMaterialProperty(color(COL.ok, sel ? 0.95 : 0.55));
      if (st === 'connecting') return new C.PolylineDashMaterialProperty({ color: color(COL.connecting, 0.95), dashLength: 14 });
      if (st === 'down') return new C.PolylineDashMaterialProperty({ color: color(COL.down, 0.9), dashLength: 12 });
      return new C.PolylineDashMaterialProperty({ color: color(COL.via, sel ? 0.8 : 0.45), dashLength: 10 });
    }

    // d = { me:{name,lat,lon}, hosts:[{name,lat,lon,jump}], stateOf(name), traffic:{name:B/s}, selected }
    api.setData = function (d) {
      if (!d.me || typeof d.me.lat !== 'number') return;
      const m = [d.me.lon, d.me.lat];
      const meKey = m.join(',') + d.me.name;
      if (!me || me.key !== meKey) {
        if (meEnt) viewer.entities.remove(meEnt);
        meEnt = nodeEntity('m:me', m, '我 · ' + d.me.name, COL.me, true);
        const firstTime = !me;
        me = { key: meKey, ll: m };
        if (firstTime) refit(); // 第一次：以“我”为中心看整个地球
      }
      selected = d.selected;
      const pos = {};
      const seen = new Set();
      for (const h of d.hosts) {
        const ll = typeof h.lat === 'number' ? [h.lon, h.lat] : near(h.name, m);
        pos[h.name] = ll;
        const st = d.stateOf(h.name), css = COL[st] || COL.unknown, key = ll.join(',') + st;
        let n = nodes.get(h.name);
        if (!n || n.key !== key) {
          if (n) viewer.entities.remove(n.ent);
          n = { ent: nodeEntity('h:' + h.name, ll, h.name, css, false), key };
          nodes.set(h.name, n);
        }
        seen.add(h.name);
      }
      for (const [name, n] of nodes) if (!seen.has(name)) { viewer.entities.remove(n.ent); nodes.delete(name); }

      // 链路：我 → 跳板 → … → 目标
      const want = new Map();
      for (const h of d.hosts) {
        const chain = []; let cur = h, guard = 0;
        while (cur && guard++ < 6) { chain.unshift(cur.name); if (!cur.jump) break; cur = d.hosts.find(x => x.name === cur.jump); if (cur && chain.includes(cur.name)) break; }
        const st = d.stateOf(h.name), tr = (d.traffic && d.traffic[h.name]) || 0;
        const pts = [['me', m], ...chain.filter(n => pos[n]).map(n => [n, pos[n]])];
        for (let i = 0; i < pts.length - 1; i++) {
          const key = pts[i][0] + '>' + pts[i + 1][0];
          const w = want.get(key) || { a: pts[i][1], b: pts[i + 1][1], state: 'unknown', traffic: 0, sel: false };
          if (RANK[st] > RANK[w.state]) w.state = st;
          w.traffic += tr; if (h.name === selected) w.sel = true;
          want.set(key, w);
        }
      }
      for (const [key, w] of want) {
        let a = arcs.get(key);
        const geomKey = w.a.join(',') + '|' + w.b.join(',');
        if (!a || a.geomKey !== geomKey) {
          if (a) { viewer.entities.remove(a.ent); a.packets.forEach(p => viewer.entities.remove(p)); }
          const pts = arcPositions(w.a, w.b);
          if (!pts) { arcs.set(key, { ent: null, pts: null, packets: [], geomKey, look: '' }); continue; }
          a = { ent: viewer.entities.add({ polyline: { positions: pts, width: 2, material: arcMaterial(w.state, w.sel), arcType: C.ArcType.NONE } }), pts, packets: [], geomKey, look: '' };
          arcs.set(key, a);
        }
        if (!a.pts) continue;
        const look = w.state + (w.sel ? '*' : '');
        if (a.look !== look) {
          a.ent.polyline.material = arcMaterial(w.state, w.sel);
          a.ent.polyline.width = w.state === 'live' ? 9 : w.sel ? 3 : 2;
          a.look = look;
        }
        // 数据包：已连接按流量 1～5 个，跑得快；只是可达 1 个慢慢跑
        const want_n = w.state === 'live' ? 1 + Math.min(4, Math.floor(Math.log10(1 + w.traffic))) : 0;
        a.speed = w.state === 'live' ? 0.00016 + Math.min(0.0006, w.traffic / 4e6) : 0.00006;
        if (a.packets.length !== want_n) {
          a.packets.forEach(p => viewer.entities.remove(p)); a.packets = [];
          const off = (hash(key) % 1000) / 1000, col = w.state === 'live' ? COL.live : COL.ok;
          for (let k = 0; k < want_n; k++) {
            const arc = a;
            a.packets.push(viewer.entities.add({
              position: new C.CallbackProperty(() => {
                const ph = ((RM ? 0 : (performance.now() - t0) * arc.speed) + off + k / want_n) % 1;
                const f = (k % 2 ? 1 - ph : ph) * (arc.pts.length - 1), i = Math.floor(f);
                return C.Cartesian3.lerp(arc.pts[i], arc.pts[Math.min(i + 1, arc.pts.length - 1)], f - i, new C.Cartesian3());
              }, false),
              point: { pixelSize: w.state === 'live' ? 8 : 6, color: color('#ffffff'), outlineColor: color(col, 0.9), outlineWidth: 4, disableDepthTestDistance: 0 },
            }));
          }
        }
      }
      for (const [key, a] of arcs) if (!want.has(key)) { if (a.ent) viewer.entities.remove(a.ent); a.packets.forEach(p => viewer.entities.remove(p)); arcs.delete(key); }
      liveArcs = [...want.values()].filter(w => w.state === 'live').length;
      scene.requestRender();
    };

    /* ---------- 交互 ---------- */
    let spin = !RM, idleAt = 0;
    // 有数据包在流动时才持续重绘（按需渲染模式下，动画要主动请求重绘）
    let liveArcs = 0;
    let orbit = null; // 宣传演示：绕着某个点慢慢转
    // 窗口看得见就做持续动画（飞线数据包、自转），在别的程序里干活时地球照样转；
    // 最小化、切走标签页、被别的窗口完全盖住（浏览器会把页面标成 hidden）时才停下来，不占显卡
    const winActive = () => !document.hidden;
    const spinDue = () => spin && performance.now() - idleAt >= 4000 && camera.positionCartographic.height >= 5e6;
    (function tick() { requestAnimationFrame(tick); if ((orbit || ((liveArcs || spinDue()) && winActive()))) scene.requestRender(); })();
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scene.requestRender(); });
    const h = new C.ScreenSpaceEventHandler(scene.canvas);
    const touch = () => { idleAt = performance.now(); userMoved = true; };
    ['pointerdown', 'wheel', 'touchstart'].forEach(ev => scene.canvas.addEventListener(ev, touch, { passive: true }));
    scene.canvas.addEventListener('pointermove', e => { if (e.buttons) touch(); }, { passive: true });
    const nameAt = p => { const o = scene.pick(p); const id = o && o.id && o.id.id; return typeof id === 'string' && id.startsWith('h:') ? id.slice(2) : null; };
    h.setInputAction(e => { const n = nameAt(e.position); if (n && api.onSelect) api.onSelect(n); }, C.ScreenSpaceEventType.LEFT_CLICK);
    h.setInputAction(e => {
      touch();
      const n = nameAt(e.position);
      let target = null;
      if (n && nodes.get(n)) target = C.Cartographic.fromCartesian(nodes.get(n).ent.position.getValue(C.JulianDate.now()));
      else { const ray = camera.getPickRay(e.position); const p = ray && globe.pick(ray, scene); if (p) target = C.Cartographic.fromCartesian(p); }
      if (!target) return;
      const cur = camera.positionCartographic.height;
      // 离得远：先垂直飞近一截（每双击一次近一截）；到了近处再斜着飞过去看山。
      // （以前直接用当前高度的 35% 去斜着飞：从全貌双击时要往南退一百多个纬度，相机跑到地球背面，地球就“飞不见了”）
      if (!n && cur > 2.5e6) {
        camera.flyTo({ ...overviewAt(C.Math.toDegrees(target.longitude), C.Math.toDegrees(target.latitude), Math.max(cur * 0.3, 1.2e6)), duration: 1.4 });
        return;
      }
      const hgt = n ? 60000 : Math.max(2500, Math.min(cur * 0.35, 8e5));
      flyOblique(target, hgt);
    }, C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    // 斜着看过去：相机放在目标南边一点，俯角 35°，山的起伏才看得出来
    function flyOblique(carto, height) {
      const back = height / Math.tan(C.Math.toRadians(35)) / 6378137;
      const dest = C.Cartesian3.fromRadians(carto.longitude, carto.latitude - back, height + (carto.height || 0));
      const tgt = C.Cartesian3.fromRadians(carto.longitude, carto.latitude, carto.height || 0);
      camera.flyTo({ destination: dest, orientation: aim(dest, tgt), duration: 1.8 }); // 目标落在地图区中间
    }
    // 滚轮 / 触摸板缩放：全部自己处理，朝鼠标所在的位置平滑缩放
    //   鼠标滚轮：每格约 1.3 倍；触摸板双指上下滑动：同样处理
    //   触摸板双指捏合：Chrome / Edge 会变成 Ctrl+滚轮，数值小，灵敏度调高；并阻止浏览器缩放整个网页
    //   （触摸屏的双指捏合仍交给 Cesium 原生处理）
    scene.screenSpaceCameraController.zoomEventTypes = [C.CameraEventType.RIGHT_DRAG, C.CameraEventType.PINCH];
    const MIN_DIST = 200; // 离（放大后的）地面至少 200 米；最远距离 maxH 由 refit() 算
    let zoomLog = 0, zoomX = 0, zoomY = 0;
    container.addEventListener('wheel', e => {
      e.preventDefault(); e.stopPropagation();
      addZoom(e.clientX, e.clientY, e.deltaY, e.deltaMode, e.ctrlKey);
    }, { passive: false, capture: true });
    // 滚轮缩放（朝鼠标指着的那块地面）；终端里 Alt+滚轮也调用它
    function addZoom(cx, cy, deltaY, mode, pinch) {
      touch();
      const unit = mode === 1 ? 40 : mode === 2 ? 800 : 1;
      const k = pinch ? 0.012 : 0.0026;
      zoomLog = Math.max(-3, Math.min(3, zoomLog + Math.max(-1.2, Math.min(1.2, -deltaY * unit * k))));
      const r = scene.canvas.getBoundingClientRect();
      zoomX = cx - r.left; zoomY = cy - r.top;
    }
    api.zoomAt = addZoom;
    const tmpDir = new C.Cartesian3(), tmpP = new C.Cartesian3();
    // 画面上的地面高度（瓦片没加载时按海平面算）。getHeight 返回的已经是放大 1.6 倍之后的高度，
    // 以前这里又乘了一次，高山高原上会以为地面高得多，拉近到一半就被挡住
    const groundAt = c => Math.max(0, globe.getHeight(c) || 0);
    function zoomAtCursor(factor) {
      const h = camera.positionCartographic.height;
      if (factor < 1) { if (h < maxH) camera.zoomOut(Math.max(h, 2000) * (1 / factor - 1)); return; } // 缩小：沿视线后退，任何时候都能缩回来
      const pos = new C.Cartesian2(zoomX, zoomY);
      const ray = camera.getPickRay(pos);
      const target = (ray && globe.pick(ray, scene)) || camera.pickEllipsoid(pos);
      if (!target) return;
      const dist = C.Cartesian3.distance(camera.positionWC, target);
      const move = Math.min(dist * (1 - 1 / factor), dist - MIN_DIST);
      if (!(move > 0)) return;
      C.Cartesian3.normalize(C.Cartesian3.subtract(target, camera.positionWC, tmpDir), tmpDir);
      // 不钻进地面：移动后的位置离地面至少 MIN_DIST
      const np = C.Cartesian3.add(camera.positionWC, C.Cartesian3.multiplyByScalar(tmpDir, move, tmpP), tmpP);
      const nc = C.Cartographic.fromCartesian(np);
      if (!nc || nc.height < groundAt(nc) + MIN_DIST) return;
      camera.move(tmpDir, move);
    }
    // 保险：万一相机跑到地面以下（地形放大后），拉回地面上方
    scene.preUpdate.addEventListener(() => {
      const c = camera.positionCartographic;
      if (!c || c.height > 30000) return;
      const g = groundAt(c) + MIN_DIST * 0.6;
      if (c.height < g) camera.setView({ destination: C.Cartesian3.fromRadians(c.longitude, c.latitude, g), orientation: { direction: C.Cartesian3.clone(camera.direction), up: C.Cartesian3.clone(camera.up) } });
    });
    // 缩小到看全貌时：视线慢慢回正，地球回到屏幕正中间
    scene.preUpdate.addEventListener(() => {
      if (performance.now() - idleAt < 700 || Math.abs(zoomLog) > 1e-3) return;
      if (camera.positionCartographic.height < fitHeight() * 0.55) return;
      const td = aim(camera.positionWC, C.Cartesian3.ZERO).direction; // 让地球回到中间区域的中心
      if (C.Cartesian3.dot(camera.direction, td) > 0.99998) return;
      const nd = C.Cartesian3.normalize(C.Cartesian3.lerp(camera.direction, td, 0.08, new C.Cartesian3()), new C.Cartesian3());
      const right = C.Cartesian3.normalize(C.Cartesian3.cross(nd, camera.up, new C.Cartesian3()), new C.Cartesian3());
      const up = C.Cartesian3.normalize(C.Cartesian3.cross(right, nd, new C.Cartesian3()), new C.Cartesian3());
      C.Cartesian3.clone(nd, camera.direction); C.Cartesian3.clone(up, camera.up); C.Cartesian3.clone(right, camera.right);
    });
    scene.preUpdate.addEventListener(() => {
      if (Math.abs(zoomLog) < 1e-4) { zoomLog = 0; return; }
      const step = zoomLog * (RM ? 1 : 0.28);                // 每帧走剩下的 28%，平滑停下
      zoomLog -= step;
      zoomAtCursor(Math.exp(step));
    });

    // 夜面随远近混合：远处保持 NASA 夜景原样；拉近（约 2500 公里以内）时夜景底色逐渐变透明，
    //   露出月光卫星图，能看到山脉、河流、城市的轮廓；灯光也稍微透一点，城市街区不会被一团光盖住
    // 垂直夸张：30 公里以上 1.6 倍（看得出山势），3 公里以内 1 倍。高程数据（SRTM）在城市里把楼也算成了地面，
    //   拉近看高清航拍时再放大 1.6 倍，市区会鼓出一个个包，楼房看起来像融化了
    scene.preUpdate.addEventListener(() => {
      const h = camera.positionCartographic.height;
      const ve = 1 + 0.6 * Math.min(1, Math.max(0, (Math.log(Math.max(h, 1)) - Math.log(3e3)) / (Math.log(3e4) - Math.log(3e3))));
      if (Math.abs(scene.verticalExaggeration - ve) > 0.01) { scene.verticalExaggeration = ve; if (detail) detail.regroundAll(); }
    });
    const NEAR = Math.log(1.2e5), FAR = Math.log(2.5e6);
    scene.preUpdate.addEventListener(() => {
      if (!L.nightBase) return;
      const h = camera.positionCartographic.height;
      const t = Math.min(1, Math.max(0, (Math.log(Math.max(h, 1)) - NEAR) / (FAR - NEAR))); // 0 = 近，1 = 远
      L.nightBase.nightAlpha = 0.3 + 0.7 * t;
      L.lights.nightAlpha = 0.45 + 0.55 * t;
    });

    // 自转按时间算（每秒约 3°），帧率高低都一样快；窗口不在前台时不转
    let spinT = 0;
    scene.preUpdate.addEventListener(() => {
      const now = performance.now(), dt = spinT ? Math.min(0.1, (now - spinT) / 1000) : 0;
      spinT = now;
      if (!spinDue() || !winActive()) return;
      camera.rotate(C.Cartesian3.UNIT_Z, -0.054 * dt);
    });

    api.focus = function (name) {
      const n = nodes.get(name); if (!n) return;
      touch();
      const c = C.Cartographic.fromCartesian(n.ent.position.getValue(C.JulianDate.now()));
      const height = Math.max(camera.positionCartographic.height, 6e6);
      camera.flyTo({ ...overviewAt(C.Math.toDegrees(c.longitude), C.Math.toDegrees(c.latitude), Math.min(height, 1.4e7)), duration: 1.4 });
    };
    /* ---------- 地点搜索 ---------- */
    // 本地地名库里找（不联网，立刻出结果）：城市、省州、山脉 / 沙漠 / 岛屿、山峰、海域
    api.searchLocal = function (q, limit = 6) {
      q = String(q || '').trim().toLowerCase();
      if (!q || !placesData) return [];
      const out = [], KINDS = [['c', '城市', 3e4], ['a', '省 / 州', 4e5], ['g', '地理', 6e5], ['p', '山峰', 2.5e4], ['m', '海域', 1.2e6]];
      for (const [k, label, h] of KINDS) {
        for (const e of placesData[k] || []) {
          const n = String(e[0]).toLowerCase();
          if (!n.includes(q)) continue;
          // 完全相同的排最前，开头相同的其次；同级里重要的（显示级别小的）在前
          out.push({ name: e[0], kind: label, lon: e[1], lat: e[2], height: h, rank: (n === q ? 0 : n.startsWith(q) ? 1 : 2) * 100 + (e[3] || 9) });
        }
      }
      return out.sort((a, b) => a.rank - b.rank).slice(0, limit);
    };
    // 飞到搜索到的地点，并插一个标记（下一次搜索时换掉）
    let searchPin = null;
    const pinCanvas = (() => { // 水滴形的定位针
      const c = document.createElement('canvas'); c.width = 36; c.height = 48;
      const g = c.getContext('2d');
      g.shadowColor = 'rgba(0,0,0,.5)'; g.shadowBlur = 6;
      g.beginPath(); g.moveTo(18, 46); g.bezierCurveTo(10, 32, 3, 26, 3, 17); g.arc(18, 17, 15, Math.PI, 0); g.bezierCurveTo(33, 26, 26, 32, 18, 46); g.closePath();
      const gr = g.createLinearGradient(0, 0, 36, 36); gr.addColorStop(0, '#ffb35c'); gr.addColorStop(1, '#ff4d6a');
      g.fillStyle = gr; g.fill(); g.shadowBlur = 0; g.lineWidth = 2.5; g.strokeStyle = '#fff'; g.stroke();
      g.beginPath(); g.arc(18, 17, 5.5, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
      return c;
    })();
    // p = { name, lon, lat, bbox?: { s, n, w, e }, height? }
    api.flyToPlace = function (p) {
      touch(); api.orbit && api.orbit(null);
      if (searchPin) viewer.entities.remove(searchPin);
      searchPin = viewer.entities.add({
        position: C.Cartesian3.fromDegrees(p.lon, p.lat),
        billboard: { image: pinCanvas, verticalOrigin: C.VerticalOrigin.BOTTOM, heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY, scale: 0.9 },
        label: {
          text: p.name, font: `800 14px ${FONT}`, fillColor: color('#ffffff'), outlineColor: color('#000000'), outlineWidth: 4, style: C.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true, backgroundColor: color('#ff4d6a', 0.35), backgroundPadding: new C.Cartesian2(9, 5),
          verticalOrigin: C.VerticalOrigin.BOTTOM, pixelOffset: new C.Cartesian2(0, -48), heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      // 高度：有范围就按范围大小（城市、行政区），否则用给定高度；车站这种很小的地点斜着看过去，1.5 公里高，看得清周围街道
      let h = p.height || 0;
      if (p.bbox) {
        const dLat = Math.abs(p.bbox.n - p.bbox.s), dLon = Math.abs(p.bbox.e - p.bbox.w) * Math.cos(p.lat * Math.PI / 180);
        h = Math.max(h, Math.max(dLat, dLon) * 111000 * 1.6);
      }
      h = Math.min(Math.max(h || 1500, 1500), 8e6);
      if (h <= 6e4) flyOblique(C.Cartographic.fromDegrees(p.lon, p.lat), h);
      else camera.flyTo({ ...overviewAt(p.lon, p.lat, h), duration: 2 });
      scene.requestRender();
    };
    api.clearPlace = function () { if (searchPin) { viewer.entities.remove(searchPin); searchPin = null; scene.requestRender(); } };
    // 画面中心对着的地面（看街景用）：{ lon, lat, heading（相机朝向，度）, height（相机离地高度） }
    api.viewCenter = function () {
      const r = scene.canvas.getBoundingClientRect();
      const ray = camera.getPickRay(new C.Cartesian2(r.width / 2, r.height / 2));
      const p = (ray && globe.pick(ray, scene)) || camera.pickEllipsoid(new C.Cartesian2(r.width / 2, r.height / 2));
      if (!p) return null;
      const c = C.Cartographic.fromCartesian(p);
      return { lon: C.Math.toDegrees(c.longitude), lat: C.Math.toDegrees(c.latitude), heading: (C.Math.toDegrees(camera.heading) + 360) % 360, height: camera.positionCartographic.height };
    };
    api.home = function () {
      touch();
      if (!me) return;
      userMoved = false; // 回到全貌后，地图区大小变了也会自动重新适配
      camera.flyTo({ ...overviewAt(me.ll[0], me.ll[1], fitHeight()), duration: 1.6 });
    };
    api.zoom = function (dir) { touch(); const hgt = camera.positionCartographic.height; if (dir > 0) camera.zoomIn(hgt * 0.45); else camera.zoomOut(hgt * 0.8); };
    api.toggleSpin = function () { spin = !spin; idleAt = 0; return spin; };
    api.spinning = () => spin;
    api.setOnline = function (on) {
      if (on === online) return;
      online = on;
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.add(satLayer(on));
      addNightLayers(on);
      addHiLayers(on);
      viewer.terrainProvider = terrain(on);
      if (detail) detail.setOnline();
    };
    // 布局变了（地图全屏 / 终端最大化）：保持当前看的位置和远近，重新对准中心
    api.reframe = function () {
      const c = camera.positionCartographic;
      camera.flyTo({ ...overviewAt(C.Math.toDegrees(c.longitude), C.Math.toDegrees(c.latitude), Math.min(c.height, maxH)), duration: 0.8 });
    };
    // 从别处（比如终端上）拖动来转地球：dx / dy 是拖动的像素；离得越近转得越慢
    api.rotateBy = function (dx, dy) {
      touch();
      const h = camera.positionCartographic.height;
      const k = 0.0042 * Math.max(0.015, Math.min(1, h / 1.6e7));
      // 和左键直接拖动地球的方向一致：往哪边拖，地球表面就往哪边走
      //（Cesium：rotateLeft 让相机往左移 → 地表往右走；rotateDown 让相机往上移 → 地表往下走）
      if (dx) camera.rotateLeft(dx * k);
      if (dy) camera.rotateDown(dy * k);
    };
    /* ---------- 宣传演示用（?promo=1 时 promo.js 调用） ---------- */
    // 飞到某个经纬度；oblique 时斜着看（pitch 俯角），groundH 是目标点的大概地面高度（已含地形放大）
    api.flyTo = function (lon, lat, height, o = {}) {
      touch(); api.orbit(null);
      return new Promise(res => {
        const dur = o.duration || 2.5;
        if (o.oblique) {
          const gh = o.groundH || 0;
          const back = height / Math.tan(C.Math.toRadians(o.pitch || 35)) / R_EARTH;
          const dest = C.Cartesian3.fromDegrees(lon, lat - C.Math.toDegrees(back), height + gh);
          const tgt = C.Cartesian3.fromDegrees(lon, lat, gh);
          camera.flyTo({ destination: dest, orientation: aim(dest, tgt), duration: dur, complete: res, cancel: res });
        } else camera.flyTo({ ...overviewAt(lon, lat, height), duration: dur, complete: res, cancel: res });
      });
    };
    // 绕着 (lon, lat, h) 这个点慢慢转（rate：每帧弧度）；传 null 停止
    api.orbit = function (lon, lat, h, rate) {
      if (lon == null) { if (orbit) { orbit = null; camera.lookAtTransform(C.Matrix4.IDENTITY); } return; }
      orbit = { rate: rate || 0.0012 };
      camera.lookAtTransform(C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(lon, lat, h || 0)));
    };
    scene.preUpdate.addEventListener(() => { if (orbit) { idleAt = performance.now(); camera.rotate(C.Cartesian3.UNIT_Z, orbit.rate); } });
    api.setSpin = function (on) { spin = !!on; idleAt = 0; };
    // 地球在屏幕上的位置（网页坐标）：{ cx, cy, r } 圆心和半径（像素）。小 G 用它绕着地球飞。
    // 拉得太近（地球比屏幕大很多）或地心不在屏幕上时返回 null
    const tmpWin = new C.Cartesian2();
    api.screenInfo = function () {
      const d = C.Cartesian3.magnitude(camera.positionWC);
      if (!(d > R_EARTH * 1.15)) return null;
      const p = C.SceneTransforms.worldToWindowCoordinates(scene, C.Cartesian3.ZERO, tmpWin);
      if (!p) return null;
      const { f } = frame(), cr = scene.canvas.getBoundingClientRect();
      const r = f * Math.tan(Math.asin(R_EARTH / d));
      return { cx: cr.left + p.x, cy: cr.top + p.y, r };
    };
    return api;
  };
})();
