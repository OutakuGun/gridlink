// 小 G：3D 太空人（three.js，模型用代码搭出来，不需要外部文件）。
// 在整个屏幕里慢慢飞来飞去，用气泡说话：平时轮流说操作提示，连接成功/失败等时刻说对应的话。
// 画布不接收鼠标（不挡任何按钮）：悬停和点击按位置判断，点到小 G 身上且下面没有可点的东西时才算点了它。
// 对外：window.Astro.say(文字, 表情, 显示毫秒) / window.Astro.mood(表情, 毫秒)
// 表情：idle 平常 / happy 开心（翻跟头）/ love 喜欢（笑眼）/ sad 难过 / think 思考（转圈、天线快闪）
(function () {
  'use strict';
  const THREE = window.THREE;
  const cv = document.getElementById('astro');
  const bubble = document.getElementById('astroSay');
  const noop = { say() {}, mood() {} };
  if (!THREE || !cv || !bubble) { window.Astro = noop; return; }
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fxMode = () => (window.FX ? window.FX.mode : 'full');
  const SIZE = 170, HIT = 52; // 画布边长、点击判定半径（像素）

  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas: cv, alpha: true, antialias: true, powerPreference: 'low-power' }); }
  catch { cv.remove(); window.Astro = noop; return; }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(SIZE, SIZE, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  cv.style.width = cv.style.height = SIZE + 'px';

  /* ---------- 场景、灯光和环境反射（让清漆和面罩有真实的高光） ---------- */
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 50);
  camera.position.set(0, 0.1, 9);
  camera.lookAt(0, -0.15, 0);
  (function makeEnv() {
    const env = new THREE.Scene();
    const geo = new THREE.SphereGeometry(10, 32, 16), col = [];
    const top = new THREE.Color(0xdff6ff), mid = new THREE.Color(0x2a6fd6), bot = new THREE.Color(0x020814);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i) / 10; const c = y > 0 ? mid.clone().lerp(top, y) : mid.clone().lerp(bot, -y); col.push(c.r, c.g, c.b); }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    env.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true })));
    const box = (w, h, x, y, z, c) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: c, side: THREE.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); env.add(m); };
    box(6, 3, -4, 5, 5, 0xffffff); box(3, 6, 6, 1, 2, 0x8ff4ff); box(4, 2, 0, -3, 7, 0x4f8dff);
    const pm = new THREE.PMREMGenerator(renderer);
    scene.environment = pm.fromScene(env, 0.03).texture;
    pm.dispose();
  })();
  scene.add(new THREE.HemisphereLight(0xeaf6ff, 0x08142b, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.4); key.position.set(3, 5, 6); scene.add(key);
  const rimC = new THREE.PointLight(0x5cf2ff, 26, 14); rimC.position.set(-3.5, 1.8, -2.2); scene.add(rimC);
  const rimB = new THREE.PointLight(0x3d7bff, 18, 14); rimB.position.set(3.6, -1.6, -2.4); scene.add(rimB);

  /* ---------- 材质：清漆白壳 + 蓝色饰条 + 镜面面罩 ---------- */
  const M = {
    shell: new THREE.MeshPhysicalMaterial({ color: 0xf6faff, roughness: 0.32, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.16 }),
    soft: new THREE.MeshPhysicalMaterial({ color: 0xc9d7e7, roughness: 0.45, metalness: 0.1, clearcoat: 0.5 }),
    trim: new THREE.MeshPhysicalMaterial({ color: 0x3f8cff, roughness: 0.28, metalness: 0.2, clearcoat: 0.9, emissive: 0x0b2b66, emissiveIntensity: 0.35 }),
    visor: new THREE.MeshPhysicalMaterial({ color: 0x04121f, roughness: 0.04, metalness: 0.55, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.8 }),
    glow: new THREE.MeshBasicMaterial({ color: 0x6ff6ff }),
    white: new THREE.MeshBasicMaterial({ color: 0xffffff }),
    shine: new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.32, depthWrite: false }),
    amber: new THREE.MeshBasicMaterial({ color: 0xffd27a }),
  };
  const add = (geo, mat, x = 0, y = 0, z = 0, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); (parent || body).add(m); return m; };
  const glowTex = (() => { // 发光光晕贴图
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d'), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.25, 'rgba(140,245,255,.85)'); r.addColorStop(1, 'rgba(60,160,255,0)');
    g.fillStyle = r; g.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  const halo = (s, x, y, z, parent) => { const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0x8ff4ff, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })); sp.position.set(x, y, z); sp.scale.setScalar(s); (parent || body).add(sp); return sp; };

  /* ---------- 太空人（Q 版：大圆头盔、圆滚滚的身体） ---------- */
  const astro = new THREE.Group(); scene.add(astro);   // 整体：朝向、侧倾
  const body = new THREE.Group(); astro.add(body);     // 身体：上下浮动、翻跟头
  astro.scale.setScalar(0.92);
  const HY = 0.95; // 头盔中心高度
  add(new THREE.SphereGeometry(1, 64, 48), M.shell, 0, HY, 0).scale.set(1.04, 0.98, 1);
  // 面罩：蓝色边框 + 深色镜面 + 一道高光
  const seg = (r, a0, aw, t0, tw) => new THREE.SphereGeometry(r, 64, 40, Math.PI / 2 - a0, aw, Math.PI * t0, Math.PI * tw);
  add(seg(1.008, 0.98, 1.96, 0.25, 0.48), M.trim, 0, HY, 0).scale.set(1.04, 0.98, 1);
  add(seg(1.02, 0.86, 1.72, 0.28, 0.42), M.visor, 0, HY, 0).scale.set(1.04, 0.98, 1.02);
  add(new THREE.SphereGeometry(1.03, 32, 16, Math.PI / 2 - 0.66, 0.42, Math.PI * 0.31, Math.PI * 0.1), M.shine, 0, HY, 0).scale.set(1.04, 0.98, 1.03);
  // 脸：发光的大眼睛（带高光点）+ 小小的微笑；开心时变成弯弯的笑眼，难过时变成八字
  const face = new THREE.Group(); body.add(face); face.position.set(0, HY + 0.02, 0.99);
  const eyeGeo = new THREE.SphereGeometry(0.13, 24, 16);
  function eye(x) {
    const g = new THREE.Group(); g.position.set(x, 0.04, 0); face.add(g);
    const e = add(eyeGeo, M.glow, 0, 0, 0, g); e.scale.set(0.82, 1.12, 0.3);
    add(new THREE.SphereGeometry(0.035, 12, 8), M.white, -0.035, 0.055, 0.05, g);
    return g;
  }
  const eyeL = eye(-0.3), eyeR = eye(0.3);
  const smileGeo = new THREE.TorusGeometry(0.12, 0.035, 10, 24, Math.PI);
  const happyL = add(smileGeo, M.glow, -0.3, 0.02, 0.02, face), happyR = add(smileGeo, M.glow, 0.3, 0.02, 0.02, face);
  happyL.visible = happyR.visible = false;
  const mouth = add(new THREE.TorusGeometry(0.075, 0.02, 8, 18, Math.PI), M.glow, 0, -0.2, 0.02, face);
  mouth.rotation.z = Math.PI; // 弧口朝上 = 微笑
  // 耳机：两侧圆盘 + 发光环
  for (const s of [-1, 1]) {
    add(new THREE.CylinderGeometry(0.24, 0.24, 0.16, 32), M.trim, 1.03 * s, HY, 0).rotation.z = Math.PI / 2;
    add(new THREE.TorusGeometry(0.17, 0.03, 10, 28), M.glow, 1.12 * s, HY, 0).rotation.y = Math.PI / 2;
  }
  // 天线 + 发光球 + 光晕
  add(new THREE.CylinderGeometry(0.022, 0.03, 0.46, 12), M.soft, 0, HY + 1.18, 0);
  const antTip = add(new THREE.SphereGeometry(0.1, 20, 14), M.glow, 0, HY + 1.45, 0);
  const antHalo = halo(0.75, 0, HY + 1.45, 0);
  // 项圈
  add(new THREE.TorusGeometry(0.58, 0.085, 14, 40), M.trim, 0, 0.03, 0).rotation.x = Math.PI / 2;
  // 身体：圆滚滚 + 胸前会呼吸的圆形徽章 + 腰带
  add(new THREE.SphereGeometry(0.64, 48, 36), M.shell, 0, -0.66, 0).scale.set(1, 0.92, 0.86);
  const badge = add(new THREE.CylinderGeometry(0.17, 0.17, 0.06, 36), M.soft, 0, -0.5, 0.53); badge.rotation.x = Math.PI / 2;
  const core = add(new THREE.CylinderGeometry(0.1, 0.1, 0.07, 32), M.glow, 0, -0.5, 0.56); core.rotation.x = Math.PI / 2;
  const coreHalo = halo(0.55, 0, -0.5, 0.62);
  add(new THREE.TorusGeometry(0.6, 0.06, 12, 40), M.trim, 0, -0.92, 0).rotation.x = Math.PI / 2;
  // 推进背包：圆角 + 两条发光条纹 + 喷口光锥
  const pack = add(new THREE.CapsuleGeometry(0.36, 0.42, 8, 24), M.soft, 0, -0.56, -0.62); pack.scale.set(1.2, 1, 0.62);
  add(new THREE.BoxGeometry(0.06, 0.5, 0.04), M.glow, -0.2, -0.52, -0.42);
  add(new THREE.BoxGeometry(0.06, 0.5, 0.04), M.glow, 0.2, -0.52, -0.42);
  const flames = [];
  for (const s of [-1, 1]) {
    add(new THREE.CylinderGeometry(0.1, 0.14, 0.2, 18), M.trim, 0.26 * s, -1.1, -0.64);
    const f = add(new THREE.ConeGeometry(0.11, 0.5, 18, 1, true), new THREE.MeshBasicMaterial({ color: 0x8ff4ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }), 0.26 * s, -1.42, -0.66);
    f.rotation.x = Math.PI; flames.push(f);
  }
  // 手臂（以肩为轴摆动）+ 手套
  function arm(side) {
    const pivot = new THREE.Group(); pivot.position.set(0.56 * side, -0.4, 0.02); body.add(pivot);
    const a = add(new THREE.CapsuleGeometry(0.15, 0.3, 8, 18), M.shell, 0.16 * side, -0.24, 0, pivot); a.rotation.z = 0.6 * side;
    add(new THREE.SphereGeometry(0.17, 20, 14), M.trim, 0.31 * side, -0.48, 0.03, pivot);
    return pivot;
  }
  const armL = arm(-1), armR = arm(1);
  // 腿 + 靴子
  for (const s of [-1, 1]) {
    const leg = add(new THREE.CapsuleGeometry(0.17, 0.2, 8, 18), M.shell, 0.24 * s, -1.24, 0.02); leg.rotation.z = -0.1 * s;
    add(new THREE.SphereGeometry(0.2, 22, 16), M.trim, 0.27 * s, -1.5, 0.07).scale.set(1, 0.72, 1.25);
  }
  // 尾焰粒子：从喷口喷出的星光
  const N = 60, pPos = new Float32Array(N * 3), pLife = new Float32Array(N), pVel = new Float32Array(N * 3);
  const pGeo = new THREE.BufferGeometry(); pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({ map: glowTex, color: 0x8ff4ff, size: 0.22, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  body.add(new THREE.Points(pGeo, pMat));
  for (let i = 0; i < N; i++) pLife[i] = Math.random();

  /* ---------- 在屏幕上飞 ---------- */
  const pos = { x: innerWidth * 0.62, y: innerHeight * 0.32 }, vel = { x: 0, y: 0 };
  let target = null, pauseUntil = 0, hovered = false, depthScale = 1, depth = 1;
  function newTarget() {
    const m = 80, upper = Math.random() < 0.6;
    target = { x: m + Math.random() * (innerWidth - 2 * m), y: m + Math.random() * ((upper ? innerHeight * 0.55 : innerHeight) - 2 * m) };
  }
  // 悬停 / 点击按位置判断：画布不接收鼠标，不挡任何按钮
  const near = e => Math.hypot(e.clientX - pos.x, e.clientY - (pos.y - 8)) < HIT * depthScale;
  const clickable = el => !!(el && el.closest && el.closest('button,a,input,select,textarea,label,.hi,.tab,.xterm,.mctl,.tbar,.sheet,.modal-back,.chip,.seg,.edit,.search'));
  addEventListener('pointermove', e => { hovered = near(e); }, { passive: true });
  document.addEventListener('click', e => { if (near(e) && !clickable(e.target)) { nextTip(); setMood('happy', 1400); } });

  /* ---------- 表情 ---------- */
  let mood = 'idle', moodUntil = 0, flipT = -1;
  function setMood(m, ms = 1800) {
    mood = m; moodUntil = ms ? performance.now() + ms : 0;
    const happy = m === 'happy' || m === 'love';
    happyL.visible = happyR.visible = happy;
    eyeL.visible = eyeR.visible = !happy;
    eyeL.rotation.z = m === 'sad' ? -0.45 : 0; eyeR.rotation.z = m === 'sad' ? 0.45 : 0;
    mouth.rotation.z = m === 'sad' ? 0 : Math.PI; // 难过时嘴角朝下
    if (m === 'happy') flipT = 0;
    if (m === 'love' && window.FX) window.FX.burst(pos.x, pos.y - 30, 'heart', 10);
  }

  /* ---------- 说话（气泡跟着小 G，一个字一个字打出来） ---------- */
  const TIPS = [
    '嗨，我是小G～点左上角「＋ 添加」，填好服务器地址和用户名就能开始啦',
    '双击左边的服务器（或者选中后按 Enter），就能打开终端',
    '第一次连接时，记得核对一下主机指纹，再输入密码或者用私钥',
    '在终端里选中文字右键就是复制，没选中时右键是粘贴；Ctrl+Shift+C / V 也可以',
    '在终端上按住右键拖动、或者按住 Alt 用左键拖，都能转地球；按住 Alt 滚动滚轮可以缩放地球',
    '滚轮或者双指捏合可以缩放地球，双击地面我就带你飞过去看山',
    'Ctrl+Shift+K 打开命令面板，找服务器、找操作都很快',
    '打开「广播」以后，键盘输入会同时发到所有已连接的终端，小心使用哦',
    '地球是按现在的时间显示白天和黑夜的，转到黑夜那一边，能看到城市灯火通明',
    '登录时勾选「保存密码」，下次就会自动登录，密码会用 Windows 账户加密',
  ];
  let tipsOn = true, tipIdx = 0, sayTimer = 0, typeTimer = 0, nextTipAt = performance.now() + 2500, speaking = false;
  function nextTip() { say(TIPS[tipIdx % TIPS.length]); tipIdx++; }
  function say(text, m, ms) {
    clearTimeout(sayTimer); clearInterval(typeTimer);
    if (m) setMood(m, ms || 2600);
    speaking = true;
    bubble.hidden = false;
    bubble.classList.remove('out');
    bubble.textContent = '';
    let i = 0;
    const chars = Array.from(String(text));
    if (RM || fxMode() === 'off') bubble.textContent = text;
    else typeTimer = setInterval(() => { bubble.textContent += chars[i++] || ''; if (i >= chars.length) clearInterval(typeTimer); }, 32);
    const hold = ms || Math.min(9000, 2600 + chars.length * 90);
    sayTimer = setTimeout(() => {
      bubble.classList.add('out');
      setTimeout(() => { bubble.hidden = true; speaking = false; }, 300);
      nextTipAt = performance.now() + 18000 + Math.random() * 8000;
    }, hold);
  }
  function placeBubble() {
    if (bubble.hidden) return;
    const bw = bubble.offsetWidth, bh = bubble.offsetHeight;
    const right = pos.x + SIZE * 0.3 + bw < innerWidth - 12;
    let x = right ? pos.x + SIZE * 0.28 : pos.x - SIZE * 0.28 - bw;
    let y = pos.y - SIZE * 0.42 - bh * 0.5;
    x = Math.max(12, Math.min(innerWidth - bw - 12, x)); y = Math.max(12, Math.min(innerHeight - bh - 12, y));
    bubble.style.transform = `translate(${x}px,${y}px)`;
    bubble.classList.toggle('left', !right);
  }

  /* ---------- 动画循环（约 24 帧，够顺滑也省电） ---------- */
  let last = performance.now(), lastDraw = 0;
  const ease = (a, b, k) => a + (b - a) * k;
  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden) { last = now; return; }
    if (now - lastDraw < 41) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now; lastDraw = now;
    const flying = !RM && fxMode() !== 'off';
    // 远近纵深：慢慢飞远再飞近（远小、远暗、远慢），像真的漂在太空里
    depth = flying ? 0.5 + 0.5 * Math.sin(now / 1000 * 0.11 + 1.3) : 1;
    depthScale = 0.55 + 0.45 * depth;
    if (moodUntil && now > moodUntil && mood !== 'idle') setMood('idle', 0);
    if (tipsOn && !speaking && now > nextTipAt) nextTip();

    // 飞行：朝目标慢慢转向；说话或被鼠标停住时悬停
    if (flying) {
      if (!target) newTarget();
      const dx = target.x - pos.x, dy = target.y - pos.y, d = Math.hypot(dx, dy);
      const hold = hovered || speaking || now < pauseUntil;
      if (d < 30 && now >= pauseUntil && !hold) { pauseUntil = now + 1800 + Math.random() * 3500; newTarget(); }
      const speed = hold ? 0 : 34 * depthScale; // 失重状态下缓慢漂浮
      const k = Math.min(1, dt * 1.4);
      vel.x = ease(vel.x, d ? dx / d * speed : 0, k); vel.y = ease(vel.y, d ? dy / d * speed : 0, k);
      pos.x += vel.x * dt; pos.y += vel.y * dt;
    } else { pos.x = innerWidth - 120; pos.y = innerHeight - 150; vel.x = vel.y = 0; }
    pos.x = Math.max(40, Math.min(innerWidth - 40, pos.x)); pos.y = Math.max(40, Math.min(innerHeight - 40, pos.y));
    cv.style.transform = `translate(${pos.x - SIZE / 2}px,${pos.y - SIZE / 2}px) scale(${depthScale.toFixed(3)})`;
    cv.style.opacity = (0.62 + 0.38 * depth).toFixed(2);
    placeBubble();

    // 姿态：朝飞行方向转身、侧倾；悬停或说话时面向你
    const sx = vel.x / 34, sy = vel.y / 34, t = now / 1000, kk = Math.min(1, dt * 3);
    const facing = (hovered || speaking) ? 0 : Math.max(-1, Math.min(1, sx)) * 0.8;
    astro.rotation.y = ease(astro.rotation.y, facing, kk);
    astro.rotation.z = ease(astro.rotation.z, -sx * 0.32, kk);
    astro.rotation.x = ease(astro.rotation.x, sy * 0.22, kk);
    body.position.y = Math.sin(t * 1.2) * 0.1;
    body.rotation.z = Math.sin(t * 0.33) * 0.2; // 失重时轻轻翻滚
    body.rotation.y = mood === 'think' ? body.rotation.y + dt * 1.8 : ease(body.rotation.y, 0, Math.min(1, dt * 2));
    if (mood === 'sad') body.rotation.x = ease(body.rotation.x, 0.3, kk);
    else if (flipT >= 0) { flipT = Math.min(1, flipT + dt / 0.8); body.rotation.x = -Math.PI * 2 * (1 - Math.pow(1 - flipT, 3)); if (flipT >= 1) { flipT = -1; body.rotation.x = 0; } }
    else body.rotation.x = ease(body.rotation.x, Math.sin(t * 0.7) * 0.07, Math.min(1, dt * 2));
    // 挥手、眨眼、天线、胸前徽章呼吸
    armL.rotation.z = -0.1 + Math.sin(t * 2.1) * 0.22;
    armR.rotation.z = (hovered || speaking) ? 1.0 + Math.sin(t * 9) * 0.35 : 0.1 - Math.sin(t * 2.1 + 1) * 0.22;
    const blink = (t % 4.2) < 0.12 ? 0.1 : 1;
    eyeL.scale.y = eyeR.scale.y = (mood === 'sad' ? 0.65 : 1) * blink;
    const pulse = mood === 'think' ? Math.abs(Math.sin(t * 10)) : (Math.sin(t * 2.4) + 1) / 2;
    antTip.scale.setScalar(1 + pulse * 0.35); antHalo.material.opacity = 0.45 + pulse * 0.55;
    coreHalo.material.opacity = 0.35 + ((Math.sin(t * 1.8) + 1) / 2) * 0.55;

    // 尾焰：飞得越快喷得越多
    const thrust = flying ? 0.3 + Math.min(1, Math.hypot(sx, sy)) * 0.7 : 0.2;
    flames.forEach(f => { f.scale.y = 0.4 + thrust * (0.9 + Math.random() * 0.25); f.material.opacity = 0.25 + thrust * 0.45; });
    for (let i = 0; i < N; i++) {
      pLife[i] += dt * (1.3 + thrust);
      if (pLife[i] >= 1) {
        pLife[i] = Math.random() < thrust ? 0 : 0.999;
        const s = i % 2 ? 0.26 : -0.26;
        pPos[i * 3] = s + (Math.random() - 0.5) * 0.06; pPos[i * 3 + 1] = -1.3; pPos[i * 3 + 2] = -0.66;
        pVel[i * 3] = (Math.random() - 0.5) * 0.35; pVel[i * 3 + 1] = -1.5 - Math.random() * 1.3; pVel[i * 3 + 2] = -0.3 - Math.random() * 0.4;
      }
      pPos[i * 3] += pVel[i * 3] * dt; pPos[i * 3 + 1] += pVel[i * 3 + 1] * dt; pPos[i * 3 + 2] += pVel[i * 3 + 2] * dt;
    }
    pGeo.attributes.position.needsUpdate = true;
    pMat.opacity = 0.3 + thrust * 0.55;

    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
  addEventListener('resize', () => { if (target) newTarget(); });

  window.Astro = {
    say: (text, m, ms) => say(text, m, ms),
    mood: (m, ms) => setMood(m, ms),
    tips: on => { tipsOn = !!on; }, // 宣传演示时关掉自动提示
  };
})();
