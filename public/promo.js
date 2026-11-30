// GRIDLINK 宣传视频演示脚本（只在 ?promo=1 时加载；用 npm run promo 启动的假服务器）
// 按空格开始 · Esc 停止 · R 从头再来。全程约 2 分钟，按场景自动操作真实界面：
//   开场标题 → 全球服务器 → 实时昼夜/城市灯火 → 3D 地形 → 命令面板连接 → 终端全彩/全屏应用 → 核对主机指纹（广播后还有拖文件上传）
//   → 输入并保存密码 → 跳板机 → 广播发布 → GPU 节点/主机情报 → 故障提示 → 全屏终端看日志 → 全屏地球 → 添加服务器 → 结尾
(() => {
  'use strict';
  const P = window.GLP; if (!P) return;
  const { S, $ } = P;
  const globe = () => P.globe() || null;

  /* ---------------- 样式：字幕、开场标题、虚拟鼠标 ---------------- */
  const css = document.createElement('style');
  css.textContent = `
  body.promo, body.promo * { cursor: none !important; }
  body.promo .top, body.promo .grid { transition: opacity 1.4s ease, transform 1.4s cubic-bezier(.2,.8,.2,1); }
  body.p-hide .top { opacity: 0; transform: translateY(-14px); }
  body.p-hide .grid { opacity: 0; transform: scale(.985); }
  body.p-hide #astroSay { opacity: 0; }
  .p-title { position: fixed; inset: 0; display: grid; place-content: center; text-align: center; z-index: 60; pointer-events: none; opacity: 0; transition: opacity 1.2s ease; }
  .p-title.on { opacity: 1; }
  .p-title h1 { margin: 0; font: 800 clamp(56px, 9vw, 132px)/1 Fredoka, "Microsoft YaHei", sans-serif; letter-spacing: .32em; padding-left: .32em;
    background: linear-gradient(100deg, #aff0ff 0%, #5cf2ff 40%, #b48cff 100%); -webkit-background-clip: text; background-clip: text; color: transparent;
    filter: drop-shadow(0 0 28px rgba(92,242,255,.45)); transition: letter-spacing 2.6s cubic-bezier(.2,.8,.2,1); }
  .p-title.on h1 { letter-spacing: .14em; padding-left: .14em; }
  .p-title p { margin: 22px 0 0; font: 600 clamp(16px, 1.6vw, 24px)/1.4 Nunito, "Microsoft YaHei", sans-serif; color: #d6e4f2; letter-spacing: .24em; }
  .p-title small { display: block; margin-top: 12px; font: 700 12px/1 Nunito, sans-serif; color: #6b7f96; letter-spacing: .5em; }
  .p-cap { position: fixed; left: 50%; bottom: 5.5vh; transform: translate(-50%, 16px); z-index: 60; pointer-events: none; text-align: center; opacity: 0;
    transition: opacity .6s ease, transform .6s cubic-bezier(.2,.8,.2,1); max-width: 62vw; }
  .p-cap.on { opacity: 1; transform: translate(-50%, 0); }
  .p-cap b { display: block; font: 800 clamp(24px, 2.4vw, 38px)/1.2 "Microsoft YaHei", Fredoka, sans-serif; letter-spacing: .1em; color: #fff;
    text-shadow: 0 0 22px rgba(92,242,255,.55), 0 2px 12px rgba(0,0,0,.9); }
  .p-cap span { display: block; margin-top: 8px; font: 600 clamp(13px, 1.05vw, 16px)/1.4 "Microsoft YaHei", Nunito, sans-serif; color: #aff0ff; letter-spacing: .08em; text-shadow: 0 1px 8px rgba(0,0,0,.95); }
  .p-cap i { display: block; width: 0; height: 2px; margin: 10px auto 0; background: linear-gradient(90deg, transparent, #5cf2ff, transparent); transition: width 1s .2s ease; }
  .p-cap.on i { width: 70%; }
  .p-cur { position: fixed; left: 0; top: 0; width: 26px; height: 26px; margin: -13px 0 0 -13px; border-radius: 50%; z-index: 70; pointer-events: none;
    border: 2px solid rgba(175,240,255,.95); background: radial-gradient(circle, rgba(92,242,255,.55) 0 22%, rgba(92,242,255,.08) 60%, transparent 70%);
    box-shadow: 0 0 18px rgba(92,242,255,.7); opacity: 0; transition: transform .75s cubic-bezier(.3,.7,.2,1), opacity .4s ease; }
  .p-cur.on { opacity: 1; }
  .p-cur.tap::after { content: ""; position: absolute; inset: -12px; border-radius: 50%; border: 2px solid #5cf2ff; animation: p-tap .5s ease-out forwards; }
  @keyframes p-tap { from { transform: scale(.4); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
  .p-glow { box-shadow: 0 0 0 1px rgba(92,242,255,.5), 0 0 38px -4px rgba(92,242,255,.55) !important; border-radius: 14px; transition: box-shadow .5s ease; }
  .p-hint { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 80; font: 600 13px/1.4 "Microsoft YaHei", sans-serif; color: #6b7f96;
    letter-spacing: .12em; background: rgba(3,7,14,.7); padding: 8px 16px; border-radius: 99px; pointer-events: none; }
  `;
  document.head.appendChild(css);
  const el = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html || ''; document.body.appendChild(d); return d; };
  const title = el('p-title', '<h1>GRIDLINK</h1><p></p><small></small>');
  const cap = el('p-cap', '<b></b><span></span><i></i>');
  const cur = el('p-cur');
  const hint = el('p-hint', '宣传演示 · 先按 F11 全屏并开始录屏，然后按 <b style="color:#5cf2ff">空格</b> 开始 · Esc 停止 · 停止或播完后按 R 从头再来');
  document.body.classList.add('promo', 'p-hide');
  if (window.Astro && window.Astro.tips) window.Astro.tips(false);

  /* ---------------- 小工具 ---------------- */
  let running = false, aborted = false, ended = false;
  class Stop extends Error {}
  const sleep = ms => new Promise((res, rej) => setTimeout(() => (aborted ? rej(new Stop()) : res()), ms));
  const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await sleep(120); } return true; };
  const say = (t, mood, ms) => P.astroSay(t, mood, ms);
  async function caption(b, s, hold) {
    cap.classList.remove('on'); await new Promise(res => setTimeout(res, 350)); // 不用 sleep：没 await 的调用被 Esc 打断时不报错
    cap.querySelector('b').textContent = b; cap.querySelector('span').textContent = s || '';
    cap.classList.add('on');
    if (hold) await sleep(hold);
  }
  const capOff = () => cap.classList.remove('on');
  let cx = innerWidth / 2, cy = innerHeight / 2;
  async function moveTo(target, dx = 0, dy = 0) {
    const e = typeof target === 'string' ? document.querySelector(target) : target;
    if (!e) return null;
    const r = e.getBoundingClientRect();
    cx = r.left + r.width / 2 + dx; cy = r.top + r.height / 2 + dy;
    cur.classList.add('on'); cur.style.transform = `translate(${cx}px, ${cy}px)`;
    await sleep(800);
    return e;
  }
  async function tap(target, dx, dy) {
    const e = await moveTo(target, dx, dy); if (!e) return null;
    cur.classList.remove('tap'); void cur.offsetWidth; cur.classList.add('tap');
    await sleep(260);
    return e;
  }
  const hideCur = () => cur.classList.remove('on');
  const sess = name => S.sessions.find(s => s.name === name);
  const live = name => { const s = sess(name); return !!(s && s.state === 'connected'); };
  async function typeTerm(text, enter = true, s = S.active) {
    if (!s) return;
    for (const ch of text) { if (s.state !== 'connected') return; P.input(s, ch); await sleep(55 + Math.random() * 70); }
    if (enter) { await sleep(260); P.input(s, '\r'); }
  }
  async function typeInput(id, text, slow = 90) {
    const inp = $(id); if (!inp) return;
    inp.focus(); inp.value = '';
    for (const ch of text) { inp.value += ch; inp.dispatchEvent(new Event('input', { bubbles: true })); await sleep(slow * (0.6 + Math.random() * 0.8)); }
  }
  const key = (id, k) => $(id).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  async function connect(name) { P.openSession(name); await waitFor(() => { const s = sess(name); return s && s.state !== 'connecting'; }, 20000); await sleep(400); }

  // 现在哪里是深夜：太阳直射点经度 ≈ (12 - UTC 小时) × 15°，背面就是午夜
  function nightCity() {
    const d = new Date(), utcH = d.getUTCHours() + d.getUTCMinutes() / 60;
    const midnight = ((12 - utcH) * 15 + 180 + 540) % 360 - 180;
    const cities = [
      ['东京', 139.7, 35.7], ['上海', 121.5, 31.2], ['首尔', 127, 37.5], ['新德里', 77.2, 28.6], ['欧洲', 8, 49], ['伦敦', -0.1, 51.5],
      ['纽约', -74, 40.7], ['芝加哥', -87.6, 41.9], ['洛杉矶', -118.2, 34.1], ['圣保罗', -46.6, -23.5], ['开罗', 31.2, 30], ['莫斯科', 37.6, 55.7],
    ];
    const gap = lon => Math.abs(((lon - midnight + 540) % 360) - 180);
    return cities.sort((a, b) => gap(a[1]) - gap(b[1]))[0];
  }

  /* ---------------- 场景 ---------------- */
  async function play() {
    running = true; aborted = false;
    hint.remove();
    const g = globe();
    if (g) { g.setSpin(true); g.home(); }
    await sleep(1800);

    // 1 开场
    title.querySelector('p').textContent = '在宇宙里，管理你的每一台服务器';
    title.querySelector('small').textContent = 'SSH COMMAND CENTER';
    title.classList.add('on');
    await sleep(4600);
    title.classList.remove('on');
    await sleep(900);

    // 2 界面出现：全球服务器
    document.body.classList.remove('p-hide');
    await sleep(700);
    say('嗨！我是小G，带你看看 GRIDLINK～', 'happy', 3800);
    await caption('全球服务器 · 一屏尽览', `${S.hosts.length} 台服务器分布在世界各地，启动时自动检测连通性`, 4200);

    // 3 实时昼夜 + 城市灯火
    const [cn, clon, clat] = nightCity();
    if (g) g.setSpin(false);
    caption('实时昼夜 · 城市灯火', '按现在的时间计算太阳位置，夜晚一侧城市灯火通明');
    if (g) await g.flyTo(clon, clat - 6, 3.2e6, { oblique: true, pitch: 52, duration: 4.2 });
    say(`现在${cn}那边是深夜，看那片灯火～`, 'love', 4200);
    await sleep(4200);

    // 4 3D 地形：珠穆朗玛峰
    caption('真实地形 · 山川可见', '卫星影像 + 3D 地形，双击地球任意位置就能飞过去');
    if (g) await g.flyTo(86.925, 27.988, 26000, { oblique: true, pitch: 24, groundH: 9000, duration: 5 });
    say('这里是珠穆朗玛峰！', 'happy', 3200);
    if (g) g.orbit(86.925, 27.988, 9000, 0.0016);
    await sleep(5600);
    if (g) { g.orbit(null); g.home(); }
    capOff();
    await sleep(2000);
    if (g) g.setSpin(true);

    // 5 命令面板连接
    await caption('命令面板 · 秒连服务器', 'Ctrl+Shift+K 打开，输入名字回车即连，保存过的密码自动登录');
    await tap('#openPal');
    P.openPalette();
    await sleep(500);
    await typeInput('palIn', 'tokyo', 150);
    await sleep(700);
    key('palIn', 'Enter');
    hideCur();
    await waitFor(() => live('tokyo-web-01'), 15000);
    await sleep(1600);

    // 6 真正的终端
    await caption('真正的 SSH 终端', '全彩输出 · 全屏应用 · 中文无乱码');
    await typeTerm('neofetch');
    await sleep(2600);
    await typeTerm('htop');
    await sleep(5800);
    await typeTerm('docker ps');
    await sleep(2800);

    // 7 核对主机指纹
    caption('主机指纹校验 · 防中间人攻击', '第一次连接时核对指纹，之后每次自动校验，被调包立即拦截');
    const row = n => document.querySelector(`#hlist .hi[data-name="${CSS.escape(n)}"]`);
    await tap(row('sydney-backup')); await sleep(120); await tap(row('sydney-backup'));
    P.openSession('sydney-backup');
    await waitFor(() => !$('dlg').hidden && $('trustBtn'), 10000);
    await sleep(2600);
    await tap('#trustBtn');
    if ($('trustBtn')) $('trustBtn').click();
    hideCur();
    await waitFor(() => live('sydney-backup'), 15000);
    await sleep(800);
    await typeTerm('df -h');
    await sleep(2000);

    // 8 输入并加密保存密码
    caption('密码加密保存 · 下次自动登录', '登录成功后才保存，用 Windows 账户加密（DPAPI），不落明文');
    await tap(row('virginia-k8s')); await sleep(120); await tap(row('virginia-k8s'));
    P.openSession('virginia-k8s');
    await waitFor(() => !$('dlg').hidden && $('askIn'), 10000);
    await sleep(900);
    await typeInput('askIn', 'demo', 210);
    if ($('askRem') && !$('askRem').checked) { await tap('#askRem'); $('askRem').checked = true; }
    await sleep(600);
    const loginBtn = document.querySelector('#dlgActions .btn.pri');
    await tap(loginBtn);
    if (loginBtn) loginBtn.click();
    hideCur();
    await waitFor(() => live('virginia-k8s'), 15000);
    await sleep(700);
    await typeTerm('kubectl get pods -A');
    await sleep(3000);

    // 9 跳板机
    caption('跳板机 · 多级直达', '经 bastion-eu 自动转发到 frankfurt-db，一次双击就连上');
    await connect('frankfurt-db');
    await sleep(800);
    await typeTerm('systemctl status postgresql');
    await sleep(3000);

    // 10 广播
    caption('广播 · 一次输入，全部执行', '同一条命令同时发到所有已连接的会话');
    await tap('#bcBtn');
    P.setBroadcast(true);
    hideCur();
    await sleep(1400);
    await typeTerm('deploy v4.3.0');
    await sleep(5600);
    for (const s of S.sessions.filter(x => x.state === 'connected')) { P.activate(s); await sleep(1050); }
    P.setBroadcast(false);
    await sleep(600);

    // 10.5 拖文件到终端上传（真的经 SFTP 传到演示服务器的沙盒目录 demo/sftp-root）
    if (P.openUpload && $('dropZone')) {
      caption('拖文件到终端 · 一键上传', '文件、文件夹都能拖，带进度可取消，经跳板机的服务器也能直接传');
      const tk = sess('tokyo-web-01');
      if (tk) {
        P.activate(tk);
        const blob = n => { const a = new Uint8Array(n); crypto.getRandomValues(a.subarray(0, Math.min(n, 65536))); return a; };
        const files = [['release-v4.3.0.tar.gz', 6e6], ['config/nginx.conf', 3200], ['config/app.env', 900], ['assets/logo.png', 8e5]]
          .map(([rel, n]) => ({ file: new File([blob(n)], rel.split('/').pop()), rel }));
        await moveTo('#tbody', 60, -30);
        $('dropTxt').textContent = `松开上传到 ${tk.name}`; $('dropZone').classList.remove('no'); $('dropZone').hidden = false;
        await sleep(1500);
        $('dropZone').hidden = true; hideCur();
        P.openUpload(files, tk);
        await sleep(1400);
        if ($('upDirIn')) await typeInput('upDirIn', '~/releases', 95);
        await sleep(500);
        await tap('#upGo'); if ($('upGo')) $('upGo').click();
        // 第一次播放：目录还不存在，对话框提示“会自动创建”；再次播放：文件已经存在，勾选覆盖。两种情况都再点一次“继续上传”
        const confirmStep = () => !$('dlg').hidden && $('upGo') && $('upGo').textContent === '继续上传';
        await waitFor(() => confirmStep() || (P.upJob() && P.upJob().s === tk && !P.upJob().done), 8000);
        if (confirmStep()) {
          await sleep(1200);
          if ($('upOver')) { await tap('#upOver'); $('upOver').checked = true; await sleep(400); }
          await tap('#upGo'); if ($('upGo')) $('upGo').click();
        }
        hideCur();
        await waitFor(() => P.upJob() && P.upJob().done, 20000);
        await sleep(2600);
      }
    }

    // 11 GPU 节点 + 主机情报
    caption('主机情报 · 实时指标', 'CPU / 内存 / 网络实时曲线，每次连接都写进审计日志');
    await connect('mumbai-ml');
    await typeTerm('nvidia-smi');
    const intel = $('intel') && $('intel').closest('.panel');
    if (intel) intel.classList.add('p-glow');
    await moveTo('#intel', 0, 10);
    await sleep(3600);
    hideCur();
    if (intel) intel.classList.remove('p-glow');

    // 12 故障秒知
    caption('故障秒知', '连不上的服务器立即标红，小G 会告诉你原因');
    await tap(row('legacy-ftp')); await sleep(120); await tap(row('legacy-ftp'));
    hideCur();
    await connect('legacy-ftp');
    await sleep(3600);

    // 13 全屏终端 + 实时日志
    caption('专注模式 · 全屏终端', '实时滚动日志，Ctrl+C 随时停止');
    const tokyo = sess('tokyo-web-01'); if (tokyo) P.activate(tokyo);
    await tap('#maxBtn');
    P.toggleMax();
    hideCur();
    await sleep(900);
    await typeTerm('tail -f /var/log/nginx/access.log');
    await sleep(4600);
    if (S.active) P.input(S.active, '\x03');
    await sleep(800);
    P.toggleMax();
    await sleep(900);

    // 14 全屏地球
    caption('全屏地球 · 全球链路一览', '每个连接都是一条飞线，数据包实时流动');
    await tap('#mapMaxBtn');
    P.toggleMapMax();
    hideCur();
    if (g) { await sleep(400); g.home(); }
    say(`已经连上 ${S.sessions.filter(s => s.state === 'connected').length} 台服务器啦`, 'happy', 3600);
    await sleep(6000);
    P.toggleMapMax();
    await sleep(1000);

    // 15 添加服务器
    caption('添加服务器 · 30 秒上手', '也能直接导入 ~/.ssh/config，按 IP 自动定位到地球上');
    await tap('#addBtn');
    P.openForm();
    hideCur();
    await sleep(500);
    await typeInput('f_name', 'osaka-cache', 80);
    await typeInput('f_host', '10.8.0.12', 70);
    await typeInput('f_user', 'ubuntu', 80);
    await typeInput('f_city', '大阪', 160);
    await sleep(1600);
    $('form').hidden = true;
    await sleep(500);

    // 16 结尾
    capOff();
    document.body.classList.add('p-hide');
    if (g) { g.setSpin(true); g.home(); }
    await sleep(1400);
    title.querySelector('p').textContent = '安全 · 本地 · 开箱即用';
    title.querySelector('small').textContent = '本机运行  ·  密码加密  ·  审计留痕';
    title.classList.add('on');
    if (window.FX) FX.confetti(innerWidth / 2, innerHeight / 2);
    await sleep(7000);
    running = false; ended = true;
  }

  async function start() {
    if (running) return;
    try { await play(); }
    catch (e) { if (!(e instanceof Stop)) console.error(e); }
    running = false;
  }
  function stopAll() {
    aborted = true; running = false;
    capOff(); hideCur(); title.classList.remove('on');
    document.body.classList.remove('p-hide');
    const g = globe(); if (g) g.orbit(null);
  }
  function restart() {
    aborted = true;
    for (const s of S.sessions.slice()) P.closeTab(s); // 先关掉会话，免得刷新时浏览器弹“确定离开”
    setTimeout(() => location.reload(), 300);
  }
  addEventListener('keydown', e => {
    if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName) && running) return;
    if (e.code === 'Space' && !running && !aborted) { e.preventDefault(); start(); }
    else if (e.key === 'Escape' && running) stopAll();
    else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && (aborted || ended)) { e.preventDefault(); e.stopPropagation(); restart(); }
  }, true);
})();
