// 界面特效：樱花飘落（后景 + 少量前景）、光标花瓣拖尾、连接成功撒花、按钮涟漪，以及吉祥物「小 G」。
// 档位（本机记住）：full 全部 / lite 精简（花瓣少、低帧率、无拖尾和前景）/ off 关闭
(function () {
  'use strict';
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PINKS = ['#ffd1e4', '#ffb8d6', '#ff9ec7', '#ffc4dc', '#ffe3ee'];
  const CONF = ['#ff8fc0', '#f0609e', '#ffb8d6', '#c9a7ff', '#7fd8ff', '#ffd27a'];
  let mode = 'full';
  try { mode = localStorage.getItem('gl_fx') || (RM ? 'off' : 'full'); } catch { /* */ }
  const root = document.documentElement;
  const dpr = () => Math.min(devicePixelRatio || 1, 2);

  /* ---------- 花瓣贴图（预先画好，绘制时只做变换） ---------- */
  function petalSprite(size, c1, c2) {
    const s = Math.ceil(size * 2.4), cv = document.createElement('canvas');
    cv.width = cv.height = s;
    const g = cv.getContext('2d');
    g.translate(s / 2, s / 2);
    const r = size;
    const grad = g.createLinearGradient(0, -r, 0, r);
    grad.addColorStop(0, c1); grad.addColorStop(1, c2);
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, r);                                         // 花瓣根部
    g.bezierCurveTo(-r * 0.95, r * 0.35, -r * 0.8, -r * 0.75, -r * 0.18, -r * 0.92);
    g.lineTo(0, -r * 0.62);                                 // 樱花瓣尖端的小缺口
    g.lineTo(r * 0.18, -r * 0.92);
    g.bezierCurveTo(r * 0.8, -r * 0.75, r * 0.95, r * 0.35, 0, r);
    g.fill();
    g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = Math.max(0.6, r * 0.06);
    g.beginPath(); g.moveTo(0, r * 0.8); g.quadraticCurveTo(r * 0.05, 0, 0, -r * 0.45); g.stroke();
    return cv;
  }
  const SPRITES = [petalSprite(9, '#ffe3ee', '#ff9ec7'), petalSprite(9, '#fff0f6', '#ffb8d6'), petalSprite(9, '#ffd1e4', '#f58bbd'), petalSprite(9, '#ffffff', '#ffc4dc')];
  function newPetal(w, h, top, big) {
    return {
      x: Math.random() * w, y: top ? -20 - Math.random() * h * 0.3 : Math.random() * h,
      s: big ? 1.6 + Math.random() * 1.2 : 0.55 + Math.random() * 0.75,
      vy: (big ? 0.35 : 0.45) + Math.random() * 0.7, amp: 0.4 + Math.random() * 1.1, fr: 0.0006 + Math.random() * 0.0012,
      ph: Math.random() * 6.28, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.02, fl: 0.001 + Math.random() * 0.002,
      img: SPRITES[Math.floor(Math.random() * SPRITES.length)], a: big ? 0.5 : 0.65 + Math.random() * 0.35,
    };
  }
  function drawPetal(ctx, p, t) {
    const flip = Math.cos(t * p.fl + p.ph); // 翻转：左右压扁
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.scale(p.s * (0.25 + 0.75 * Math.abs(flip)), p.s);
    ctx.globalAlpha = p.a;
    ctx.drawImage(p.img, -p.img.width / 2, -p.img.height / 2);
    ctx.restore();
  }
  function stepPetal(p, dt, t, w, h, wind) {
    p.y += p.vy * dt * 0.06;
    p.x += (Math.sin(t * p.fr + p.ph) * p.amp + wind) * dt * 0.06;
    p.rot += p.vr * dt * 0.06;
    if (p.y > h + 30 || p.x < -40 || p.x > w + 40) Object.assign(p, newPetal(w, h, true, p.s > 1.5), { x: Math.random() * w });
  }

  /* ---------- 后景：樱花飘落 ---------- */
  const bg = document.getElementById('fxbg'), bctx = bg.getContext('2d');
  let petals = [], bgLast = 0, W = innerWidth, H = innerHeight;
  const countFor = m => (m === 'off' ? 0 : Math.round(Math.min(70, W * H / (m === 'lite' ? 70000 : 26000))));
  function sizeBg() {
    W = innerWidth; H = innerHeight;
    bg.width = W * dpr(); bg.height = H * dpr(); bctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    const n = countFor(mode);
    while (petals.length < n) petals.push(newPetal(W, H, false, false));
    petals.length = n;
    bctx.clearRect(0, 0, W, H);
    for (const p of petals) drawPetal(bctx, p, performance.now());
  }
  const wind = t => Math.sin(t / 7000) * 0.35 + 0.25; // 微风，缓慢变化
  function bgLoop(t) {
    requestAnimationFrame(bgLoop);
    if (mode === 'off' || document.hidden) return;
    const gap = mode === 'lite' ? 66 : 33;
    if (t - bgLast < gap) return;
    const dt = Math.min(100, t - bgLast); bgLast = t;
    bctx.clearRect(0, 0, W, H);
    const wd = wind(t);
    for (const p of petals) { stepPetal(p, dt, t, W, H, wd); drawPetal(bctx, p, t); }
  }
  addEventListener('resize', () => { sizeBg(); sizeFg(); });

  /* ---------- 前景：几片大花瓣 + 拖尾 + 撒花 ---------- */
  const fg = document.getElementById('fxfg'), fctx = fg.getContext('2d');
  let front = [], parts = [], fgLast = 0;
  function sizeFg() {
    fg.width = innerWidth * dpr(); fg.height = innerHeight * dpr(); fctx.setTransform(dpr(), 0, 0, dpr(), 0, 0);
    const n = mode === 'full' ? 5 : 0;
    while (front.length < n) front.push(newPetal(innerWidth, innerHeight, false, true));
    front.length = n;
  }
  function star(ctx, r) { ctx.beginPath(); for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5 - Math.PI / 2, rr = i % 2 ? r * 0.45 : r; ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); } ctx.closePath(); ctx.fill(); }
  function heart(ctx, r) { ctx.beginPath(); ctx.moveTo(0, r * 0.35); ctx.bezierCurveTo(-r * 1.2, -r * 0.4, -r * 0.4, -r * 1.2, 0, -r * 0.45); ctx.bezierCurveTo(r * 0.4, -r * 1.2, r * 1.2, -r * 0.4, 0, r * 0.35); ctx.fill(); }
  // 终端和打开的弹窗上不画前景花瓣（不挡文字）；区域每 300ms 更新一次
  let quiet = [], quietAt = 0;
  function quietRects(t) {
    if (t - quietAt < 300) return quiet;
    quietAt = t;
    quiet = [];
    document.querySelectorAll('.tbody, .modal-back:not([hidden]) .sheet').forEach(el => { const r = el.getBoundingClientRect(); if (r.width && r.height) quiet.push(r); });
    return quiet;
  }
  function fgLoop(t) {
    requestAnimationFrame(fgLoop);
    if (document.hidden) return;
    if (!parts.length && !front.length) { if (fgLast) { fctx.clearRect(0, 0, innerWidth, innerHeight); fgLast = 0; } return; }
    if (t - fgLast < 16) return;
    const dt = Math.min(100, t - (fgLast || t)); fgLast = t;
    fctx.clearRect(0, 0, innerWidth, innerHeight);
    fctx.save();
    const q = quietRects(t);
    if (q.length) { fctx.beginPath(); fctx.rect(0, 0, innerWidth, innerHeight); for (const r of q) fctx.rect(r.left, r.top, r.width, r.height); fctx.clip('evenodd'); }
    drawFront(t, dt);
    fctx.restore();
  }
  function drawFront(t, dt) {
    const wd = wind(t);
    for (const p of front) { stepPetal(p, dt * 0.7, t, innerWidth, innerHeight, wd); drawPetal(fctx, p, t); }
    parts = parts.filter(p => (p.life -= p.decay) > 0);
    for (const p of parts) {
      p.vy += p.g; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      if (p.k === 'petal') { p.a = Math.min(1, p.life * 1.5); drawPetal(fctx, p, t); continue; }
      fctx.save(); fctx.translate(p.x, p.y); fctx.rotate(p.rot); fctx.globalAlpha = Math.min(1, p.life * 1.6); fctx.fillStyle = p.c;
      if (p.k === 'star') star(fctx, p.r); else if (p.k === 'heart') heart(fctx, p.r);
      else { fctx.beginPath(); fctx.arc(0, 0, p.r, 0, 6.283); fctx.fill(); }
      fctx.restore();
    }
  }
  const spawn = p => { if (parts.length < 400) parts.push(p); };
  const petalPart = (x, y, vx, vy, s, decay) => ({ k: 'petal', x, y, vx, vy, g: 0.05, s, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.15, life: 1, decay, img: SPRITES[Math.floor(Math.random() * SPRITES.length)], fl: 0.004 + Math.random() * 0.006, ph: Math.random() * 6.28, a: 1 });
  let lastTrail = 0;
  addEventListener('pointermove', e => {
    if (mode !== 'full' || e.pointerType === 'touch') return;
    if (e.target.closest && e.target.closest('.tbody,.sheet')) return; // 终端和弹窗上不拖尾
    const now = performance.now(); if (now - lastTrail < 40) return; lastTrail = now;
    if (Math.random() < 0.55) spawn(petalPart(e.clientX, e.clientY, (Math.random() - 0.5) * 0.8, 0.2 + Math.random() * 0.5, 0.45 + Math.random() * 0.35, 0.018));
    else spawn({ k: 'star', x: e.clientX, y: e.clientY, vx: (Math.random() - 0.5) * 0.8, vy: (Math.random() - 0.5) * 0.8, g: 0.01, r: 2 + Math.random() * 2, rot: 0, vr: 0.05, life: 1, decay: 0.035, c: CONF[Math.floor(Math.random() * CONF.length)] });
  }, { passive: true });
  function confetti(x, y, n = 64) {
    if (mode === 'off') return;
    if (mode === 'lite') n = Math.round(n / 2);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 2.5 + Math.random() * 6;
      if (i % 2 === 0) spawn(petalPart(x, y, Math.cos(a) * v, Math.sin(a) * v - 3.5, 0.7 + Math.random() * 0.6, 0.008 + Math.random() * 0.006));
      else spawn({ k: i % 3 ? 'heart' : 'star', x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 3.5, g: 0.14, r: 3.5 + Math.random() * 3.5, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, life: 1, decay: 0.01 + Math.random() * 0.008, c: CONF[i % CONF.length] });
    }
  }
  function burst(x, y, kind = 'heart', n = 10) {
    if (mode === 'off') return;
    for (let i = 0; i < n; i++) spawn({ k: kind, x, y, vx: (Math.random() - 0.5) * 3, vy: -1.5 - Math.random() * 2.5, g: 0.03, r: 4 + Math.random() * 3, rot: (Math.random() - 0.5) * 0.6, vr: 0, life: 1, decay: 0.016, c: CONF[i % 3] });
  }
  // 点空白处撒一小把花瓣
  document.addEventListener('pointerdown', e => {
    if (mode === 'off' || e.button !== 0) return;
    const el = e.target;
    if (el.closest && el.closest('button,input,select,textarea,.xterm,#globe,.hi,.tab,.modal-back,a,.splitter,.thead')) return;
    for (let i = 0; i < 7; i++) spawn(petalPart(e.clientX, e.clientY, (Math.random() - 0.5) * 4, -1 - Math.random() * 2.5, 0.5 + Math.random() * 0.4, 0.014));
  });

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
  sizeBg(); sizeFg();
  requestAnimationFrame(bgLoop); requestAnimationFrame(fgLoop);
  window.FX = { confetti, burst, mood, setMode, get mode() { return mode; } };
})();
