// 界面特效（深空）：全屏星空（闪烁、缓慢漂移、偶尔流星）、光标星尘、连接成功迸出星光、按钮涟漪，以及吉祥物「小 G」。
// 档位（本机记住）：full 全部 / lite 精简（星星少、低帧率、无星尘和流星）/ off 关闭（静止星空）
(function () {
  'use strict';
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const STAR_TINT = ['#ffffff', '#ffffff', '#ffffff', '#dfeaff', '#cfe6ff', '#d6f9ff', '#e8f0ff'];
  const SPARK = ['#5cf2ff', '#3d9bff', '#7fa6ff', '#2ee6b6', '#ffffff', '#ffd27a'];
  let mode = 'full';
  try { mode = localStorage.getItem('gl_fx') || (RM ? 'off' : 'full'); } catch { /* */ }
  const root = document.documentElement;
  const dpr = () => Math.min(devicePixelRatio || 1, 2);

  /* ---------- 全屏星空 ---------- */
  const bg = document.getElementById('fxbg'), bctx = bg.getContext('2d');
  let stars = [], W = innerWidth, H = innerHeight, bgLast = 0, meteor = null;
  function sizeBg() {
    W = innerWidth; H = innerHeight;
    bg.width = W * dpr(); bg.height = H * dpr(); bctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    const n = Math.round(W * H / (mode === 'lite' ? 9000 : 4200));
    stars = Array.from({ length: n }, () => {
      const big = Math.random() > 0.94;
      return { x: Math.random() * W, y: Math.random() * H, r: big ? 0.9 + Math.random() * 1.2 : 0.2 + Math.random() * 0.75, p: Math.random() * 6.28, s: 0.3 + Math.random() * 1.5, c: STAR_TINT[Math.floor(Math.random() * STAR_TINT.length)], z: 0.15 + Math.random() * 0.85 };
    });
    drawBg(performance.now(), 0);
  }
  function drawBg(t, dt) {
    bctx.clearRect(0, 0, W, H);
    const drift = mode === 'off' ? 0 : dt * 0.003; // 很慢地向左漂，近的快远的慢，有纵深感
    for (const s of stars) {
      s.x -= drift * s.z; if (s.x < -3) s.x = W + 3;
      const a = mode === 'off' ? 0.7 : 0.28 + 0.72 * Math.abs(Math.sin(s.p + t / 1000 * s.s));
      bctx.globalAlpha = a; bctx.fillStyle = s.c;
      bctx.beginPath(); bctx.arc(s.x, s.y, s.r, 0, 6.283); bctx.fill();
      if (s.r > 1.3 && a > 0.7) { bctx.globalAlpha = a * 0.45; bctx.fillRect(s.x - 6, s.y - 0.35, 12, 0.7); bctx.fillRect(s.x - 0.35, s.y - 6, 0.7, 12); }
    }
    if (meteor) {
      const k = (t - meteor.t0) / 1200;
      if (k > 1) meteor = null;
      else {
        const x = meteor.x + meteor.dx * k, y = meteor.y + meteor.dy * k;
        const g = bctx.createLinearGradient(x, y, x - meteor.dx * 0.32, y - meteor.dy * 0.32);
        g.addColorStop(0, 'rgba(255,255,255,.95)'); g.addColorStop(0.35, 'rgba(92,242,255,.5)'); g.addColorStop(1, 'rgba(61,155,255,0)');
        bctx.globalAlpha = 1 - k; bctx.strokeStyle = g; bctx.lineWidth = 1.8;
        bctx.beginPath(); bctx.moveTo(x, y); bctx.lineTo(x - meteor.dx * 0.32, y - meteor.dy * 0.32); bctx.stroke();
      }
    }
    bctx.globalAlpha = 1;
  }
  function bgLoop(t) {
    requestAnimationFrame(bgLoop);
    if (mode === 'off' || document.hidden) return;
    if (t - bgLast < (mode === 'lite' ? 160 : 80)) return; // 星空每秒 12 帧就够了
    const dt = Math.min(200, t - (bgLast || t)); bgLast = t;
    if (mode === 'full' && !meteor && Math.random() < 0.005) meteor = { x: W * (0.3 + Math.random() * 0.7), y: Math.random() * H * 0.45, dx: -(300 + Math.random() * 260), dy: 130 + Math.random() * 110, t0: t };
    drawBg(t, dt);
  }

  /* ---------- 前景：光标星尘 + 连接成功的星光 ---------- */
  const fg = document.getElementById('fxfg'), fctx = fg.getContext('2d');
  let parts = [], fgRun = false;
  function sizeFg() { fg.width = innerWidth * dpr(); fg.height = innerHeight * dpr(); fctx.setTransform(dpr(), 0, 0, dpr(), 0, 0); }
  addEventListener('resize', () => { sizeBg(); sizeFg(); });
  function star4(ctx, r) { ctx.beginPath(); for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4, rr = i % 2 ? r * 0.28 : r; ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }
  function heart(ctx, r) { ctx.beginPath(); ctx.moveTo(0, r * 0.35); ctx.bezierCurveTo(-r * 1.2, -r * 0.4, -r * 0.4, -r * 1.2, 0, -r * 0.45); ctx.bezierCurveTo(r * 0.4, -r * 1.2, r * 1.2, -r * 0.4, 0, r * 0.35); ctx.fill(); }
  function fgLoop() {
    fctx.clearRect(0, 0, innerWidth, innerHeight);
    parts = parts.filter(p => (p.life -= p.decay) > 0);
    fctx.globalCompositeOperation = 'lighter';
    for (const p of parts) {
      p.vy += p.g; p.vx *= 0.975; p.vy *= 0.975; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      fctx.save(); fctx.translate(p.x, p.y); fctx.rotate(p.rot); fctx.globalAlpha = Math.min(1, p.life * 1.5); fctx.fillStyle = p.c;
      if (p.k === 'star') star4(fctx, p.r); else if (p.k === 'heart') heart(fctx, p.r);
      else { fctx.beginPath(); fctx.arc(0, 0, p.r, 0, 6.283); fctx.fill(); }
      fctx.restore();
    }
    fctx.globalCompositeOperation = 'source-over';
    if (parts.length) requestAnimationFrame(fgLoop); else { fgRun = false; fctx.clearRect(0, 0, innerWidth, innerHeight); }
  }
  function spawn(p) { if (parts.length > 420) return; parts.push(p); if (!fgRun) { fgRun = true; requestAnimationFrame(fgLoop); } }
  let lastTrail = 0;
  addEventListener('pointermove', e => {
    if (mode !== 'full' || e.pointerType === 'touch') return;
    if (e.target.closest && e.target.closest('.tbody,.sheet,input,textarea')) return; // 终端和弹窗上不留星尘
    const now = performance.now(); if (now - lastTrail < 34) return; lastTrail = now;
    spawn({ k: Math.random() < 0.5 ? 'star' : 'dot', x: e.clientX, y: e.clientY, vx: (Math.random() - 0.5) * 0.7, vy: (Math.random() - 0.5) * 0.7 + 0.15, g: 0.008, r: 1.4 + Math.random() * 2.2, rot: Math.random() * 3, vr: 0.04, life: 1, decay: 0.03, c: SPARK[Math.floor(Math.random() * SPARK.length)] });
  }, { passive: true });
  function confetti(x, y, n = 70) {
    if (mode === 'off') return;
    if (mode === 'lite') n = Math.round(n / 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 6.5;
      spawn({ k: i % 7 === 0 ? 'heart' : i % 2 ? 'star' : 'dot', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 2, g: 0.06, r: 2 + Math.random() * 4, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.25, life: 1, decay: 0.011 + Math.random() * 0.01, c: SPARK[i % SPARK.length] });
    }
  }
  function burst(x, y, kind = 'star', n = 12) {
    if (mode === 'off') return;
    for (let i = 0; i < n; i++) spawn({ k: kind, x, y, vx: (Math.random() - 0.5) * 3, vy: -1.2 - Math.random() * 2.2, g: 0.03, r: 3 + Math.random() * 3, rot: 0, vr: 0.05, life: 1, decay: 0.016, c: SPARK[i % SPARK.length] });
  }

  /* ---------- 按钮涟漪 ---------- */
  document.addEventListener('pointerdown', e => {
    if (mode === 'off') return;
    const b = e.target.closest && e.target.closest('.btn,.chip,.seg button,.tab,.mctl button');
    if (!b) return;
    const r = b.getBoundingClientRect(), s = document.createElement('span');
    const d = Math.max(r.width, r.height) * 2.2;
    s.className = 'rip'; s.style.cssText = `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px`;
    b.appendChild(s); setTimeout(() => s.remove(), 650);
  });

  /* ---------- 吉祥物「小 G」 ---------- */
  const mascots = () => document.querySelectorAll('.mascot');
  let moodTimer = null;
  function mood(m, ms = 1800) {
    if (window.Astro) window.Astro.mood(m, ms); // 3D 小 G 的表情和动作
    clearTimeout(moodTimer);
    mascots().forEach(el => { el.dataset.mood = m; });
    if (m !== 'idle' && ms) moodTimer = setTimeout(() => mascots().forEach(el => { el.dataset.mood = 'idle'; }), ms);
  }
  setInterval(() => { if (mode === 'off') return; mascots().forEach(el => { el.classList.add('blink'); setTimeout(() => el.classList.remove('blink'), 160); }); }, 3800);
  addEventListener('pointermove', e => {
    if (mode === 'off') return;
    mascots().forEach(el => {
      const r = el.getBoundingClientRect(); if (!r.width) return;
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 300);
      el.style.setProperty('--lx', (dx / d * 2.2 * k).toFixed(2) + 'px');
      el.style.setProperty('--ly', (dy / d * 1.8 * k).toFixed(2) + 'px');
    });
  }, { passive: true });

  function setMode(m) {
    mode = m; root.dataset.fx = m;
    try { localStorage.setItem('gl_fx', m); } catch { /* */ }
    if (m === 'off') parts = [];
    sizeBg(); sizeFg();
  }
  root.dataset.fx = mode;
  sizeBg(); sizeFg(); requestAnimationFrame(bgLoop);
  window.FX = { confetti, burst, mood, setMode, get mode() { return mode; } };
})();
