// 真实地球（CesiumJS，本地文件，不用 Cesium ion）
//   底图：/tiles/sat/…（离线底图 0～5 级 → 本地缓存 → 联网下载高清）
//   地形：/tiles/dem/…（联网时，AWS Terrain Tiles，放大 1.6 倍更显山势）
//   国界 + 中文国名：/earth/borders.json、/earth/labels.json
// 对外接口与旧版 globe.js 相同：setData / focus / toggleSpin / spinning / onSelect，另有 zoom / home / setOnline
(function () {
  'use strict';
  const COL = { live: '#6dffc8', connecting: '#ffe27a', ok: '#62e6ff', down: '#ff6b8f', via: '#b79bff', unknown: '#c3b6ef', private: '#c3b6ef', me: '#ff7ad9' };
  const RANK = { unknown: 0, via: 1, down: 2, ok: 3, connecting: 4, live: 5 };
  const FONT = '"Nunito","Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif';
  const hash = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

  window.Globe = function (container, opts = {}) {
    const C = window.Cesium;
    const api = { onSelect: null };
    const noop = () => {};
    const stub = Object.assign(api, { setData: noop, focus: noop, toggleSpin: () => false, spinning: () => false, zoom: noop, home: noop, setOnline: noop, setPlaces: noop });
    if (!C) { container.innerHTML = '<div class="globe-fail">地球引擎没有加载成功（vendor/cesium 缺失）</div>'; return stub; }
    const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let online = opts.online !== false;
    const color = (css, a = 1) => C.Color.fromCssColorString(css).withAlpha(a);

    /* ---------- 底图 + 地形 ---------- */
    const satLayer = on => new C.ImageryLayer(new C.UrlTemplateImageryProvider({
      url: '/tiles/sat/{z}/{x}/{y}.jpg', tilingScheme: new C.WebMercatorTilingScheme(), maximumLevel: on ? 16 : 5,
      credit: new C.Credit('卫星图 Sentinel-2 cloudless 2016 © EOX IT Services（CC BY 4.0），含修改后的 Copernicus Sentinel 数据'),
    }), { brightness: 1.08, saturation: 1.15, contrast: 1.05 });
    const W = 65, zeros = new Float32Array(W * W);
    const dcv = document.createElement('canvas'); dcv.width = dcv.height = 256;
    const dctx = dcv.getContext('2d', { willReadFrequently: true });
    async function loadDem(x, y, level) {
      if (!online || level < 4 || level > 15) return zeros; // 低层级看不出起伏，省请求
      try {
        const r = await fetch(`/tiles/dem/${level}/${x}/${y}.png`);
        if (!r.ok) return zeros;
        const bmp = await createImageBitmap(await r.blob());
        dctx.drawImage(bmp, 0, 0, 256, 256); if (bmp.close) bmp.close();
        const d = dctx.getImageData(0, 0, 256, 256).data, out = new Float32Array(W * W);
        for (let j = 0; j < W; j++) {
          const py = Math.min(255, Math.round(j * 255 / (W - 1)));
          for (let i = 0; i < W; i++) {
            const k = (py * 256 + Math.min(255, Math.round(i * 255 / (W - 1)))) * 4;
            const h = d[k] * 256 + d[k + 1] + d[k + 2] / 256 - 32768;
            out[j * W + i] = h > 0 ? h : 0;
          }
        }
        return out;
      } catch { return zeros; }
    }
    const terrain = on => (on ? new C.CustomHeightmapTerrainProvider({
      width: W, height: W, tilingScheme: new C.WebMercatorTilingScheme(), callback: loadDem,
      credit: new C.Credit('地形 AWS Terrain Tiles（Mapzen 开放数据：SRTM、GMTED、ETOPO1 等）'),
    }) : new C.EllipsoidTerrainProvider());

    const credits = document.createElement('div'); credits.className = 'credits';
    container.parentElement.appendChild(credits);
    let viewer;
    try {
      viewer = new C.Viewer(container, {
        baseLayer: satLayer(online), terrainProvider: terrain(online),
        animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
        navigationHelpButton: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, vrButton: false,
        creditContainer: credits, requestRenderMode: false, targetFrameRate: 30,
        contextOptions: { webgl: { alpha: false, powerPreference: 'high-performance' } },
      });
    } catch (e) {
      container.innerHTML = '<div class="globe-fail">这台电脑的浏览器不支持 WebGL，地球显示不了（终端照常可用）</div>';
      console.error(e);
      return stub;
    }
    const scene = viewer.scene, camera = viewer.camera, globe = scene.globe;
    scene.verticalExaggeration = 1.6;
    globe.baseColor = color('#13204a');
    globe.showGroundAtmosphere = true;
    globe.atmosphereHueShift = -0.04; globe.atmosphereSaturationShift = 0.15;
    if (scene.skyAtmosphere) { scene.skyAtmosphere.hueShift = -0.08; scene.skyAtmosphere.saturationShift = 0.25; scene.skyAtmosphere.brightnessShift = 0.05; }
    globe.depthTestAgainstTerrain = false;
    globe.tileCacheSize = 250;
    scene.fog.enabled = true;
    scene.screenSpaceCameraController.minimumZoomDistance = 600;
    scene.screenSpaceCameraController.maximumZoomDistance = 6e7; // 实际上限由 refit() 按地图区大小设置
    // 默认看到整个地球：按地图区的宽高比算相机高度（地图区通常又宽又矮，要按较窄的那个方向算）
    const R_EARTH = 6378137;
    function fitHeight() {
      const w = scene.canvas.clientWidth, hh = scene.canvas.clientHeight;
      if (!w || !hh) return 2.4e7;
      const fov = camera.frustum.fov || Math.PI / 3, a = w / hh;
      const fovx = a >= 1 ? fov : 2 * Math.atan(Math.tan(fov / 2) * a);
      const fovy = a >= 1 ? 2 * Math.atan(Math.tan(fov / 2) / a) : fov;
      return R_EARTH / Math.sin(Math.min(fovx, fovy) / 2 * 0.82) - R_EARTH; // 留一圈边，看得到大气光晕
    }
    let maxH = 3.6e7, userMoved = false;
    function refit() {
      maxH = Math.max(3.6e7, fitHeight() * 1.4);
      scene.screenSpaceCameraController.maximumZoomDistance = maxH;
      if (!userMoved && me) camera.setView({ destination: C.Cartesian3.fromDegrees(me.ll[0], me.ll[1], fitHeight()) });
    }
    new ResizeObserver(refit).observe(container);
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    viewer.cesiumWidget.screenSpaceEventHandler.removeInputAction(C.ScreenSpaceEventType.LEFT_CLICK);

    /* ---------- 国界 + 国名 ---------- */
    fetch('/earth/borders.json').then(r => r.json()).then(lines => {
      const instances = lines.map(l => new C.GeometryInstance({ geometry: new C.GroundPolylineGeometry({ positions: C.Cartesian3.fromDegreesArray(l), width: 1.4 }) }));
      scene.groundPrimitives.add(new C.GroundPolylinePrimitive({
        geometryInstances: instances, asynchronous: true,
        appearance: new C.PolylineMaterialAppearance({ material: C.Material.fromType('Color', { color: color('#ffd2f3', 0.6) }) }),
      }));
    }).catch(() => {});
    const countryLabels = scene.primitives.add(new C.LabelCollection({ scene }));
    fetch('/earth/labels.json').then(r => r.json()).then(list => {
      for (const c of list) {
        const far = c.a > 2e6 ? 6e7 : c.a > 5e5 ? 1.5e7 : c.a > 1e5 ? 6.5e6 : c.a > 2e4 ? 2.6e6 : 9e5; // 大国看全貌时也显示
        countryLabels.add({
          position: C.Cartesian3.fromDegrees(c.lon, c.lat, 4000), text: c.n,
          font: `700 ${c.a > 5e5 ? 15 : 13}px ${FONT}`, fillColor: color('#fff6fd'), outlineColor: color('#3a1466', 0.9), outlineWidth: 4,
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
      cap: { font: `800 14px ${FONT}`, fill: '#fff0f7', out: '#4a1838', ow: 4 },
      city: { font: `700 12px ${FONT}`, fill: '#ffffff', out: '#3a1530', ow: 3 },
      admin: { font: `600 12px ${FONT}`, fill: '#e8dcff', out: '#2b1a4a', ow: 3 },
      range: { font: `italic 700 12px ${FONT}`, fill: '#ffd9a8', out: '#3d2410', ow: 3 },
      desert: { font: `italic 600 12px ${FONT}`, fill: '#fff0c8', out: '#3d2a10', ow: 3 },
      other: { font: `600 11px ${FONT}`, fill: '#d9f3ff', out: '#123049', ow: 3 },
      peak: { font: `700 11px ${FONT}`, fill: '#fff4d6', out: '#3d2410', ow: 3 },
      sea: { font: `italic 600 13px ${FONT}`, fill: '#bfe9ff', out: '#0b2a4a', ow: 3 },
    };
    const colorCache = {};
    const col = c => colorCache[c] || (colorCache[c] = color(c));
    function addPlace(text, lon, lat, far, sty, h, dy) {
      placeLabels.add({
        position: C.Cartesian3.fromDegrees(lon, lat, h), text, font: sty.font,
        fillColor: col(sty.fill), outlineColor: col(sty.out), outlineWidth: sty.ow, style: C.LabelStyle.FILL_AND_OUTLINE,
        horizontalOrigin: C.HorizontalOrigin.CENTER, verticalOrigin: dy ? C.VerticalOrigin.BOTTOM : C.VerticalOrigin.CENTER,
        pixelOffset: new C.Cartesian2(0, dy || 0),
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, far), translucencyByDistance: new C.NearFarScalar(far * 0.75, 1, far, 0),
        disableDepthTestDistance: 2.5e6,
      });
    }
    function addDot(lon, lat, far, capital) {
      placeDots.add({
        position: C.Cartesian3.fromDegrees(lon, lat, 3000), pixelSize: capital ? 7 : 4,
        color: col(capital ? '#ff8fc0' : '#ffffff'), outlineColor: col(capital ? '#ffffff' : '#3a1530'), outlineWidth: capital ? 2 : 1.5,
        distanceDisplayCondition: new C.DistanceDisplayCondition(0, far), disableDepthTestDistance: 2.5e6,
      });
    }
    fetch('/earth/places.json').then(r => r.json()).then(P => {
      const jobs = [];
      for (const [n, lon, lat, z] of P.m || []) jobs.push(() => addPlace(n, lon, lat, farOf(z, 6e7), STY.sea, 0));
      for (const [n, lon, lat, z] of P.a || []) jobs.push(() => addPlace(n, lon, lat, farOf(z, 3e7), STY.admin, 3000));
      for (const [n, lon, lat, z, k] of P.g || []) jobs.push(() => addPlace(n, lon, lat, farOf(z, 4.2e7), k === 'm' ? STY.range : k === 'd' ? STY.desert : STY.other, 3000));
      for (const [n, lon, lat, z, e] of P.p || []) jobs.push(() => addPlace(`▲ ${n} ${e}m`, lon, lat, farOf(z, 3e7), STY.peak, 6000));
      for (const [n, lon, lat, z, cap] of P.c || []) jobs.push(() => { const far = farOf(z, 4.2e7); addDot(lon, lat, far, cap === 2); addPlace(n, lon, lat, far, cap === 2 ? STY.cap : STY.city, 3000, -8); });
      let i = 0;
      (function batch() { // 一万多个地名分批加，不卡页面
        const end = Math.min(jobs.length, i + 700);
        for (; i < end; i++) jobs[i]();
        if (i < jobs.length) setTimeout(batch, 30);
      })();
    }).catch(() => {});
    api.setPlaces = on => { placeLabels.show = on; placeDots.show = on; };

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
            const pulse = RM ? 0 : (Math.sin((performance.now() - t0) / 380) + 1) / 2;
            return (big ? 13 : 10) + (selected === id.slice(2) || big ? pulse * 4 : 0);
          }, false),
          color: color(css), outlineColor: color('#ffffff', 0.95), outlineWidth: 2.5,
          heightReference: C.HeightReference.CLAMP_TO_GROUND, disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
        label: {
          text: label, font: `800 13px ${FONT}`, fillColor: color('#ffffff'), outlineColor: color('#2a0f4a'), outlineWidth: 3,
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
        const want_n = w.state === 'live' ? 1 + Math.min(4, Math.floor(Math.log10(1 + w.traffic))) : w.state === 'ok' ? 1 : 0;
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
      viewer.targetFrameRate = [...want.values()].some(w => w.state === 'live') || spin ? 30 : 20;
    };

    /* ---------- 交互 ---------- */
    let spin = !RM, idleAt = 0;
    const h = new C.ScreenSpaceEventHandler(scene.canvas);
    const touch = () => { idleAt = performance.now(); userMoved = true; };
    ['pointerdown', 'wheel', 'touchstart'].forEach(ev => scene.canvas.addEventListener(ev, touch, { passive: true }));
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
      const hgt = Math.max(2500, Math.min(cur * 0.35, n ? 60000 : cur * 0.35));
      flyOblique(target, hgt);
    }, C.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    // 斜着看过去：相机放在目标南边一点，俯角 35°，山的起伏才看得出来
    function flyOblique(carto, height) {
      const back = height / Math.tan(C.Math.toRadians(35)) / 6378137;
      camera.flyTo({
        destination: C.Cartesian3.fromRadians(carto.longitude, carto.latitude - back, height + (carto.height || 0)),
        orientation: { heading: 0, pitch: C.Math.toRadians(-35), roll: 0 }, duration: 1.8,
      });
    }
    // 滚轮 / 触摸板缩放：全部自己处理，朝鼠标所在的位置平滑缩放
    //   鼠标滚轮：每格约 1.3 倍；触摸板双指上下滑动：同样处理
    //   触摸板双指捏合：Chrome / Edge 会变成 Ctrl+滚轮，数值小，灵敏度调高；并阻止浏览器缩放整个网页
    //   （触摸屏的双指捏合仍交给 Cesium 原生处理）
    scene.screenSpaceCameraController.zoomEventTypes = [C.CameraEventType.RIGHT_DRAG, C.CameraEventType.PINCH];
    const MIN_DIST = 400; // 最远距离 maxH 由 refit() 按地图区大小算
    let zoomLog = 0, zoomX = 0, zoomY = 0;
    container.addEventListener('wheel', e => {
      e.preventDefault(); e.stopPropagation();
      touch();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1;
      const k = e.ctrlKey ? 0.012 : 0.0026;
      zoomLog += Math.max(-1.2, Math.min(1.2, -e.deltaY * unit * k));
      const r = scene.canvas.getBoundingClientRect();
      zoomX = e.clientX - r.left; zoomY = e.clientY - r.top;
    }, { passive: false, capture: true });
    const tmpDir = new C.Cartesian3();
    function zoomAtCursor(factor) {
      const h = camera.positionCartographic.height;
      if (factor < 1 && h > maxH) return;
      const pos = new C.Cartesian2(zoomX, zoomY);
      const ray = camera.getPickRay(pos);
      const target = (ray && globe.pick(ray, scene)) || camera.pickEllipsoid(pos);
      if (!target) { if (factor > 1) camera.zoomIn(h * (1 - 1 / factor)); else camera.zoomOut(h * (1 / factor - 1)); return; }
      const dist = C.Cartesian3.distance(camera.positionWC, target);
      let move = dist * (1 - 1 / factor);                    // 正数靠近，负数远离
      if (move > 0) move = Math.min(move, dist - MIN_DIST);
      if (move <= 0 && factor > 1) return;
      C.Cartesian3.normalize(C.Cartesian3.subtract(target, camera.positionWC, tmpDir), tmpDir);
      camera.move(tmpDir, move);
    }
    scene.preUpdate.addEventListener(() => {
      if (Math.abs(zoomLog) < 1e-4) { zoomLog = 0; return; }
      const step = zoomLog * (RM ? 1 : 0.28);                // 每帧走剩下的 28%，平滑停下
      zoomLog -= step;
      zoomAtCursor(Math.exp(step));
    });

    scene.preUpdate.addEventListener((s, time) => {
      if (!spin || performance.now() - idleAt < 4000) return;
      if (camera.positionCartographic.height < 5e6) return;
      camera.rotate(C.Cartesian3.UNIT_Z, -0.0009);
    });

    api.focus = function (name) {
      const n = nodes.get(name); if (!n) return;
      touch();
      const c = C.Cartographic.fromCartesian(n.ent.position.getValue(C.JulianDate.now()));
      const height = Math.max(camera.positionCartographic.height, 6e6);
      camera.flyTo({ destination: C.Cartesian3.fromRadians(c.longitude, c.latitude - 0.12, Math.min(height, 1.4e7)), duration: 1.4 });
    };
    api.home = function () {
      touch();
      if (!me) return;
      userMoved = false; // 回到全貌后，地图区大小变了也会自动重新适配
      camera.flyTo({ destination: C.Cartesian3.fromDegrees(me.ll[0], me.ll[1], fitHeight()), orientation: { heading: 0, pitch: C.Math.toRadians(-90), roll: 0 }, duration: 1.6 });
    };
    api.zoom = function (dir) { touch(); const hgt = camera.positionCartographic.height; if (dir > 0) camera.zoomIn(hgt * 0.45); else camera.zoomOut(hgt * 0.8); };
    api.toggleSpin = function () { spin = !spin; idleAt = 0; return spin; };
    api.spinning = () => spin;
    api.setOnline = function (on) {
      if (on === online) return;
      online = on;
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.add(satLayer(on));
      viewer.terrainProvider = terrain(on);
    };
    return api;
  };
})();
