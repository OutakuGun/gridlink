// 全球拓扑地球（Canvas 2D，无依赖）。
// 节点 = 服务器（按城市 / 经纬度放置，没设位置的放在“我的位置”附近）；
// 连线 = 我 → 跳板机 → 目标 的真实链路；已连接的线路上数据包的数量和速度跟随真实流量。
(function () {
  'use strict';
  const D = Math.PI / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const vec = (lat, lon) => { const p = lat * D, l = lon * D; return [Math.cos(p) * Math.sin(l), Math.sin(p), Math.cos(p) * Math.cos(l)]; };
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const angle = (a, b) => Math.acos(clamp(dot3(a, b), -1, 1));
  function slerp(a, b, t) {
    const d = angle(a, b); if (d < 1e-6) return a.slice();
    const s = Math.sin(d), k1 = Math.sin((1 - t) * d) / s, k2 = Math.sin(t * d) / s;
    return [a[0] * k1 + b[0] * k2, a[1] * k1 + b[1] * k2, a[2] * k1 + b[2] * k2];
  }
  function buildArc(a, b, n = 44) {
    const d = angle(a, b), h = Math.min(.42, .04 + d * .17), pts = [];
    for (let i = 0; i <= n; i++) { const t = i / n, p = slerp(a, b, t), k = 1 + h * Math.sin(Math.PI * t); pts.push([p[0] * k, p[1] * k, p[2] * k]); }
    return pts;
  }
  function hash(s) { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
  const RANK = { unknown: 0, via: 1, down: 2, ok: 3, connecting: 4, live: 5 };
  const COL = { live: '#3cff8e', connecting: '#ffbf3c', ok: '#1ee3ff', down: '#ff3f6c', via: '#5f8796', unknown: '#5f8796' };

  window.Globe = function (canvas) {
    const g = canvas.getContext('2d');
    const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const G = { rot: 0, tilt: .42, spin: !RM, drag: null, last: 0, idle: 0, target: null, W: 0, H: 0, R: 0, cx: 0, cy: 0, cr: 1, sr: 0, ct: 1, st: 0 };
    let me = null, nodes = [], segs = [], selected = null, first = true;
    const api = { onSelect: null };

    const FIB = [];
    { const N = 720, ga = Math.PI * (3 - Math.sqrt(5)); for (let i = 0; i < N; i++) { const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(1 - y * y), th = ga * i; FIB.push([Math.cos(th) * r, y, Math.sin(th) * r]); } }
    const GRAT = [];
    for (let la = -60; la <= 60; la += 30) { const a = []; for (let lo = -180; lo <= 180; lo += 6) a.push(vec(la, lo)); GRAT.push(a); }
    for (let lo = -180; lo < 180; lo += 30) { const a = []; for (let la = -90; la <= 90; la += 6) a.push(vec(la, lo)); GRAT.push(a); }

    function resize() {
      const r = canvas.getBoundingClientRect(); if (!r.width || !r.height) return;
      const dpr = Math.min(devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      G.W = r.width; G.H = r.height; G.R = Math.min(r.width * .34, r.height * .4); G.cx = r.width / 2; G.cy = r.height * .53;
      draw(performance.now());
    }
    new ResizeObserver(resize).observe(canvas.parentElement);
    const trig = () => { G.cr = Math.cos(G.rot); G.sr = Math.sin(G.rot); G.ct = Math.cos(G.tilt); G.st = Math.sin(G.tilt); };
    function P(v) {
      const x = v[0] * G.cr + v[2] * G.sr, z1 = -v[0] * G.sr + v[2] * G.cr;
      const y = v[1] * G.ct - z1 * G.st, z = v[1] * G.st + z1 * G.ct;
      return [G.cx + x * G.R, G.cy - y * G.R, z, x * x + y * y];
    }
    const vis = p => p[2] > 0 || p[3] > 1;
    function strokeVisible(pts, front) {
      let open = false; g.beginPath();
      for (const v of pts) { const p = P(v); const ok = front ? p[2] > 0 : vis(p); if (ok) { if (open) g.lineTo(p[0], p[1]); else g.moveTo(p[0], p[1]); open = true; } else open = false; }
      g.stroke();
    }
    const lonOf = v => Math.atan2(v[0], v[2]);

    // d = { me:{name,lat,lon}, hosts:[{name,lat,lon,jump}], stateOf(name), traffic:{name: B/s}, selected }
    api.setData = function (d) {
      if (!d.me) return;
      me = { name: d.me.name, v: vec(d.me.lat, d.me.lon), isMe: true };
      const place = (name, h) => {
        if (h && typeof h.lat === 'number' && typeof h.lon === 'number') return vec(h.lat, h.lon);
        const k = hash(name), a = (k % 360) * D, r = 3 + ((k >>> 9) % 40) / 10;
        return vec(clamp(d.me.lat + Math.sin(a) * r, -85, 85), d.me.lon + Math.cos(a) * r / Math.max(.25, Math.cos(d.me.lat * D)));
      };
      nodes = d.hosts.map(h => ({ name: h.name, v: place(h.name, h), st: d.stateOf(h.name) }));
      const byName = Object.fromEntries(nodes.map(n => [n.name, n]));
      const segMap = new Map();
      for (const h of d.hosts) {
        const chain = [];
        let cur = h, guard = 0;
        while (cur && guard++ < 6) {
          chain.unshift(cur.name);
          if (!cur.jump) break;
          const j = d.hosts.find(x => x.name === cur.jump);
          if (!j) {
            if (!byName[cur.jump]) { const n = { name: cur.jump, v: place(cur.jump, null), st: 'via', adhoc: true }; nodes.push(n); byName[cur.jump] = n; }
            chain.unshift(cur.jump); break;
          }
          if (chain.includes(j.name)) break;
          cur = j;
        }
        const pts = [me, ...chain.map(n => byName[n])];
        const st = d.stateOf(h.name), tr = (d.traffic && d.traffic[h.name]) || 0;
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1], key = a.name + '>' + b.name;
          let s = segMap.get(key);
          if (!s) { s = { a, b, state: 'unknown', traffic: 0, sel: false, off: (hash(key) % 1000) / 1000, pts: angle(a.v, b.v) > 1.2 * D ? buildArc(a.v, b.v) : null }; segMap.set(key, s); }
          if (RANK[st] > RANK[s.state]) s.state = st;
          s.traffic += tr;
          if (h.name === d.selected) s.sel = true;
        }
      }
      segs = [...segMap.values()];
      selected = d.selected;
      if (first) { G.rot = -lonOf(me.v); first = false; }
      if (RM) draw(performance.now());
    };
    api.focus = function (name) {
      const n = nodes.find(x => x.name === name); if (!n) return;
      G.target = -lonOf(n.v); G.idle = performance.now();
    };
    api.toggleSpin = function () { G.spin = !G.spin; return G.spin; };
    api.spinning = () => G.spin;

    function draw(t) {
      const { W, H, R, cx, cy } = G; if (!W || !me) return;
      trig();
      g.clearRect(0, 0, W, H);
      let gr = g.createRadialGradient(cx, cy, R * .85, cx, cy, R * 1.35);
      gr.addColorStop(0, 'rgba(30,227,255,.16)'); gr.addColorStop(1, 'rgba(30,227,255,0)');
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R * 1.35, 0, Math.PI * 2); g.fill();
      gr = g.createRadialGradient(cx - R * .3, cy - R * .35, R * .1, cx, cy, R);
      gr.addColorStop(0, '#0a2230'); gr.addColorStop(1, '#03080d');
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
      g.strokeStyle = 'rgba(30,227,255,.45)'; g.lineWidth = 1; g.stroke();
      g.strokeStyle = 'rgba(30,227,255,.09)'; g.lineWidth = .8;
      GRAT.forEach(a => strokeVisible(a, true));
      g.fillStyle = '#1ee3ff';
      for (const v of FIB) { const p = P(v); if (p[2] > 0) { g.globalAlpha = .08 + p[2] * .32; g.fillRect(p[0] - .6, p[1] - .6, 1.3, 1.3); } }
      g.globalAlpha = 1;
      // 轨道环
      g.save(); g.translate(cx, cy); g.rotate(-.28);
      g.setLineDash([2, 7]); g.lineDashOffset = -t * .02;
      g.strokeStyle = 'rgba(60,255,142,.32)'; g.beginPath(); g.ellipse(0, 0, R * 1.22, R * .3, 0, 0, Math.PI * 2); g.stroke();
      g.setLineDash([]);
      const oa = t * .00025; g.fillStyle = '#3cff8e'; g.beginPath(); g.arc(Math.cos(oa) * R * 1.22, Math.sin(oa) * R * .3, 2.2, 0, Math.PI * 2); g.fill();
      g.restore();
      g.strokeStyle = 'rgba(30,227,255,.25)';
      for (let i = 0; i < 72; i++) { const a = i / 72 * Math.PI * 2, r1 = R * 1.06, r2 = R * (i % 6 ? 1.085 : 1.12); g.beginPath(); g.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); g.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2); g.stroke(); }

      // 链路
      for (const s of segs) {
        if (!s.pts) continue;
        const st = s.state;
        if (st === 'down' || st === 'unknown' || st === 'via') g.setLineDash(st === 'down' ? [3, 4] : [2, 5]);
        if (st === 'connecting') { g.setLineDash([6, 5]); g.lineDashOffset = -t * .04; }
        const alpha = s.sel ? .95 : st === 'live' ? .7 : st === 'ok' ? .35 : st === 'down' ? .6 : .3;
        g.strokeStyle = COL[st]; g.globalAlpha = alpha; g.lineWidth = s.sel ? 1.6 : 1;
        strokeVisible(s.pts, false);
        g.globalAlpha = 1; g.setLineDash([]); g.lineDashOffset = 0;
        if (st !== 'live' && st !== 'ok') continue;
        // 数据包：已连接时按流量 1～5 个、速度更快；只是可达时 1 个慢速
        const n = s.pts.length - 1;
        const cnt = st === 'live' ? 1 + Math.min(4, Math.floor(Math.log10(1 + s.traffic))) : 1;
        const speed = st === 'live' ? .00012 + Math.min(.0006, s.traffic / 5e6) : .00005;
        g.globalCompositeOperation = 'lighter';
        const rgb = st === 'live' ? '60,255,142' : '30,227,255';
        for (let k = 0; k < cnt; k++) {
          const ph = (RM ? (k / cnt + s.off) : (t * speed + s.off + k / cnt)) % 1;
          const dir = k % 2 ? 1 - ph : ph;
          const p = P(s.pts[Math.round(dir * n)]); if (!vis(p)) continue;
          g.fillStyle = `rgba(${rgb},.25)`; g.beginPath(); g.arc(p[0], p[1], 4.5, 0, Math.PI * 2); g.fill();
          g.fillStyle = `rgb(${rgb})`; g.beginPath(); g.arc(p[0], p[1], 1.6, 0, Math.PI * 2); g.fill();
        }
        g.globalCompositeOperation = 'source-over';
      }

      // 节点
      const labels = [];
      g.font = '10px "Cascadia Mono", Consolas, monospace';
      const many = nodes.length > 14;
      const label = (p, txt, col, strong) => {
        let lx = p[0] + 9, ly = p[1] - 6;
        while (labels.some(l => Math.abs(l[1] - ly) < 12 && Math.abs(l[0] - lx) < 120)) ly += 12;
        labels.push([lx, ly]);
        if (ly !== p[1] - 6) { g.strokeStyle = 'rgba(95,135,150,.5)'; g.lineWidth = 1; g.beginPath(); g.moveTo(p[0] + 3, p[1]); g.lineTo(lx - 2, ly - 3); g.stroke(); }
        const w = g.measureText(txt).width;
        g.fillStyle = 'rgba(3,6,10,.78)'; g.fillRect(lx - 3, ly - 9, w + 6, 12);
        g.fillStyle = strong ? '#eafcff' : col; g.fillText(txt, lx, ly);
      };
      const mp = P(me.v);
      if (mp[2] > 0) {
        g.strokeStyle = '#3cff8e'; g.lineWidth = 1.3; g.strokeRect(mp[0] - 5, mp[1] - 5, 10, 10);
        g.fillStyle = '#3cff8e'; g.fillRect(mp[0] - 1.5, mp[1] - 1.5, 3, 3);
        label(mp, '我 · ' + me.name, '#3cff8e', false);
      }
      for (const n of nodes) {
        const p = P(n.v); if (p[2] <= 0) continue;
        const col = COL[n.st] || COL.unknown, sel = n.name === selected;
        if (n.st === 'via' || n.st === 'unknown') { g.strokeStyle = col; g.lineWidth = 1; g.beginPath(); g.arc(p[0], p[1], sel ? 3.6 : 2.6, 0, Math.PI * 2); g.stroke(); }
        else { g.fillStyle = col; g.beginPath(); g.arc(p[0], p[1], sel ? 3.6 : 2.6, 0, Math.PI * 2); g.fill(); }
        if (sel || n.st === 'down' || n.st === 'live') {
          const pulse = RM ? .5 : (t / 1400) % 1;
          g.strokeStyle = col; g.globalAlpha = 1 - pulse; g.lineWidth = 1; g.beginPath(); g.arc(p[0], p[1], 4 + pulse * 14, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1;
        }
        if (!many || sel || n.st === 'live' || n.st === 'down') label(p, n.name, col, sel);
      }
    }

    function frame(t) {
      requestAnimationFrame(frame);
      if (document.hidden || t - G.last < 33) return;
      const dt = Math.min(100, t - G.last); G.last = t;
      if (!G.drag) {
        if (G.target !== null) {
          const d = ((G.target - G.rot) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
          if (Math.abs(d) < .002) G.target = null; else G.rot += d * Math.min(1, dt * .004);
        } else if (G.spin && t - G.idle > 2500) G.rot += dt * .00005;
      }
      draw(t);
    }
    canvas.addEventListener('pointerdown', e => { G.drag = { x: e.clientX, y: e.clientY, rot: G.rot, tilt: G.tilt, moved: false }; canvas.setPointerCapture(e.pointerId); G.target = null; });
    canvas.addEventListener('pointermove', e => {
      if (!G.drag) return;
      const dx = e.clientX - G.drag.x, dy = e.clientY - G.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) G.drag.moved = true;
      G.rot = G.drag.rot + dx * .006; G.tilt = clamp(G.drag.tilt + dy * .004, -.2, 1.1);
      if (RM) draw(performance.now());
    });
    canvas.addEventListener('pointerup', e => {
      const d = G.drag; G.drag = null; G.idle = performance.now();
      if (!d || d.moved) return;
      const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      let best = null, bd = 14;
      for (const n of nodes) { if (n.adhoc) continue; const p = P(n.v); if (p[2] <= 0) continue; const dd = Math.hypot(p[0] - mx, p[1] - my); if (dd < bd) { bd = dd; best = n; } }
      if (best && api.onSelect) api.onSelect(best.name);
    });
    if (!RM) requestAnimationFrame(frame);
    resize();
    return api;
  };
})();
