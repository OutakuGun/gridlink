// GRIDLINK 页面逻辑：WebSocket 连接本机后台，xterm.js 显示真实终端。
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const two = n => String(n).padStart(2, '0');
  const hms = d => `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  const dur = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`; };
  const fmtBytes = b => b < 1024 ? `${Math.round(b)} B/s` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB/s` : `${(b / 1048576).toFixed(2)} MB/s`;
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fx = window.FX || { confetti() {}, burst() {}, mood() {}, setMode() {}, mode: 'off' };
  const astroSay = (text, mood, ms) => { if (window.Astro) window.Astro.say(text, mood, ms); };
  const store = {
    get(k, d) { try { const v = localStorage.getItem('gl_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('gl_' + k, JSON.stringify(v)); } catch { /* */ } },
  };

  const S = {
    hosts: [], byName: {}, settings: null, status: {}, launched: false, dataDir: '', cfgError: '',
    sessions: [], active: null, selected: store.get('selected', null),
    metrics: {}, traffic: {},
    broadcast: false, font: store.get('font', 13), filterTxt: '', filterSt: 'all',
    connected: false, probing: false, asks: [], lastProbe: null,
  };
  let ws = null, sidSeq = 0, statusRaf = 0;
  const wsSend = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

  const THEME = {
    background: 'rgba(0,0,0,0)', foreground: '#e6f4ff', cursor: '#5cf2ff', cursorAccent: '#010103', // 透明：命令直接写在星空里
    // 选中：亮青色高亮条 + 深色字（清晰，不发虚）；高亮条的渐变和光晕在 style.css 末尾。#01121c 在 CSS 里用来认出选中的字
    selectionBackground: 'rgba(92,242,255,.92)', selectionForeground: '#01121c', selectionInactiveBackground: 'rgba(127,166,255,.6)',
    black: '#2a3546', red: '#ff4d6a', green: '#2ee6b6', yellow: '#ffd27a', blue: '#4aa8ff', magenta: '#b48cff', cyan: '#5cf2ff', white: '#d6e4f2',
    brightBlack: '#6b7f96', brightRed: '#ff8a9e', brightGreen: '#7dffd0', brightYellow: '#ffe6a8', brightBlue: '#9cc4ff', brightMagenta: '#cdb6ff', brightCyan: '#aff0ff', brightWhite: '#ffffff',
  };

  /* ================= WebSocket ================= */
  function connectWs() {
    ws = new WebSocket(`ws://${location.host}/ws`);
    ws.onopen = () => {
      S.connected = true; $('offline').hidden = true;
      for (const s of S.sessions) s.paused = false; // 接回会话时后台会恢复读取
      // 接回后台保留着的会话（切换网页时页面被浏览器冻结，连接断过）
      const list = S.sessions.filter(s => s.detached && s.key).map(s => ({ key: s.key, sid: s.sid, recv: s.recv || 0, cols: s.term.cols, rows: s.term.rows }));
      if (list.length) wsSend({ t: 'attach', list });
    };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch { return; } onMsg(m); };
    ws.onclose = () => {
      S.connected = false;
      $('offline').hidden = false;
      for (const s of S.sessions) {
        // 会话还在后台，等重新连上后接回。不往终端里写提示：写了会把光标挪到新的一行，
        // 而服务器那边不知道，接回后提示符在上面、光标在空行上，看起来像卡住了（状态看标签颜色和顶部的提示条）
        if (s.state === 'connected' && s.key) { s.detached = true; s.state = 'connecting'; } else if (s.state === 'connected' || s.state === 'connecting') setState(s, 'closed', '与后台服务的连接断开了');
      }
      renderTabs(); renderHosts(); updateKpis(); updateGlobe();
      while (S.asks.length) S.asks.shift();
      closeDlg();
      setTimeout(connectWs, 2000);
    };
  }

  function onMsg(m) {
    switch (m.t) {
      case 'hosts': {
        S.hosts = m.hosts || []; S.byName = Object.fromEntries(S.hosts.map(h => [h.name, h]));
        if (m.settings) S.settings = m.settings;
        S.status = { ...S.status, ...(m.status || {}) };
        S.launched = !!m.launched; S.dataDir = m.dataDir || ''; S.cfgError = m.error || '';
        $('quitBtn').hidden = !S.launched;
        $('sub').textContent = `SSH 管理平台 · v${m.version || ''}`;
        if (!S.selected || !S.byName[S.selected]) S.selected = S.hosts[0] ? S.hosts[0].name : null;
        fillDatalists();
        renderAll();
        break;
      }
      case 'status': // 一次检测会接连收到很多台的状态：攒到下一帧一起重绘，不是每台都把列表、情报栏、地球重绘一遍
        S.status[m.name] = m.s; S.lastProbe = new Date();
        if (!statusRaf) statusRaf = requestAnimationFrame(() => { statusRaf = 0; renderHosts(); renderIntel(); updateGlobe(); updateKpis(); });
        break;
      case 'probing': S.probing = m.on; $('probeBtn').textContent = m.on ? '检测中…' : '检测连通性'; $('probeBtn').disabled = m.on; break;
      case 'out': { const s = bySid(m.sid); if (s) { writeOut(s, m.d); s.recv = (s.recv || 0) + m.d.length; if (s !== S.active && !s.unread) { s.unread = true; renderTabs(); } } break; }
      case 'state': { const s = bySid(m.sid); if (s) setState(s, m.state, m.msg, m); break; }
      case 'detached': { // 后台保留着、没有页面的会话：这个页面不认识的（刷新过 / 重新打开）新开标签接回来
        const mine = new Set(S.sessions.map(s => s.key).filter(Boolean));
        const list = (m.list || []).filter(d => !mine.has(d.key)).map(d => {
          const s = makeTab(d.name, false);
          s.key = d.key; s.detached = true;
          s.term.write(`\x1b[36m▶ GRIDLINK · ${d.name}\x1b[0m\x1b[90m（接回后台保留的会话）\x1b[0m\r\n`);
          return { key: d.key, sid: s.sid, recv: 0, cols: s.term.cols, rows: s.term.rows };
        });
        if (list.length) { wsSend({ t: 'attach', list }); toast(`已接回 ${list.length} 个在后台保留的会话`); renderHosts(); updateGlobe(); updateKpis(); }
        break;
      }
      case 'ask': S.asks.push(m); if (S.asks.length === 1) showAsk(); break;
      case 'askCancel': { const i = S.asks.findIndex(a => a.qid === m.qid); if (i === 0) { S.asks.shift(); closeDlg(); showAsk(); } else if (i > 0) S.asks.splice(i, 1); break; }
      case 'metrics': onMetrics(m); break;
      case 'traffic': {
        const per = {};
        for (const x of m.list) { const s = bySid(x.sid); if (s) { s.rx = x.rx; s.tx = x.tx; } per[x.name] = (per[x.name] || 0) + x.rx + x.tx; }
        S.traffic = per;
        updateGlobe(); // 只影响地球上飞线的数据包，顶部数字不用每秒重算
        break;
      }
      case 'audit': addAudit(m.ev, true); break;
      case 'auditHistory': $('audit').innerHTML = ''; m.list.forEach(ev => addAudit(ev, false)); break;
      case 'saved': onSaved(m); break;
      case 'hello': UP.token = m.upToken || ''; break;
      case 'upCheck': { const r = UP.waits.get(m.rid); if (r) { UP.waits.delete(m.rid); r(m); } break; }
      default:
    }
  }

  /* ================= 状态计算 ================= */
  const bySid = sid => S.sessions.find(s => s.sid === sid);

  // 写入终端前给 ll / ls -l 的目录列表分色（lscolor.js）；vim、htop 等全屏程序（备用屏幕）不处理。命令面板可以关掉
  const LSC = { on: store.get('lsColor', true) };
  // 流量控制：终端还没处理完的字数超过 FLOW_HI，就让后台暂停读这个会话的 SSH 输出，降到 FLOW_LO 以下再继续
  // （见 server.js 的 setFlow）。cat 一个大文件时页面不会被灌爆卡死，Ctrl+C 也能马上停下来。
  // 页面在后台看不见时不暂停：浏览器会把后台页面放慢，暂停的话服务器上正在跑的程序会一直等着
  const FLOW_HI = 512 * 1024, FLOW_LO = 64 * 1024;
  function setPaused(s, on) {
    if (s.paused === on) return;
    s.paused = on;
    wsSend({ t: 'flow', sid: s.sid, on: !on });
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) for (const s of S.sessions) setPaused(s, false); });
  function writeOut(s, d) {
    const n = d.length, sid = s.sid;
    s.fq = (s.fq || 0) + n;
    const done = () => { if (s.sid !== sid) return; s.fq -= n; if (s.paused && s.fq < FLOW_LO) setPaused(s, false); }; // 重连后旧的回调不算数
    const st = s.lsSt || (s.lsSt = { pend: '' });
    clearTimeout(s.lsT);
    const L = window.LsColor;
    if (!LSC.on || !L || s.term.buffer.active.type === 'alternate') { s.term.write(st.pend + d, done); st.pend = ''; }
    else {
      const user = (S.byName[s.name] || {}).user || '';
      s.term.write(L.feed(st, d, user), done);
      if (st.pend) s.lsT = setTimeout(() => { if (st.pend) s.term.write(L.flush(st, user)); }, 40); // 半行最多等 40ms
    }
    if (s.fq > FLOW_HI && !document.hidden) setPaused(s, true);
  }
  // 发给后台的输入按 32K 字一段：一次粘贴几 MB 的文本时，一条消息超过后台 2MB 的上限会把整个页面的连接断掉
  function sendIn(sid, d) {
    for (let i = 0; i < d.length;) {
      let j = Math.min(d.length, i + 32768);
      const c = d.charCodeAt(j - 1);
      if (j < d.length && c >= 0xd800 && c <= 0xdbff) j--; // 不把一个 emoji（两个字符）劈成两半
      wsSend({ t: 'in', sid, d: d.slice(i, j) });
      i = j;
    }
  }
  function hostState(name) {
    if (S.sessions.some(s => s.name === name && s.state === 'connected')) return 'live';
    if (S.sessions.some(s => s.name === name && s.state === 'connecting')) return 'connecting';
    const st = S.status[name];
    return st ? st.st : 'unknown';
  }
  const STATE_LABEL = { live: '已连接', connecting: '连接中', ok: '可达', down: '不通', via: '经跳板', unknown: '未检测' };

  /* ================= 主机清单 ================= */
  function renderHosts() {
    const list = $('hlist');
    if (S.cfgError) { list.innerHTML = `<div class="cfgerr">${esc(S.cfgError)}<br>请修正 config.json 后点「重新载入」。</div>`; return; }
    if (!S.hosts.length) {
      list.innerHTML = `<div class="hempty">还没有服务器。<br>点上面的 <b class="c">＋ 添加</b> 填写地址和用户名；<br>已经在用 <code>~/.ssh/config</code> 的话，打开设置里的导入选项即可自动显示。<br><button class="btn pri" type="button" data-act="add">＋ 添加第一台服务器</button></div>`;
      return;
    }
    const q = S.filterTxt;
    const groups = {};
    for (const h of S.hosts) {
      const st = hostState(h.name);
      if (q && !`${h.name} ${h.host} ${h.user} ${h.group} ${h.note}`.toLowerCase().includes(q)) continue;
      if (S.filterSt === 'ok' && !['ok', 'live'].includes(st)) continue;
      if (S.filterSt === 'down' && st !== 'down') continue;
      if (S.filterSt === 'live' && st !== 'live') continue;
      (groups[h.group] = groups[h.group] || []).push([h, st]);
    }
    let html = '';
    for (const g of Object.keys(groups)) {
      const arr = groups[g];
      html += `<div class="grp"><span>${esc(g)}</span><span>${arr.filter(x => ['ok', 'live'].includes(x[1])).length}/${arr.length}</span></div>`;
      for (const [h, st] of arr) {
        const s = S.status[h.name];
        const rt = st === 'live' ? (s && s.rtt ? s.rtt + ' ms' : '在线') : st === 'ok' ? (s && s.rtt ? s.rtt + ' ms' : '可达') : STATE_LABEL[st];
        const n = S.sessions.filter(x => x.name === h.name && x.state === 'connected').length;
        html += `<div class="hi st-${st}${h.name === S.selected ? ' sel' : ''}" data-name="${esc(h.name)}" role="button" tabindex="0" title="${esc(h.note || '')}">
          <i class="dot"></i>
          <div class="hn"><b>${esc(h.name)}</b><small>${esc(h.user)}@${esc(h.host)}${h.port !== 22 ? ':' + h.port : ''}${h.jump ? ' ⇠ ' + esc(h.jump) : ''}</small></div>
          <div class="hm">${n ? `<span class="ssh-on">SSH${n > 1 ? '×' + n : ''}</span>` : ''}<span class="rtt">${esc(rt)}</span><button class="edit" type="button" data-edit="${esc(h.name)}" title="编辑" aria-label="编辑 ${esc(h.name)}">✎</button></div>
        </div>`;
      }
    }
    list.innerHTML = html || '<div class="hempty">没有符合筛选条件的服务器。</div>';
  }
  // 双击连接：自己判断（同一台 450ms 内点两次）。浏览器的 dblclick 在列表重绘后不可靠
  let lastHostClick = { name: null, t: 0 };
  $('hlist').addEventListener('click', e => {
    if (e.target.closest('[data-act="add"]')) return openForm(null);
    const ed = e.target.closest('[data-edit]'); if (ed) { e.stopPropagation(); return openForm(ed.dataset.edit); }
    const el = e.target.closest('.hi'); if (!el) return;
    const name = el.dataset.name, now = performance.now();
    if (lastHostClick.name === name && now - lastHostClick.t < 450) {
      lastHostClick = { name: null, t: 0 };
      el.classList.remove('launch'); void el.offsetWidth; el.classList.add('launch');
      openSession(name);
      return;
    }
    lastHostClick = { name, t: now };
    select(name);
  });
  $('hlist').addEventListener('keydown', e => {
    const el = e.target.closest('.hi'); if (!el) return;
    if (e.key === 'Enter') { e.preventDefault(); openSession(el.dataset.name); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const all = [...$('hlist').querySelectorAll('.hi')], i = all.indexOf(el);
      const n = all[Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      select(n.dataset.name, true);
      const again = $('hlist').querySelector(`.hi[data-name="${CSS.escape(n.dataset.name)}"]`); if (again) again.focus();
    }
  });
  $('hostFilter').addEventListener('input', e => { S.filterTxt = e.target.value.trim().toLowerCase(); renderHosts(); });
  $('chips').addEventListener('click', e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.filterSt = b.dataset.f;
    $('chips').querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c === b)));
    renderHosts();
  });
  $('addBtn').onclick = () => openForm(null);
  $('probeBtn').onclick = () => wsSend({ t: 'probe' });
  $('reloadBtn').onclick = () => { wsSend({ t: 'reload' }); toast('已重新载入配置'); };

  function select(name, keepFocus) {
    if (!S.byName[name]) return;
    S.selected = name; store.set('selected', name);
    $('hlist').querySelectorAll('.hi').forEach(el => el.classList.toggle('sel', el.dataset.name === name)); // 只切换高亮，不重绘列表
    renderIntel(); updateGlobe();
    if (globe) globe.focus(name);
    if (!keepFocus) { const el = $('hlist').querySelector(`.hi[data-name="${CSS.escape(name)}"]`); if (el) el.scrollIntoView({ block: 'nearest' }); }
  }

  /* ================= 主机情报 ================= */
  function sshCommand(h) {
    const parts = ['ssh'];
    if (h.port !== 22) parts.push('-p', h.port);
    if (h.key) parts.push('-i', `"${h.key}"`);
    if (h.jump) { const j = S.byName[h.jump]; parts.push('-J', j ? `${j.user}@${j.host}${j.port !== 22 ? ':' + j.port : ''}` : h.jump); }
    parts.push(`${h.user}@${h.host}`);
    return parts.join(' ');
  }
  function chainNames(h) {
    const out = [h.name]; let cur = h, guard = 0;
    while (cur && cur.jump && guard++ < 5) { out.unshift(cur.jump); cur = S.byName[cur.jump]; if (cur && out.indexOf(cur.name) !== 0) break; }
    return out;
  }
  function renderIntel() {
    const el = $('intel');
    const h = S.byName[S.selected];
    if (!h) { el.innerHTML = '<p class="nomet">在左侧选择一台服务器，这里会显示它的连接链路、安全信息和实时指标。</p>'; return; }
    const st = hostState(h.name);
    const sess = S.sessions.filter(s => s.name === h.name);
    const live = sess.find(s => s.state === 'connected');
    const info = live && live.info ? live.info[live.info.length - 1] : null;
    const status = S.status[h.name];
    const mt = S.metrics[h.name];
    const metricsOff = S.settings && S.settings.metrics && !S.settings.metrics.enabled;
    let metHtml;
    if (mt && mt.data && live) {
      const d = mt.data;
      metHtml = `<div class="mets">
        <div class="met" id="mt-cpu" title="${esc(cpuTip(d))}"><span class="ml">CPU</span><b id="mv-cpu">${d.cpu != null ? Math.round(d.cpu) + '%' : '…'}</b><span class="msub" id="mv-cpu-s">${esc(cpuSub(d))}</span><canvas data-k="cpu"></canvas></div>
        <div class="met" id="mt-mem" title="${esc(memTip(d))}"><span class="ml">内存</span><b id="mv-mem">${d.mem != null ? Math.round(d.mem) + '%' : '—'}</b><span class="msub" id="mv-mem-s">${esc(memSub(d))}</span><canvas data-k="mem"></canvas></div>
        <div class="met"><span class="ml">入站</span><b id="mv-rx">${d.rx != null ? d.rx.toFixed(1) + ' Mb/s' : '…'}</b><canvas data-k="rx"></canvas></div>
        <div class="met"><span class="ml">出站</span><b id="mv-tx">${d.tx != null ? d.tx.toFixed(1) + ' Mb/s' : '…'}</b><canvas data-k="tx"></canvas></div>
      </div><div class="mdisk" id="mdisk">${diskHtml(d)}</div><div class="metx" id="metx">${metaLine(d)}</div>`;
    } else if (mt && mt.unsupported && live) {
      metHtml = '<p class="nomet">这台服务器读不到实时指标（不是 Linux，或不允许执行命令）。终端照常可用。</p>';
    } else if (metricsOff) {
      metHtml = '<p class="nomet">实时指标已在设置里关闭。</p>';
    } else {
      metHtml = `<p class="nomet">${live ? '正在读取实时指标…' : '连接后自动显示 CPU、内存、网络流量和磁盘占用（只读取 /proc 和 df，不安装任何东西）。'}</p>`;
    }
    // 链路
    const names = chainNames(h);
    let chain = `<span class="node me">我 · ${esc(S.settings ? S.settings.me.name : '本机')}</span>`;
    names.forEach((n, i) => {
      const hs = hostState(n), s2 = S.status[n];
      const bad = hs === 'down';
      const isLast = i === names.length - 1;
      const lbl = bad ? '✕' : s2 && s2.rtt && !S.byName[n]?.jump ? s2.rtt + 'ms' : '';
      chain += `<span class="link${bad ? ' bad' : hs === 'live' || (live && !isLast) ? '' : ' idle'}"><span>${lbl}</span></span><span class="node ${bad ? 'bad' : isLast ? 'tg' : ''}">${esc(n)}</span>`;
    });
    // 操作按钮放在主机名下面：连上以后指标和磁盘占用变多，以前在最底下的按钮会被挤出可见范围
    const acts = `<div class="acts">
        <button class="btn pri" type="button" id="aConn">${sess.length ? '再开一个终端' : 'SSH 连接'}</button>
        ${!h.jump ? '<button class="btn" type="button" id="aProbe">检测</button>' : ''}
        <button class="btn" type="button" id="aCopy" title="${esc(sshCommand(h))}">复制 ssh 命令</button>
        <button class="btn" type="button" id="aEdit">编辑</button>
      </div>`;
    const authCfg = h.key ? `私钥 ${h.key}` : h.agent ? 'ssh-agent' : h.hasPassword ? (h.plainPassword ? '已保存的密码（旧版明文，重新保存一次即可加密）' : '已保存的密码（加密），自动登录') : '默认密钥，不行再询问密码';
    el.innerHTML = `
      <div class="ih">
        <div class="ihn"><b>${esc(h.name)}</b><span class="pill ${st}">${STATE_LABEL[st]}</span></div>
        <div class="ihm">${esc(h.user)}@${esc(h.host)}:${h.port} · ${esc(h.group)}${h.source === 'ssh-config' ? ' · 来自 ~/.ssh/config' : ''}
          ${status && status.st === 'down' ? `<br><span class="r">${esc(status.msg || '不通')}</span>` : ''}${h.note ? `<br>${esc(h.note)}` : ''}</div>
        ${geoHtml(h)}
      </div>
      ${acts}
      ${metHtml}
      <div class="blk"><h3>连接链路</h3><div class="chain">${chain}</div></div>
      <div class="blk sec"><h3>安全</h3><dl class="kv">
        <dt>认证配置</dt><dd>${esc(authCfg)}</dd>
        ${info ? `<dt>本次认证</dt><dd class="ok">${esc(info.auth || '—')}</dd><dt>密钥交换</dt><dd>${esc(info.kex || '—')}</dd><dt>加密算法</dt><dd>${esc(info.cipher || '—')}</dd>` : ''}
        <dt>主机指纹</dt>${h.fp ? `<dd class="ok">${esc(h.fp)}<button class="btn sm mini" type="button" id="forgetFp" title="下次连接时重新确认指纹">忘记</button></dd>` : '<dd class="warn">尚未信任（第一次连接时确认）</dd>'}
      </dl></div>`;
    $('aConn').onclick = () => openSession(h.name);
    if ($('aProbe')) $('aProbe').onclick = () => { wsSend({ t: 'probe', name: h.name }); toast(`正在检测 ${h.name}…`); };
    $('aCopy').onclick = () => copyText(sshCommand(h), '已复制：' + sshCommand(h));
    $('aEdit').onclick = () => openForm(h.name);
    if ($('forgetFp')) $('forgetFp').onclick = async () => {
      if (await confirmDlg('忘记主机指纹？', `下次连接 ${h.name} 时会重新显示指纹让你确认。服务器重装后可以这样做。`, '忘记')) wsSend({ t: 'forgetKey', name: h.name });
    };
    drawIntelSparks();
  }
  const GEO_SRC = { manual: ['手动', 'manual'], ip: ['按 IP', 'ip'], jump: ['跟随跳板', ''], private: ['内网', ''], pending: ['定位中', ''], error: ['定位失败', ''], off: ['未定位', ''] };
  function geoHtml(h) {
    const g = h.geo || {};
    const [lbl, cls] = GEO_SRC[g.src] || ['未定位', ''];
    const place = g.place || (g.src === 'private' ? '内网地址，先放在你附近' : g.src === 'pending' ? '正在按 IP 查询位置…' : g.src === 'error' ? (g.error || '查询失败') : g.src === 'off' ? 'IP 定位已关闭，可在编辑里填城市' : '位置未知');
    return `<div class="geo"><i class="${cls}">${lbl}</i>${esc(place)}${g.ip ? ` <small class="selectable">${esc(g.ip)}</small>` : ''}${g.org ? ` <small>${esc(g.org)}</small>` : ''}</div>`;
  }
  // 磁盘：每个挂载点一根占用条，75% 变黄、90% 变红；标题行带实时读写速度
  const gib = v => v >= 1024 ? (v / 1024).toFixed(1) + ' TiB' : v >= 100 ? Math.round(v) + ' GiB' : v.toFixed(1) + ' GiB';
  const mbs = v => (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' MB/s';
  function diskHtml(d) {
    if (!d.disks || !d.disks.length) return '';
    const io = d.dr != null ? `<span class="dio">读 <b>${mbs(d.dr)}</b><i></i>写 <b>${mbs(d.dw)}</b></span>` : '';
    return `<div class="dhd"><span class="ml">磁盘</span>${io}</div>` + d.disks.map(x => {
      const lv = x.pct >= 90 ? ' hot' : x.pct >= 75 ? ' warn' : '';
      return `<div class="drow${lv}" title="${esc(x.fs)} 挂载在 ${esc(x.mount)}：已用 ${gib(x.usedGiB)}，共 ${gib(x.sizeGiB)}，剩余 ${gib(Math.max(0, x.sizeGiB - x.usedGiB))}"><span class="dm">${esc(x.mount)}</span><span class="dbar"><i style="width:${Math.min(100, x.pct).toFixed(1)}%"></i></span><b>${Math.round(x.pct)}%</b><small>${gib(x.usedGiB)} / ${gib(x.sizeGiB)}</small></div>`;
    }).join('');
  }
  // 磁盘快满（≥ 90%）：每台每次打开页面只提醒一次
  const diskWarned = new Set();
  function diskAlert(name, d) {
    const full = (d.disks || []).filter(x => x.pct >= 90);
    if (!full.length || diskWarned.has(name)) return;
    diskWarned.add(name);
    const txt = `${name} 磁盘快满了：${full.map(x => `${x.mount} ${Math.round(x.pct)}%`).join('、')}`;
    toast(txt, true); astroSay(txt, 'sad', 6000);
  }
  // CPU、内存格子里的第二行：几核 + 型号；已用 / 总量。完整内容放在鼠标悬停提示里
  const shortCpu = m => String(m || '').replace(/^(Intel|AMD)\s+/i, '').replace(/\s*@.*$/, '').replace(/\s+\d+-Core$/i, '');
  const cpuSub = d => [d.cores ? `${d.cores} 核` : '', shortCpu(d.cpuModel)].filter(Boolean).join(' · ');
  const cpuTip = d => [d.cores ? `${d.cores} 个逻辑核` : '', d.cpuModel || ''].filter(Boolean).join('\n');
  const gb = v => (v >= 100 ? Math.round(v) : v.toFixed(1));
  const memSub = d => (d.memTotalGiB ? `${d.memUsedGiB != null ? gb(d.memUsedGiB) + ' / ' : ''}${gb(d.memTotalGiB)} GiB` : '');
  const memTip = d => (d.memTotalGiB ? `总内存 ${gb(d.memTotalGiB)} GiB${d.memUsedGiB != null ? `，已用 ${gb(d.memUsedGiB)} GiB，可用 ${gb(d.memTotalGiB - d.memUsedGiB)} GiB` : ''}` : '');
  function metaLine(d) {
    const up = d.uptime ? `已运行 ${Math.floor(d.uptime / 86400)} 天 ${Math.floor(d.uptime % 86400 / 3600)} 小时` : '';
    return [d.load != null ? `负载 ${d.load.toFixed(2)}` : '', up].filter(Boolean).join(' · '); // 核数和内存总量在上面的格子里
  }
  function onMetrics(m) {
    const cur = S.metrics[m.name] || (S.metrics[m.name] = { cpu: Array(40).fill(0), mem: Array(40).fill(0), rx: Array(40).fill(0), tx: Array(40).fill(0), data: null });
    if (m.unsupported) { cur.unsupported = true; cur.data = null; }
    else if (m.stopped) { delete S.metrics[m.name]; }
    else {
      cur.unsupported = false;
      const first = !cur.data;
      cur.data = m.m;
      diskAlert(m.name, m.m);
      for (const k of ['cpu', 'mem', 'rx', 'tx']) if (m.m[k] != null) { cur[k].push(m.m[k]); cur[k].shift(); }
      if (m.name === S.selected) {
        if (first || !$('mv-cpu')) { renderIntel(); return; }
        const d = m.m;
        $('mv-cpu').textContent = d.cpu != null ? Math.round(d.cpu) + '%' : '…';
        $('mv-mem').textContent = d.mem != null ? Math.round(d.mem) + '%' : '—';
        $('mv-cpu-s').textContent = cpuSub(d); $('mt-cpu').title = cpuTip(d);
        $('mv-mem-s').textContent = memSub(d); $('mt-mem').title = memTip(d);
        $('mv-rx').textContent = d.rx != null ? d.rx.toFixed(1) + ' Mb/s' : '…';
        $('mv-tx').textContent = d.tx != null ? d.tx.toFixed(1) + ' Mb/s' : '…';
        $('mdisk').innerHTML = diskHtml(d);
        $('metx').textContent = metaLine(d);
        drawIntelSparks();
      }
      return;
    }
    if (m.name === S.selected) renderIntel();
  }
  function drawIntelSparks() {
    const mt = S.metrics[S.selected]; if (!mt) return;
    const col = { cpu: '#5cf2ff', mem: '#7fa6ff', rx: '#2ee6b6', tx: '#3d9bff' };
    document.querySelectorAll('.met canvas').forEach(cv => { const k = cv.dataset.k; spark(cv, mt[k], col[k], k === 'cpu' || k === 'mem' ? 100 : 0); });
  }
  function spark(cv, data, color, max) {
    const dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const mx = max || Math.max(1e-6, ...data) * 1.15;
    c.strokeStyle = 'rgba(120,170,220,.1)'; c.lineWidth = 1;
    for (let i = 1; i < 3; i++) { const y = Math.round(h * i / 3) + .5; c.beginPath(); c.moveTo(0, y); c.lineTo(w, y); c.stroke(); }
    const xs = i => i / (data.length - 1) * (w - 3), ys = v => h - 2 - (v / mx) * (h - 4);
    const path = new Path2D(); data.forEach((v, i) => (i ? path.lineTo(xs(i), ys(v)) : path.moveTo(xs(i), ys(v))));
    const fill = new Path2D(path); fill.lineTo(xs(data.length - 1), h); fill.lineTo(0, h); fill.closePath();
    const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, color + '55'); gr.addColorStop(1, color + '00');
    c.fillStyle = gr; c.fill(fill); c.strokeStyle = color; c.lineWidth = 1.3; c.stroke(path);
    c.fillStyle = color; c.beginPath(); c.arc(xs(data.length - 1), ys(data[data.length - 1]), 2.2, 0, Math.PI * 2); c.fill();
  }

  /* ================= 终端会话 ================= */
  const panes = $('panes');
  function openSession(name) {
    const h = S.byName[name]; if (!h) return;
    if (!S.connected) { toast('后台服务未连接', true); return; }
    const s = makeTab(name, true);
    s.term.write(`\x1b[36m▶ GRIDLINK · ${h.name}\x1b[0m\r\n`);
    wsSend({ t: 'open', sid: s.sid, name, cols: s.term.cols, rows: s.term.rows });
    renderHosts(); updateGlobe(); updateKpis();
    fx.mood('think', 20000);
    astroSay(`正在连接 ${name}…`, 'think', 20000);
  }
  // 新建一个终端标签（show：切到这个标签）
  function makeTab(name, show) {
    const sid = 's' + (++sidSeq) + '-' + Date.now().toString(36);
    // 新终端必须在可见的容器里初始化，否则量不到字符尺寸，行列数会停在默认的 80×24
    for (const x of S.sessions) x.pane.hidden = true;
    $('empty').hidden = true;
    const pane = document.createElement('div'); pane.className = 'pane'; panes.appendChild(pane);
    const term = new window.Terminal({
      fontFamily: '"Cascadia Mono", Consolas, "Microsoft YaHei", monospace', fontSize: S.font, lineHeight: 1.18,
      // 粗体不换成浅色：提示符的绿色用户名、蓝色路径保持饱和的霓虹色（光晕见 style.css 末尾）
      drawBoldTextInBrightColors: false, fontWeightBold: '600',
      cursorBlink: true, cursorStyle: 'block', theme: THEME, scrollback: 8000, allowTransparency: true,
      rightClickSelectsWord: false, macOptionIsMeta: true,
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit); term.open(pane);
    try { fit.fit(); } catch { /* 容器还没布局好时，activate 里会再适配一次 */ }
    const s = { sid, name, term, fit, pane, state: 'connecting', t0: Date.now(), info: null, chain: null, unread: false, rx: 0, tx: 0 };
    term.onData(d => input(s, d));
    term.onResize(({ cols, rows }) => wsSend({ t: 'resize', sid: s.sid, cols, rows }));
    term.attachCustomKeyEventHandler(e => keyHandler(s, e));
    pane.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (S.globeDragged) { S.globeDragged = false; return; } // 刚才是右键拖动转地球
      const sel = term.getSelection();
      if (sel) { copyText(sel, '已复制'); term.clearSelection(); } else pasteInto(s);
    });
    S.sessions.push(s);
    if (show || !S.active) activate(s); else { pane.hidden = true; S.active.pane.hidden = false; renderTabs(); } // 后台新开的标签：先在可见状态下量好尺寸，再藏起来
    return s;
  }
  function reconnect(s) {
    if (!S.byName[s.name]) { toast(`配置里已经没有 ${s.name} 了`, true); return; }
    if (!S.connected) { toast('后台服务未连接', true); return; }
    s.sid = 's' + (++sidSeq) + '-' + Date.now().toString(36);
    s.state = 'connecting'; s.t0 = Date.now(); s.info = null; s.key = null; s.detached = false; s.recv = 0; s.fq = 0; s.paused = false;
    s.term.write('\r\n\x1b[36m▶ 重新连接…\x1b[0m\r\n');
    wsSend({ t: 'open', sid: s.sid, name: s.name, cols: s.term.cols, rows: s.term.rows });
    renderTabs(); renderHosts(); updateGlobe();
    fx.mood('think', 20000);
  }
  function input(s, d) {
    if (s.state === 'closed' || s.state === 'error') { if (d === '\r') reconnect(s); return; }
    if (s.state !== 'connected') return;
    if (S.broadcast) { for (const x of S.sessions) if (x.state === 'connected') sendIn(x.sid, d); }
    else sendIn(s.sid, d);
  }
  function keyHandler(s, e) {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') { const sel = s.term.getSelection(); if (sel) copyText(sel, '已复制'); return false; }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyV') { pasteInto(s); return false; }
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyK') { openPalette(); return false; }
    return true;
  }
  function pasteInto(s) {
    if (!navigator.clipboard || !navigator.clipboard.readText) { toast('浏览器不支持读取剪贴板，请用 Ctrl+Shift+V', true); return; }
    navigator.clipboard.readText().then(t => { if (t) s.term.paste(t); }, () => toast('浏览器没有允许读取剪贴板（地址栏左侧可以开启权限）', true));
  }
  function setState(s, state, msg, m) {
    const prev = s.state;
    s.state = state;
    const resumed = !!(m && m.resumed);
    if (state === 'connected') {
      s.info = m.infos; s.chain = m.chain; s.key = m.key || s.key; s.detached = false;
      s.t0 = resumed && m.t0 ? m.t0 : Date.now();
      if (resumed) toast(`已接回 ${s.name}（页面断开期间会话一直在后台保持着）`); // 不写进终端，理由同上
      if (s === S.active) { if (!resumed) glitch(); s.term.focus(); }
    } else if (state === 'closed' || state === 'error') {
      s.detached = false;
      if (prev !== 'closed' && prev !== 'error') s.term.write(`\r\n\x1b[33m■ ${msg || '连接已断开'} · 按 Enter 重新连接，或双击标签\x1b[0m\r\n`);
      // 取消这个会话还在等待的询问
      if (S.asks.length && S.asks[0].sid === s.sid) { S.asks.shift(); closeDlg(); showAsk(); }
      S.asks = S.asks.filter(a => a.sid !== s.sid);
    }
    renderTabs(); renderHosts(); updateKpis(); updateGlobe(); updateBcBar();
    if (s.name === S.selected) renderIntel();
    if (state === 'connected' && !resumed) celebrate(s);
    else if (state === 'error') { fx.mood('sad', 2600); astroSay(msg ? `呜…${msg}` : '连接失败了…', 'sad', 5200); }
    else if (state === 'closed' && prev === 'connecting') fx.mood('idle', 0);
  }
  function celebrate(s) {
    const tab = $('tabs').querySelector(`.tab[data-sid="${CSS.escape(s.sid)}"]`);
    const r = (tab && tab.offsetParent ? tab : $('tbody')).getBoundingClientRect();
    fx.confetti(r.left + r.width / 2, r.top + r.height / 2);
    fx.mood('happy', 2400);
    astroSay(`连上 ${s.name} 啦！`, 'happy', 3200);
  }
  function closeTab(s) {
    if (s.state === 'connected' || s.state === 'connecting') wsSend({ t: 'close', sid: s.sid });
    if (S.asks.some(a => a.sid === s.sid)) {
      for (const a of S.asks.filter(a => a.sid === s.sid)) wsSend({ t: 'answer', qid: a.qid, value: null });
      const wasFirst = S.asks[0] && S.asks[0].sid === s.sid;
      S.asks = S.asks.filter(a => a.sid !== s.sid);
      if (wasFirst) { closeDlg(); showAsk(); }
    }
    const i = S.sessions.indexOf(s);
    S.sessions.splice(i, 1);
    s.term.dispose(); s.pane.remove();
    if (S.active === s) { S.active = null; const n = S.sessions[Math.max(0, i - 1)]; if (n) activate(n); }
    renderTabs(); renderHosts(); updateKpis(); updateGlobe(); updateBcBar();
    if (s.name === S.selected) renderIntel();
  }
  function activate(s) {
    S.active = s; s.unread = false;
    for (const x of S.sessions) x.pane.hidden = x !== s;
    renderTabs();
    requestAnimationFrame(() => { try { s.fit.fit(); } catch { /* */ } s.term.focus(); });
    if (S.selected !== s.name) select(s.name, true);
  }
  function renderTabs() {
    $('empty').hidden = S.sessions.length > 0;
    $('tabs').innerHTML = S.sessions.map(s => `<div class="tab st-${s.state === 'connected' ? 'live' : s.state}${s === S.active ? ' on' : ''}" role="tab" aria-selected="${s === S.active}" data-sid="${s.sid}" tabindex="0" title="${s.state === 'closed' || s.state === 'error' ? '双击重新连接' : esc(s.name) + ' · 双击再开一个会话'}">
        <i class="dot"></i>${esc(s.name)}${s.unread && s !== S.active ? '<i class="unread" title="有新输出"></i>' : ''}
        <button class="x" type="button" data-close="${s.sid}" aria-label="关闭 ${esc(s.name)}">×</button></div>`).join('') +
      `<button class="tab add" type="button" id="tabAdd" title="打开命令面板（Ctrl+Shift+K）">＋ 新会话</button>`;
    $('tabAdd').onclick = () => openPalette();
    const s = S.active;
    if (s) {
      const names = s.chain || chainNames(S.byName[s.name] || { name: s.name });
      $('tpath').innerHTML = `<b>我</b> ${names.map((n, i) => `<span class="hop">──▶</span> ${i === names.length - 1 ? `<b>${esc(n)}</b>` : esc(n)}`).join(' ')}` +
        (s.state === 'connected' && s.info ? ` · ${esc(s.info[s.info.length - 1].auth || '')}` : s.state === 'connecting' ? ' · 连接中…' : s.state === 'connected' ? '' : ' · 已断开');
    } else $('tpath').textContent = '未连接';
    updateTimer();
  }
  // 双击标签：断开的 → 重新连接；已连接（或正在连接）的 → 再开一个连到同一台服务器的新会话。
  // 单击会重绘整排标签，浏览器原生的 dblclick 在重绘后不触发，所以自己判断：同一个标签 450ms 内点两次
  let tabClick = { sid: null, at: 0 };
  $('tabs').addEventListener('click', e => {
    const x = e.target.closest('[data-close]'); if (x) { const s = bySid(x.dataset.close); if (s) closeTab(s); return; }
    const t = e.target.closest('.tab[data-sid]'); if (!t) return;
    const s = bySid(t.dataset.sid); if (!s) return;
    const now = performance.now();
    if (tabClick.sid === s.sid && now - tabClick.at < 450) { tabClick = { sid: null, at: 0 }; tabDouble(s); return; }
    tabClick = { sid: s.sid, at: now };
    activate(s);
  });
  function tabDouble(s) {
    if (s.state === 'closed' || s.state === 'error') { reconnect(s); return; }
    if (!S.byName[s.name]) { toast(`配置里已经没有 ${s.name} 了`, true); return; }
    openSession(s.name);
    toast(`已为 ${s.name} 新开一个会话`);
  }
  $('tabs').addEventListener('auxclick', e => { if (e.button !== 1) return; const t = e.target.closest('.tab[data-sid]'); if (t) { const s = bySid(t.dataset.sid); if (s) closeTab(s); } });
  $('tabs').addEventListener('keydown', e => { const t = e.target.closest('.tab[data-sid]'); if (t && e.key === 'Enter') { const s = bySid(t.dataset.sid); if (s) activate(s); } });
  new ResizeObserver(() => { if (S.active) { try { S.active.fit.fit(); } catch { /* */ } } }).observe(panes);

  function updateTimer() {
    const s = S.active, el = $('timer');
    if (s && s.state === 'connected') { el.hidden = false; el.textContent = dur(Date.now() - s.t0); } else el.hidden = true;
  }
  function glitch() { if (RM) return; const tb = $('tbody'); tb.classList.remove('glitch'); void tb.offsetWidth; tb.classList.add('glitch'); }
  function setFont(n) {
    S.font = Math.max(10, Math.min(24, n)); store.set('font', S.font);
    for (const s of S.sessions) { s.term.options.fontSize = S.font; }
    if (S.active) try { S.active.fit.fit(); } catch { /* */ }
  }
  $('fontDown').onclick = () => setFont(S.font - 1);
  $('fontUp').onclick = () => setFont(S.font + 1);

  /* ---- 广播 ---- */
  function setBroadcast(on) {
    const live = S.sessions.filter(s => s.state === 'connected');
    if (on && live.length < 2) { toast('至少要有 2 个已连接的会话才能广播', true); return; }
    S.broadcast = on;
    $('bcBtn').setAttribute('aria-pressed', String(on));
    wsSend({ t: 'broadcast', on, names: live.map(s => s.name) });
    updateBcBar();
    toast(on ? `广播已开启：键盘输入会同时发到 ${live.length} 个会话` : '广播已关闭');
    if (on) astroSay(`广播开启了，你打的字会同时发到 ${live.length} 个终端，小心哦`, 'think', 4200);
    if (S.active) S.active.term.focus();
  }
  function updateBcBar() {
    const live = S.sessions.filter(s => s.state === 'connected');
    if (S.broadcast && live.length < 2) { S.broadcast = false; $('bcBtn').setAttribute('aria-pressed', 'false'); }
    $('bcbar').hidden = !S.broadcast;
    if (S.broadcast) $('bcbar').innerHTML = `▲ 广播中 · 键盘输入同时发送到：${live.map(s => `<span class="t">${esc(s.name)}</span>`).join('')}`;
  }
  $('bcBtn').onclick = () => setBroadcast(!S.broadcast);

  /* ---- 上传文件到服务器（SFTP） ----
     入口：顶栏 ⇪、命令面板、把文件 / 文件夹拖到终端上。传到当前标签的服务器。
     先选目标目录（自动识别终端提示符里的当前目录），同名文件问是否覆盖，再逐个上传并显示进度，可随时取消。 */
  const UP = { token: '', rid: 0, waits: new Map(), job: null };
  const fmtSize = n => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
  const liveActive = () => (S.active && S.active.state === 'connected' ? S.active : null);
  // 从终端最后几行的提示符里找当前目录，例如 demo@web-01:~/app$ 或 root@db:/var/log#
  function cwdGuess(s) {
    try {
      const b = s.term.buffer.active, last = b.baseY + b.cursorY;
      for (let y = last; y >= Math.max(0, last - 3); y--) {
        const line = b.getLine(y); if (!line) continue;
        const m = /[:\s]((?:~|\/)[^\s:$#>]*)\s*[$#>%]\s*$/.exec(line.translateToString(true));
        if (m) return m[1];
      }
    } catch { /* */ }
    return '';
  }
  function upCheck(s, dir, files) {
    return new Promise(resolve => {
      const rid = ++UP.rid;
      UP.waits.set(rid, resolve);
      wsSend({ t: 'upCheck', rid, sid: s.sid, dir, files });
      setTimeout(() => { if (UP.waits.delete(rid)) resolve({ ok: false, msg: '服务器没有响应，请稍后再试' }); }, 20000);
    });
  }
  // 拖进来的东西 → [{ file, rel }]；文件夹会展开成里面的所有文件（rel 带子目录）
  function filesFromDrop(dt) {
    const entries = [...(dt.items || [])].filter(i => i.kind === 'file').map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    const plain = [...(dt.files || [])];
    return (async () => {
      if (!entries.length) return plain.map(f => ({ file: f, rel: f.name }));
      const out = [];
      const readAll = d => new Promise(res => { const r = d.createReader(), all = []; const next = () => r.readEntries(es => { if (!es.length) { res(all); return; } all.push(...es); next(); }, () => res(all)); next(); });
      const walk = async (e, prefix) => {
        if (out.length >= 5000) return;
        if (e.isFile) { const f = await new Promise((res, rej) => e.file(res, rej)).catch(() => null); if (f) out.push({ file: f, rel: prefix + e.name }); }
        else if (e.isDirectory) for (const c of await readAll(e)) await walk(c, prefix + e.name + '/');
      };
      for (const e of entries) await walk(e, '');
      return out;
    })();
  }
  const fromInput = inp => [...inp.files].map(f => ({ file: f, rel: f.webkitRelativePath || f.name }));

  // 上传对话框：items 为空时先让用户选文件
  function openUpload(items, s) {
    s = s || liveActive();
    if (!s) { toast(S.sessions.length ? '当前标签没有连上，连上以后再上传' : '先连接一台服务器，再上传文件', true); return; }
    if (UP.job && !UP.job.done) { toast('上一批文件还在上传，等它传完或先取消', true); return; }
    if (S.asks.length || (!$('dlg').hidden && !upDlgOpen())) { toast('请先处理弹出的对话框', true); return; }
    items = items || [];
    const guess = cwdGuess(s);
    const last = store.get('upDir:' + s.name, '');
    let dir = guess || last || '~', step = 'pick', conflict = null;
    const render = () => {
      const total = items.reduce((a, i) => a + i.file.size, 0);
      const chips = [...new Set([guess, last, '~', '/tmp'].filter(Boolean))].map(d => `<button class="chip-d" type="button" data-updir="${esc(d)}">${d === guess ? '终端当前目录 · ' : d === last ? '上次 · ' : ''}${esc(d)}</button>`).join('');
      const list = items.slice(0, 8).map(i => `<li><span>${esc(i.rel)}</span><small>${fmtSize(i.file.size)}</small></li>`).join('') + (items.length > 8 ? `<li class="more">…还有 ${items.length - 8} 个文件</li>` : '');
      openDlg({
        eyebrow: 'UPLOAD · SFTP · ' + s.name,
        title: '上传到服务器',
        body: `${items.length ? `<div class="up-sum"><b>${items.length}</b> 个文件 · ${fmtSize(total)}</div><ul class="up-list">${list}</ul>`
            : `<div class="up-pick"><p>选择要上传的文件，或者直接把文件 / 文件夹拖到左边的终端上。</p></div>`}
          <div class="up-pickbar"><button class="btn sm" type="button" id="upPickF">选择文件…</button><button class="btn sm" type="button" id="upPickD">选择文件夹…</button></div>
          <div class="field"><label class="fl" for="upDirIn">上传到服务器上的目录</label><input class="in mono" id="upDirIn" value="${esc(dir)}" spellcheck="false" autocomplete="off"></div>
          <div class="up-chips">${chips}</div>
          <p class="hint">支持 <code>~</code> 和相对路径（相对家目录）；目录不存在会自动创建。经跳板机的服务器也能直接传。</p>
          ${conflict ? `<div class="note warn">${conflict.dirExists ? '' : `目录 <code>${esc(conflict.dir)}</code> 还不存在，上传时会自动创建。<br>`}${conflict.exists.length ? `<b>${conflict.exists.length}</b> 个文件在服务器上已经存在：${conflict.exists.slice(0, 4).map(esc).join('、')}${conflict.exists.length > 4 ? ' 等' : ''}` : ''}</div>
            ${conflict.exists.length ? `<label class="opt-row" for="upOver"><span class="opt-ico" data-icon="shield"></span><span class="opt-txt"><b>覆盖已存在的文件</b><small>不勾选就跳过这些文件，只上传新的</small></span><input class="switch" type="checkbox" id="upOver"></label>` : ''}` : ''}
          <div class="note bad" id="upErr" hidden></div>`,
        actions: [{ label: '取消', cls: 'ghost', run: closeDlg }, { label: step === 'confirm' ? '继续上传' : '上传', cls: 'pri', id: 'upGo', run: go }],
      });
      // 右上角 × 和 Esc 也能关掉；如果这时弹出的已经是密码 / 指纹询问，交给原来的逻辑回答它
      dlgResolve = () => { dlgResolve = null; if (upDlgOpen()) closeDlg(); else dismissDlg(); };
      $('upGo').disabled = !items.length;
      $('upPickF').onclick = () => { dir = $('upDirIn').value; $('upFiles').value = ''; $('upFiles').click(); };
      $('upPickD').onclick = () => { dir = $('upDirIn').value; $('upFolder').value = ''; $('upFolder').click(); };
      $('upDirIn').addEventListener('input', () => { if (step === 'confirm') { step = 'pick'; conflict = null; dir = $('upDirIn').value; render(); $('upDirIn').focus(); } });
      $('upDirIn').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      document.querySelectorAll('[data-updir]').forEach(b => { b.onclick = () => { dir = b.dataset.updir; step = 'pick'; conflict = null; render(); }; });
      setTimeout(() => { const i = $('upDirIn'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 0);
    };
    UP.addItems = more => { items = items.concat(more).slice(0, 5000); step = 'pick'; conflict = null; render(); };
    async function go() {
      if (!items.length || $('upGo').disabled) return;
      if (s.state !== 'connected') { $('upErr').textContent = '会话已经断开，请重新连接后再上传'; $('upErr').hidden = false; return; }
      dir = $('upDirIn').value.trim() || '~';
      if (step === 'confirm' && conflict) {
        const over = !!($('upOver') && $('upOver').checked);
        closeDlg();
        runUpload(s, items, conflict.dir, over, over ? new Set() : new Set(conflict.exists));
        return;
      }
      $('upGo').disabled = true; $('upGo').textContent = '检查中…';
      const r = await upCheck(s, dir, items.map(i => i.rel));
      if ($('dlg').hidden) return;
      if (!r.ok) { $('upGo').disabled = false; $('upGo').textContent = '上传'; $('upErr').textContent = r.msg || '检查目录失败'; $('upErr').hidden = false; return; }
      if (r.exists.length || !r.dirExists) { conflict = r; step = 'confirm'; render(); return; }
      closeDlg();
      runUpload(s, items, r.dir, false, new Set());
    }
    render();
  }
  const upDlgOpen = () => !$('dlg').hidden && !!$('upDirIn'); // 当前弹出的是上传对话框（不是密码框等）
  for (const id of ['upFiles', 'upFolder']) $(id).addEventListener('change', e => { const it = fromInput(e.target); if (it.length && UP.addItems && upDlgOpen()) UP.addItems(it); });

  // 逐个上传（一次一个，SFTP 通道不会被挤爆），显示总进度、速度、每个文件的状态
  function runUpload(s, items, dir, overwrite, skip) {
    store.set('upDir:' + s.name, dir);
    const list = items.filter(i => !skip.has(i.rel));
    const job = UP.job = { s, dir, list, done: false, cancelled: false, xhr: null, ok: 0, fail: 0, skipped: items.length - list.length, sent: 0, total: list.reduce((a, i) => a + i.file.size, 0), t0: performance.now() };
    const batch = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const X = $('xfer'), rows = $('xfList');
    X.hidden = false; X.classList.remove('done', 'bad');
    $('xfTitle').textContent = `上传到 ${s.name}`;
    $('xfCancel').hidden = false; $('xfClose').hidden = true;
    rows.innerHTML = list.slice(0, 300).map((i, k) => `<div class="xf-row" data-k="${k}"><span class="n" title="${esc(i.rel)}">${esc(i.rel)}</span><small>${fmtSize(i.file.size)}</small><em>等待</em></div>`).join('') +
      (list.length > 300 ? `<div class="xf-row more">…还有 ${list.length - 300} 个文件</div>` : '');
    const rowOf = k => rows.querySelector(`.xf-row[data-k="${k}"]`);
    const mark = (k, cls, txt) => { const r = rowOf(k); if (!r) return; r.className = 'xf-row ' + cls; r.querySelector('em').textContent = txt; if (cls === 'run') r.scrollIntoView({ block: 'nearest' }); };
    const sum = () => {
      const sec = Math.max(0.3, (performance.now() - job.t0) / 1000);
      $('xfSum').textContent = `${job.ok + job.fail}/${list.length} · ${fmtSize(job.sent)} / ${fmtSize(job.total)}${job.done ? '' : ' · ' + fmtBytes(job.sent / sec)}`;
      $('xfBar').style.width = (job.total ? Math.min(100, job.sent / job.total * 100) : 100) + '%';
    };
    astroSay(`开始往 ${s.name} 送 ${list.length} 个文件～`, 'think', 3000);
    (async () => {
      for (let k = 0; k < list.length && !job.cancelled; k++) {
        const it = list[k], base = job.sent;
        mark(k, 'run', '0%');
        const r = await new Promise(resolve => {
          const xhr = job.xhr = new XMLHttpRequest();
          const q = new URLSearchParams({ sid: s.sid, dir, rel: it.rel, batch, overwrite: overwrite ? '1' : '0' });
          xhr.open('POST', '/upload?' + q.toString());
          xhr.setRequestHeader('X-GridLink-Token', UP.token);
          xhr.upload.onprogress = e => { if (!e.lengthComputable) return; job.sent = base + e.loaded; mark(k, 'run', Math.floor(e.loaded / Math.max(1, e.total) * 100) + '%'); sum(); };
          xhr.onload = () => { let j = null; try { j = JSON.parse(xhr.responseText); } catch { /* */ } resolve(j || { ok: false, msg: `HTTP ${xhr.status}` }); };
          xhr.onerror = () => resolve({ ok: false, msg: '和本机后台的连接断了' });
          xhr.onabort = () => resolve({ ok: false, msg: '已取消', aborted: true });
          xhr.send(it.file);
        });
        job.sent = base + it.file.size;
        if (r.ok) { job.ok++; mark(k, 'ok', r.replaced ? '✓ 已覆盖' : '✓'); }
        else { job.fail++; mark(k, 'bad', (r.aborted ? '' : '✕ ') + (r.msg || '失败')); if (r.aborted) job.sent = base; }
        sum();
        if (!r.ok && /会话已断开|页面已过期/.test(r.msg || '')) { job.cancelled = true; toast(r.msg, true); }
      }
      if (job.cancelled) for (let k = job.ok + job.fail; k < list.length; k++) mark(k, 'skip', '已取消');
      job.done = true; job.xhr = null;
      wsSend({ t: 'upDone', sid: s.sid, batch, cancelled: job.cancelled });
      $('xfCancel').hidden = true; $('xfClose').hidden = false;
      sum();
      const extra = (job.skipped ? `，跳过已存在的 ${job.skipped} 个` : '') + (job.fail ? `，失败 ${job.fail} 个` : '');
      if (job.fail || job.cancelled) {
        X.classList.add('bad');
        toast(`${job.cancelled ? '上传已取消' : '上传完成'}：成功 ${job.ok} 个${extra}`, !job.ok);
        if (!job.ok) astroSay('呜…文件没送过去，看看面板里的原因吧', 'sad', 4200);
      } else {
        X.classList.add('done');
        toast(`已上传 ${job.ok} 个文件到 ${s.name}:${dir}${extra}`);
        astroSay(`${job.ok} 个文件已经送到 ${s.name} 啦！`, 'happy', 3600);
        const r = $('xfer').getBoundingClientRect(); fx.confetti(r.left + r.width / 2, r.top + 20);
        setTimeout(() => { if (UP.job === job) X.hidden = true; }, 6000);
      }
    })();
  }
  $('xfCancel').onclick = () => { const j = UP.job; if (!j || j.done) return; j.cancelled = true; if (j.xhr) j.xhr.abort(); };
  $('xfClose').onclick = () => { $('xfer').hidden = true; };
  $('upBtn').onclick = () => openUpload();

  // 拖文件到终端上：显示“松开上传到 xxx”，松开后打开上传对话框；拖到页面别处不让浏览器打开文件
  (() => {
    const tb = $('tbody'), dz = $('dropZone');
    const hasFiles = e => !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files'));
    let depth = 0;
    const hide = () => { depth = 0; dz.hidden = true; };
    tb.addEventListener('dragenter', e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth++;
      const s = liveActive();
      $('dropTxt').textContent = s ? `松开上传到 ${s.name}` : '先连接一台服务器，再拖文件上来';
      dz.classList.toggle('no', !s); dz.hidden = false;
    });
    tb.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = liveActive() ? 'copy' : 'none'; });
    tb.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--depth <= 0) hide(); });
    tb.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); e.stopPropagation(); hide();
      const s = liveActive();
      if (!s) { toast('先连接一台服务器，再拖文件上来', true); return; }
      const p = filesFromDrop(e.dataTransfer); // 要在 drop 事件里同步取出条目
      p.then(items => { if (!items.length) { toast('没有可以上传的文件（空文件夹不会上传）', true); return; } if (upDlgOpen() && UP.addItems) UP.addItems(items); else openUpload(items, s); });
    });
    document.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
    document.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (upDlgOpen() && UP.addItems) { // 上传对话框开着时，拖到对话框上也能加文件
        filesFromDrop(e.dataTransfer).then(items => { if (items.length) UP.addItems(items); });
        return;
      }
      toast('把文件拖到左边的终端上就能上传到服务器');
    });
  })();

  function toggleMax() {
    const c = $('center'); const on = !c.classList.contains('max');
    c.classList.remove('mapmax'); $('mapMaxBtn').setAttribute('aria-pressed', 'false');
    c.classList.toggle('max', on);
    $('maxBtn').title = on ? '还原' : '终端最大化'; $('maxBtn').setAttribute('aria-pressed', String(on));
    $('restoreBtn').hidden = !on;
    if (S.active) requestAnimationFrame(() => { try { S.active.fit.fit(); } catch { /* */ } S.active.term.focus(); });
    setTimeout(() => globe && globe.reframe && globe.reframe(), 60);
  }
  $('maxBtn').onclick = toggleMax;
  $('restoreBtn').onclick = toggleMax;
  function toggleMapMax() {
    const c = $('center'); const on = !c.classList.contains('mapmax');
    c.classList.remove('max'); $('maxBtn').title = '终端最大化'; $('maxBtn').setAttribute('aria-pressed', 'false'); $('restoreBtn').hidden = true;
    c.classList.toggle('mapmax', on);
    $('mapMaxBtn').setAttribute('aria-pressed', String(on));
    if (!on && S.active) requestAnimationFrame(() => { try { S.active.fit.fit(); } catch { /* */ } });
    setTimeout(() => globe && globe.reframe && globe.reframe(), 60); // 地图全屏时地球在屏幕正中间
  }

  /* ---- 拖动条：调整地图和终端的高度（记住；双击恢复默认） ---- */
  (() => {
    const center = $('center'), bar = $('splitter');
    const apply = px => {
      const r = center.getBoundingClientRect();
      const h = Math.max(120, Math.min(px, r.height - 180));
      center.style.setProperty('--maph', h + 'px');
      return h;
    };
    const saved = store.get('mapH', null);
    if (saved) requestAnimationFrame(() => apply(saved));
    let dragging = false, last = null;
    bar.addEventListener('pointerdown', e => {
      dragging = true; last = null;
      bar.setPointerCapture(e.pointerId);
      bar.classList.add('drag'); center.classList.add('dragging');
      e.preventDefault();
    });
    bar.addEventListener('pointermove', e => { if (dragging) last = apply(e.clientY - center.getBoundingClientRect().top - 5); });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      bar.classList.remove('drag'); center.classList.remove('dragging');
      if (last) store.set('mapH', Math.round(last));
      if (S.active) { try { S.active.fit.fit(); } catch { /* */ } }
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    bar.addEventListener('dblclick', () => { center.style.removeProperty('--maph'); store.set('mapH', null); toast('已恢复默认高度'); });
    bar.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const h = apply($('netmap').getBoundingClientRect().height + (e.key === 'ArrowDown' ? 30 : -30));
      store.set('mapH', Math.round(h));
    });
  })();

  /* ---- 在终端里转地球：右键拖动、Alt+左键拖动、触摸板两指左右滑（松手后有惯性） ---- */
  (() => {
    const tb = $('tbody');
    let drag = null, vx = 0, vy = 0, raf = 0;
    const coast = () => {
      cancelAnimationFrame(raf);
      const step = () => {
        vx *= 0.9; vy *= 0.9;
        if (Math.abs(vx) + Math.abs(vy) < 0.08 || !globe) return;
        globe.rotateBy(vx, vy);
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    tb.addEventListener('pointerdown', e => {
      const alt = e.button === 0 && e.altKey, right = e.button === 2;
      if (!alt && !right) return;
      cancelAnimationFrame(raf);
      drag = { x: e.clientX, y: e.clientY, moved: false, right };
      if (alt) { e.preventDefault(); e.stopPropagation(); } // 不让终端开始选文字
    }, true);
    addEventListener('pointermove', e => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      if (!drag.moved) { drag.moved = true; tb.classList.add('spinning'); }
      drag.x = e.clientX; drag.y = e.clientY; vx = dx; vy = dy;
      if (globe) globe.rotateBy(dx, dy);
      e.preventDefault(); e.stopPropagation();
    }, true);
    addEventListener('pointerup', () => {
      if (!drag) return;
      S.globeDragged = drag.moved && drag.right;
      if (drag.moved) coast();
      drag = null; tb.classList.remove('spinning');
    }, true);
    tb.addEventListener('wheel', e => {
      // Alt+滚轮：缩放地球（朝鼠标指着的地方）；普通滚轮仍然是终端的滚动
      if (e.altKey) { e.preventDefault(); e.stopPropagation(); if (globe && globe.zoomAt) globe.zoomAt(e.clientX, e.clientY, e.deltaY, e.deltaMode, false); return; }
      if (e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.2) return; // 上下滑仍然是终端的滚动
      e.preventDefault(); e.stopPropagation();
      if (globe) globe.rotateBy(-e.deltaX * 0.6, 0);
    }, { passive: false, capture: true });
  })();

  /* ================= 地球 ================= */
  let globe = null;
  try { globe = window.Globe($('globe'), { online: true }); globe.onSelect = name => select(name); } catch (e) { console.error(e); }
  if (globe && window.Astro && window.Astro.setGlobe) window.Astro.setGlobe(globe); // 小 G 绕着地球飞
  $('zoomIn').onclick = () => globe && globe.zoom(1);
  $('streetBtn').onclick = () => openStreetView();
  $('zoomOut').onclick = () => globe && globe.zoom(-1);
  $('homeBtn').onclick = () => globe && globe.home();
  $('mapMaxBtn').onclick = toggleMapMax;
  let placesOn = store.get('places', true);
  const applyPlaces = () => { if (globe && globe.setPlaces) globe.setPlaces(placesOn); $('placesBtn').setAttribute('aria-pressed', String(!placesOn)); };
  $('placesBtn').onclick = () => { placesOn = !placesOn; store.set('places', placesOn); applyPlaces(); toast(placesOn ? '已显示地名' : '已隐藏地名'); };
  applyPlaces();
  addEventListener('online', () => updateGlobe());
  addEventListener('offline', () => updateGlobe());
  function updateGlobe() {
    if (!globe || !S.settings) return;
    const mapsOn = !S.settings.maps || S.settings.maps.online !== false;
    globe.setOnline(mapsOn);
    globe.setData({ me: S.settings.me, hosts: S.hosts, stateOf: hostState, traffic: S.traffic, selected: S.selected });
    const chip = $('mapChip'), hd = mapsOn && navigator.onLine;
    chip.title = hd ? '高清地图 · 在线' : mapsOn ? '离线底图（没联网）' : '离线底图';
    chip.classList.toggle('on', hd);
  }
  $('spinBtn').onclick = () => { if (globe) $('spinBtn').setAttribute('aria-pressed', String(!globe.toggleSpin())); };
  $('spinBtn').setAttribute('aria-pressed', String(RM)); // 默认自转（看全貌、没操作时才转）

  /* ================= KPI / 时钟 / 数据带 ================= */
  function updateKpis() {
    const ok = S.hosts.filter(h => ['ok', 'live'].includes(hostState(h.name))).length;
    setNum('kOnline', `${ok}/${S.hosts.length}`);
    setNum('kSess', S.sessions.filter(s => s.state === 'connected').length);
    setNum('kDown', S.hosts.filter(h => hostState(h.name) === 'down').length);
  }
  function setNum(id, v) {
    const el = $(id); if (el.textContent === String(v)) return;
    el.textContent = v; el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  }
  setInterval(() => { $('clock').textContent = hms(new Date()); updateTimer(); }, 1000);

  /* ================= 审计流 ================= */
  const TAG = { conn: 'CONN', fail: 'FAIL', key: 'KEY', cfg: 'CFG', cast: 'CAST', net: 'NET', file: 'FILE' };
  function addAudit(ev, fresh) {
    const el = $('audit');
    const d = new Date(ev.time);
    const div = document.createElement('div');
    div.className = `ev t-${ev.type}${fresh && !RM ? ' new' : ''}`;
    div.innerHTML = `<time>${hms(d)}</time><span class="tag">${TAG[ev.type] || ev.type.toUpperCase()}</span><p>${esc(ev.msg)}</p>`;
    el.prepend(div);
    while (el.children.length > 150) el.lastChild.remove();
  }

  /* ================= 图标 / 通用控件（分段按钮、显示密码、关闭按钮） ================= */
  const SV = 'viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"';
  const ICON = {
    lock: `<svg ${SV}><rect x="3" y="7" width="10" height="7"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>`,
    eye: `<svg ${SV}><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>`,
    eyeOff: `<svg ${SV}><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/><path d="M2.5 2.5l11 11"/></svg>`,
    radar: `<svg ${SV}><circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="3"/><path d="M8 8l4.2-4.2"/></svg>`,
    chart: `<svg ${SV}><path d="M2 13.5h12"/><path d="M3 10.5l3-3 3 2 4-5"/></svg>`,
    file: `<svg ${SV}><path d="M4 1.5h5l3 3v10H4z"/><path d="M9 1.5v3h3M6 8.5h4M6 11h4"/></svg>`,
    globe: `<svg ${SV}><circle cx="8" cy="8" r="6.2"/><path d="M1.8 8h12.4M8 1.8c2 2 2 10.4 0 12.4M8 1.8c-2 2-2 10.4 0 12.4"/></svg>`,
    pin: `<svg ${SV}><path d="M8 14.5s4.8-4.4 4.8-8a4.8 4.8 0 0 0-9.6 0c0 3.6 4.8 8 4.8 8z"/><circle cx="8" cy="6.5" r="1.8"/></svg>`,
    home: `<svg ${SV}><path d="M2.5 7.5L8 2.5l5.5 5"/><path d="M4 6.5v7h8v-7"/><path d="M6.8 13.5v-3.5h2.4v3.5"/></svg>`,
    shield: `<svg ${SV}><path d="M8 1.5l5 2v4c0 3.5-2.3 5.8-5 7-2.7-1.2-5-3.5-5-7v-4z"/><path d="M5.8 8l1.6 1.6 3-3.2"/></svg>`,
  };
  function hydrateIcons(root) {
    root.querySelectorAll('[data-icon]').forEach(el => { if (!el.firstElementChild) el.innerHTML = ICON[el.dataset.icon] || ''; });
    root.querySelectorAll('[data-eye]').forEach(b => { if (!b.firstElementChild) b.innerHTML = ICON.eye; });
  }
  hydrateIcons(document);
  function resetEye(id) { const inp = $(id), b = document.querySelector(`[data-eye="${id}"]`); inp.type = 'password'; if (b) { b.innerHTML = ICON.eye; b.setAttribute('aria-label', '显示密码'); } }
  const SEG_INPUT = { f_authSeg: 'f_auth', s_probeSeg: 's_probeInterval', s_fxSeg: 's_fx', s_keepSeg: 's_keep' };
  function setSeg(id, v) {
    const seg = $(id); let hit = null;
    seg.querySelectorAll('button').forEach(b => { const on = b.dataset.v === String(v); if (on) hit = b; b.setAttribute('aria-checked', String(on)); });
    if (!hit) { hit = seg.querySelector('button'); hit.setAttribute('aria-checked', 'true'); }
    $(SEG_INPUT[id]).value = hit.dataset.v;
    if (id === 'f_authSeg') syncAuth();
    if (id === 's_fxSeg' && fx.mode !== hit.dataset.v) fx.setMode(hit.dataset.v);
  }
  document.addEventListener('click', e => {
    const eye = e.target.closest('[data-eye]');
    if (eye) {
      const inp = $(eye.dataset.eye), show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      eye.innerHTML = show ? ICON.eyeOff : ICON.eye;
      eye.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
      inp.focus();
      return;
    }
    const sb = e.target.closest('.seg button');
    if (sb) { setSeg(sb.parentElement.id, sb.dataset.v); return; }
    const cl = e.target.closest('[data-close]');
    if (cl) $(cl.dataset.close).hidden = true;
  });

  /* ================= 询问框（密码 / 口令 / 指纹 / 确认） ================= */
  let dlgResolve = null;
  function openDlg({ eyebrow, title, body, actions, danger }) {
    $('dlgEyebrow').textContent = eyebrow;
    $('dlgTitle').textContent = title;
    $('dlgBody').innerHTML = body;
    const bar = $('dlgActions');
    bar.innerHTML = '';
    const mk = a => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn ' + (a.cls || ''); b.textContent = a.label;
      if (a.id) b.id = a.id;
      b.onclick = a.run; bar.appendChild(b);
    };
    actions.filter(a => a.left).forEach(mk);
    const g = document.createElement('span'); g.className = 'grow'; bar.appendChild(g);
    actions.filter(a => !a.left).forEach(mk);
    hydrateIcons($('dlgBody'));
    $('dlgSheet').classList.toggle('danger', !!danger);
    $('dlg').hidden = false;
  }
  function closeDlg() { $('dlg').hidden = true; dlgResolve = null; }
  function dismissDlg() {
    if ($('dlg').hidden) return;
    if (dlgResolve) dlgResolve(false);
    else if (S.asks.length) answer(S.asks[0].kind.startsWith('hostkey') ? false : null);
  }
  $('dlgX').onclick = dismissDlg;
  function answer(value) {
    const a = S.asks.shift(); if (!a) return;
    wsSend({ t: 'answer', qid: a.qid, value });
    closeDlg();
    showAsk();
    if (S.active) S.active.term.focus();
  }
  const where = a => `<b class="${a.kind === 'hostkey-changed' ? 'r' : 'c'}">${esc(a.name)}</b>（${esc(a.host)}:${a.port}）`;
  const fpCode = fp => esc(String(fp || '').replace(/^SHA256:/, ''));
  function showAsk() {
    const a = S.asks[0];
    if (!a) return;
    const s = bySid(a.sid);
    if (s && s !== S.active) activate(s);
    const who = s ? ' · ' + s.name : '';
    if (a.kind === 'password' || a.kind === 'passphrase') {
      const isPw = a.kind === 'password';
      const canSave = isPw && a.canSave;
      const retryText = a.reason === 'saved-wrong' ? '已保存的密码登录失败（可能密码已经改了），请输入新密码。' : a.retry ? `${isPw ? '密码' : '口令'}不对，请重新输入。` : '';
      const submitAsk = ok => {
        if (!ok) return answer(null);
        const on = $('askRem').checked;
        if (canSave) store.set('savePw', on);
        if (canSave && on) { fx.mood('love', 2200); astroSay('登录成功后我会把密码加密存好，下次自动登录～', 'love', 3600); }
        answer({ value: $('askIn').value, remember: !canSave && on, save: canSave && on });
      };
      openDlg({
        eyebrow: (isPw ? 'AUTH · PASSWORD' : 'AUTH · KEY PASSPHRASE') + who,
        title: isPw ? '输入密码' : '输入私钥口令',
        body: `<div class="target">${esc(isPw ? a.id : a.file)}</div>
          ${retryText ? `<div class="note bad">${retryText}</div>` : ''}
          <div class="field"><label class="fl" for="askIn">${isPw ? '密码' : '私钥口令'}</label>
            <div class="pw"><input class="in" type="password" id="askIn" autocomplete="off"><button class="eye" type="button" data-eye="askIn" aria-label="显示密码"></button></div></div>
          <label class="opt-row" for="askRem"><span class="opt-ico" data-icon="lock"></span>
            <span class="opt-txt"><b>${canSave ? '保存密码，下次自动登录' : '本次运行期间记住'}</b><small>${canSave ? '登录成功后才保存，用 Windows 账户加密存在本机' : '只保存在内存里，退出程序就清除'}</small></span>
            <input class="switch" type="checkbox" id="askRem"></label>`,
        actions: [{ label: '取消', cls: 'ghost', run: () => submitAsk(false) }, { label: isPw ? '登录' : '解锁私钥', cls: 'pri', run: () => submitAsk(true) }],
      });
      $('askRem').checked = canSave ? store.get('savePw', true) : false;
      const inp = $('askIn');
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submitAsk(true); } });
      setTimeout(() => inp.focus(), 0);
    } else if (a.kind === 'hostkey-new') {
      openDlg({
        eyebrow: 'HOST KEY · VERIFY' + who,
        title: '确认服务器身份',
        body: `<p>第一次连接 ${where(a)}，请核对它的主机指纹：</p>
          <div class="fp"><span class="k">主机指纹 · SHA256</span><code>${fpCode(a.fp)}</code></div>
          <p class="hint">主机指纹相当于服务器的“身份证号”。信任后 GRIDLINK 会记住它，以后每次连接自动核对，对不上就拦截并警告。</p>
          <p class="hint">自己刚开的服务器、地址也没填错，一般可以直接信任。想严格核对：AWS 在控制台「获取系统日志」里找 <code>SSH HOST KEY FINGERPRINTS</code>；其他服务器请管理员运行 <code>ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code>。</p>`,
        actions: [{ label: '取消', cls: 'ghost', run: () => answer(false) }, { label: '信任并连接', cls: 'pri', id: 'trustBtn', run: () => answer(true) }],
      });
      setTimeout(() => $('trustBtn') && $('trustBtn').focus(), 0);
    } else if (a.kind === 'hostkey-changed') {
      openDlg({
        eyebrow: 'SECURITY · HOST KEY CHANGED' + who,
        title: '主机指纹变了',
        danger: true,
        body: `<div class="note bad">可能是服务器重装或更换了，也可能有人在中间拦截连接。没有确认之前，请不要继续。</div>
          <p>${where(a)}</p>
          <div class="fp old"><span class="k">上次信任的指纹</span><code>${fpCode(a.old)}</code></div>
          <div class="fp"><span class="k">这次收到的指纹</span><code>${fpCode(a.fp)}</code></div>
          <label class="opt-row warnrow" for="chgOk"><span class="opt-ico" data-icon="shield"></span>
            <span class="opt-txt"><b>我已经和管理员确认过</b><small>这是服务器新的、正确的指纹</small></span>
            <input class="switch" type="checkbox" id="chgOk"></label>`,
        actions: [
          { label: '更新指纹并连接', cls: 'danger', id: 'chgBtn', left: true, run: () => { if ($('chgOk').checked) answer(true); } },
          { label: '拒绝连接', cls: 'pri', id: 'rejBtn', run: () => answer(false) },
        ],
      });
      $('chgBtn').disabled = true;
      $('chgOk').onchange = e => { $('chgBtn').disabled = !e.target.checked; };
      setTimeout(() => $('rejBtn').focus(), 0);
    }
  }
  function confirmDlg(title, text, okLabel, danger) {
    return new Promise(resolve => {
      if (S.asks.length) { resolve(false); return; } // 正在询问时不叠加
      const done = v => { closeDlg(); resolve(v); };
      openDlg({
        eyebrow: danger ? 'CONFIRM · CAUTION' : 'CONFIRM',
        title, danger,
        body: `<p>${esc(text)}</p>`,
        actions: [{ label: '取消', cls: 'ghost', run: () => done(false) }, { label: okLabel, cls: danger ? 'danger-fill' : 'pri', id: 'cfmOk', run: () => done(true) }],
      });
      dlgResolve = done;
      setTimeout(() => $('cfmOk').focus(), 0);
    });
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape') dismissDlg(); });

  /* ================= 服务器表单 ================= */
  let formOld = null, formConnect = false, delArmed = false;
  function fillDatalists() {
    if (S.settings) $('dl_cities').innerHTML = S.settings.cities.map(c => `<option value="${esc(c)}">`).join('');
    $('dl_groups').innerHTML = [...new Set(S.hosts.map(h => h.group))].map(g => `<option value="${esc(g)}">`).join('');
  }
  function openForm(name) {
    const h = name ? S.byName[name] : null;
    formOld = h && h.source === 'config' ? h.name : null;
    delArmed = false;
    $('formEyebrow').textContent = h ? 'HOST · EDIT' : 'HOST · NEW';
    $('formTitle').textContent = h ? `编辑 ${h.name}` : '添加服务器';
    $('formNote').hidden = !(h && h.source === 'ssh-config');
    $('formNote').textContent = '这台来自 ~/.ssh/config。保存后会在 GRIDLINK 的配置里存一份，以后以这份为准（不会修改 ~/.ssh/config）。';
    $('f_name').value = h ? h.name : '';
    $('f_group').value = h && h.group !== '未分组' ? h.group : '';
    $('f_host').value = h ? h.host : '';
    $('f_port').value = h ? h.port : (S.settings ? S.settings.defaults.port : 22);
    $('f_user').value = h ? h.user : (S.settings ? S.settings.defaults.user : '');
    $('f_key').value = h ? h.key : '';
    setSeg('f_authSeg', h && h.key ? 'key' : h && h.agent ? 'agent' : 'auto');
    $('f_password').value = '';
    resetEye('f_password');
    formHadPw = !!(h && h.hasPassword);
    $('f_password').placeholder = formHadPw ? '已保存（不修改就留空）' : '服务器的登录密码';
    $('f_savePw').checked = formHadPw;
    syncPwHint();
    $('f_jump').innerHTML = '<option value="">不经过跳板机（直连）</option>' + S.hosts.filter(x => !h || x.name !== h.name).map(x => `<option value="${esc(x.name)}">${esc(x.name)}（${esc(x.host)}）</option>`).join('')
      + (h && h.jump && !S.byName[h.jump] ? `<option value="${esc(h.jump)}">${esc(h.jump)}</option>` : '');
    $('f_jump').value = h ? h.jump : '';
    $('f_city').value = h ? h.city : '';
    $('f_note').value = h ? h.note : '';
    $('f_del').hidden = !formOld; $('f_del').textContent = '删除';
    $('formErr').hidden = true;
    $('form').hidden = false;
    $('form').querySelector('.mb').scrollTop = 0;
    setTimeout(() => (h ? $('f_host') : $('f_name')).focus(), 0);
  }
  const AUTH_DESC = {
    auto: '先试 ~/.ssh 里的默认密钥（id_ed25519 / id_ecdsa / id_rsa），不行再用密码。',
    key: '使用指定的私钥文件；私钥有口令时会询问。不行再用密码。',
    agent: '使用 Windows OpenSSH ssh-agent 里的密钥，不行再用密码。',
  };
  function syncAuth() {
    const v = $('f_auth').value;
    $('f_keyRow').hidden = v !== 'key';
    $('f_authDesc').textContent = AUTH_DESC[v] || '';
  }
  // 密码保存状态：勾选框 + 一句话说明保存后会发生什么
  let formHadPw = false;
  function syncPwHint() {
    const save = $('f_savePw').checked, pw = $('f_password').value, el = $('f_pwHint');
    let text, cls = '';
    if (save && pw) { text = '保存后加密存在本机（Windows 账户加密），下次连接自动登录。'; cls = 'ok'; }
    else if (save && formHadPw) { text = '✓ 已保存密码（加密），连接时自动登录。要改密码就在上面输入新的。'; cls = 'ok'; }
    else if (save) { text = '请在上面输入要保存的密码。'; cls = 'warn'; }
    else if (formHadPw) { text = '保存后会删除已保存的密码，以后每次连接时询问。'; cls = 'warn'; }
    else text = '不保存：每次连接时询问密码（登录弹窗里也可以勾选保存）。';
    el.textContent = text; el.className = cls;
  }
  $('f_password').addEventListener('input', () => { if ($('f_password').value) $('f_savePw').checked = true; syncPwHint(); });
  $('f_savePw').addEventListener('change', syncPwHint);
  function submitForm(connect) {
    const host = {
      name: $('f_name').value.trim(), group: $('f_group').value.trim(), host: $('f_host').value.trim(), port: $('f_port').value,
      user: $('f_user').value.trim(), auth: $('f_auth').value, key: $('f_key').value.trim(),
      password: $('f_savePw').checked ? $('f_password').value : '', clearPassword: !$('f_savePw').checked,
      jump: $('f_jump').value, city: $('f_city').value.trim(), note: $('f_note').value.trim(),
    };
    if (host.auth === 'key' && !host.key) { showFormErr('选了“指定私钥文件”，请填写私钥路径'); return; }
    if ($('f_savePw').checked && !host.password && !formHadPw) { showFormErr('勾选了“保存密码”，请填写密码；不想保存就取消勾选'); $('f_password').focus(); return; }
    formConnect = connect ? host.name : false;
    wsSend({ t: 'saveHost', host, old: formOld });
  }
  function showFormErr(msg) { $('formErr').textContent = msg; $('formErr').hidden = false; }
  $('hostForm').addEventListener('submit', e => { e.preventDefault(); submitForm(false); });
  $('f_saveConn').onclick = () => { if ($('hostForm').reportValidity()) submitForm(true); };
  $('f_del').onclick = () => {
    if (!delArmed) { delArmed = true; $('f_del').textContent = '再点一次确认删除'; return; }
    wsSend({ t: 'deleteHost', name: formOld });
  };
  function onSaved(m) {
    if (m.settings) { if (m.ok) { $('settings').hidden = true; toast('设置已保存'); } else toast(m.msg, true); return; }
    if (!m.ok) { if (!$('form').hidden) showFormErr(m.msg); else toast(m.msg, true); return; }
    $('form').hidden = true;
    if (m.deleted) { toast(`已删除 ${m.deleted}`); if (S.selected === m.deleted) S.selected = null; return; }
    toast(`已保存 ${m.name}`);
    S.selected = m.name; store.set('selected', m.name);
    if (formConnect === m.name) setTimeout(() => openSession(m.name), 50);
    formConnect = false;
  }

  /* ================= 设置 ================= */
  function openSettings() {
    const st = S.settings; if (!st) return;
    $('s_meName').value = st.me.name; $('s_meCity').value = st.me.city;
    $('s_probeOnStart').checked = !!st.probe.onStart;
    setSeg('s_probeSeg', String(st.probe.intervalSec || 0));
    $('s_metrics').checked = !!st.metrics.enabled; $('s_metricsInterval').value = st.metrics.intervalSec;
    setSeg('s_keepSeg', String(st.session ? st.session.keepMinutes : 30));
    $('s_importSsh').checked = !!st.importSshConfig;
    $('s_mapsOnline').checked = !st.maps || st.maps.online !== false;
    $('s_geoEnabled').checked = !st.geo || st.geo.enabled !== false;
    $('s_meAuto').checked = st.me.auto !== false;
    setSeg('s_fxSeg', fx.mode);
    $('settings').querySelector('.hint').textContent = st.me.src === 'ip'
      ? `已按公网 IP 定位到：${st.me.place}。关闭下面的「按 IP 推断我的位置」就改用这里填的城市。`
      : st.me.geoError ? `按 IP 定位失败（${st.me.geoError}），暂时使用这里填的城市。` : '地球上所有连线都从这里出发。';
    $('s_defUser').value = st.defaults.user; $('s_defPort').value = st.defaults.port;
    $('s_path').textContent = `数据目录 ${S.dataDir}`;
    $('s_path').title = S.dataDir;
    $('settings').hidden = false;
    $('settings').querySelector('.mb').scrollTop = 0;
    setTimeout(() => $('s_meName').focus(), 0);
  }
  $('setBtn').onclick = openSettings;
  $('setForm').addEventListener('submit', e => {
    e.preventDefault();
    wsSend({ t: 'saveSettings', settings: {
      meName: $('s_meName').value.trim(), meCity: $('s_meCity').value.trim(), probeOnStart: $('s_probeOnStart').checked,
      probeIntervalSec: $('s_probeInterval').value, metricsEnabled: $('s_metrics').checked, metricsIntervalSec: $('s_metricsInterval').value, keepMinutes: $('s_keep').value,
      importSshConfig: $('s_importSsh').checked, mapsOnline: $('s_mapsOnline').checked, geoEnabled: $('s_geoEnabled').checked, meAuto: $('s_meAuto').checked,defaultUser: $('s_defUser').value.trim(), defaultPort: $('s_defPort').value,
    } });
  });
  $('quitBtn').onclick = async () => {
    const n = S.sessions.filter(s => s.state === 'connected').length;
    if (await confirmDlg('退出 GRIDLINK？', n ? `${n} 个已连接的会话会全部断开。` : '后台服务会停止，下次从开始菜单或桌面图标打开。', '退出', true)) {
      wsSend({ t: 'quit' });
      setTimeout(() => { document.body.innerHTML = '<p style="padding:40px;font-family:sans-serif;color:#5f8796">GRIDLINK 已退出，可以关闭这个窗口了。</p>'; }, 300);
    }
  };

  /* ================= 命令面板 ================= */
  let palItems = [], palIdx = 0;
  function actions() {
    const list = S.hosts.map(h => ({ kind: 'conn', label: h.name, hint: `${h.user}@${h.host} · ${STATE_LABEL[hostState(h.name)]}`, run: () => openSession(h.name) }));
    list.push(
      { label: '添加服务器', hint: '新建', run: () => openForm(null) },
      { label: '检测所有服务器的连通性', hint: '检测', run: () => wsSend({ t: 'probe' }) },
      { label: S.broadcast ? '关闭广播输入' : '开启广播输入', hint: '广播 broadcast', run: () => setBroadcast(!S.broadcast) },
      { label: S.active && S.active.state === 'connected' ? `上传文件到 ${S.active.name}` : '上传文件到服务器', hint: '上传 upload sftp', run: () => openUpload() },
      { label: LSC.on ? '关闭目录列表着色（ls -l）' : '开启目录列表着色（ls -l）', hint: '着色 color ll', run: () => { LSC.on = !LSC.on; store.set('lsColor', LSC.on); toast(LSC.on ? '已开启：ll / ls -l 的权限、归属者、大小、文件名分色显示' : '已关闭目录列表着色'); } },
      { label: '清空当前终端屏幕', hint: 'clear', run: () => S.active && S.active.term.clear() },
      { label: '终端最大化 / 还原', hint: '布局', run: toggleMax },
      { label: '字体放大', hint: 'A+', run: () => setFont(S.font + 1) },
      { label: '字体缩小', hint: 'A−', run: () => setFont(S.font - 1) },
      { label: '设置', hint: 'settings', run: openSettings },
      { label: '重新载入配置文件', hint: 'reload', run: () => wsSend({ t: 'reload' }) },
    );
    list.push({ label: '看地图中心这里的 360° 街景', hint: '街景 street view 谷歌', run: openStreetView });
    if (S.selected) list.push({ label: `编辑 ${S.selected}`, hint: '编辑', run: () => openForm(S.selected) });
    return list;
  }
  /* ---------- 地点搜索：本地地名库立刻出结果；按回车在线搜（车站、地址、景点） ---------- */
  let geoToken = 0;
  const placeItem = p => ({ kind: 'place', label: p.name, hint: [p.type || p.kind, p.detail].filter(Boolean).join(' · '), run: () => flyToPlace(p) });
  function flyToPlace(p) {
    if (!globe || !globe.flyToPlace) return;
    globe.flyToPlace(p);
    toast(`已飞到 ${p.name}，点地图工具栏的「街」可以看这里的 360° 街景`);
  }
  function geoSearch(q) {
    const tok = ++geoToken;
    palItems = [{ kind: 'geo', label: `正在搜索「${q}」…`, hint: '', keep: true, run: () => {} }]; palIdx = 0; renderPal();
    fetch('/api/geocode?q=' + encodeURIComponent(q)).then(r => r.json()).then(d => {
      if (tok !== geoToken || $('pal').hidden) return;
      if (d.offline) palItems = [{ kind: 'geo', label: '设置里关闭了地图联网，只能搜本地地名', hint: '', keep: true, run: () => {} }];
      else if (d.error) palItems = [{ kind: 'geo', label: d.error, hint: '', keep: true, run: () => {} }];
      else if (!d.results.length) palItems = [{ kind: 'geo', label: `没找到「${q}」，换个说法试试（加上城市名，或用当地的写法）`, hint: '', keep: true, run: () => {} }];
      else palItems = d.results.map(placeItem);
      palIdx = 0; renderPal();
    }).catch(() => {
      if (tok !== geoToken) return;
      palItems = [{ kind: 'geo', label: '地点搜索失败：后台服务没有响应', hint: '', keep: true, run: () => {} }]; palIdx = 0; renderPal();
    });
  }
  // 360° 街景：在浏览器里打开谷歌地图，定位到地图画面中心（附近没有街景时谷歌会显示地图）
  function openStreetView() {
    const c = globe && globe.viewCenter && globe.viewCenter();
    if (!c) { toast('先把地图对准一个地方，再看街景', true); return; }
    if (c.height > 2e5) { toast('先放大到具体的城市或街道，再看街景', true); return; }
    const u = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${c.lat.toFixed(6)},${c.lon.toFixed(6)}&heading=${Math.round(c.heading) % 360}`;
    window.open(u, '_blank', 'noopener');
    toast('已在浏览器里打开这里的谷歌街景');
  }
  function openPalette() { $('pal').hidden = false; $('palIn').value = ''; filterPal(); $('palIn').focus(); }
  function closePalette() { $('pal').hidden = true; if (S.active) S.active.term.focus(); }
  function filterPal() {
    geoToken++;
    const raw = $('palIn').value.trim(), q = raw.toLowerCase();
    palItems = actions().filter(a => !q || `${a.label} ${a.hint} ${a.kind === 'conn' ? '连接 ssh' : '操作'}`.toLowerCase().includes(q));
    if (raw) {
      palItems.push({ kind: 'geo', label: `在线搜索地点：${raw}`, hint: '车站、地址、景点', keep: true, run: () => geoSearch(raw) });
      if (globe && globe.searchLocal) palItems.push(...globe.searchLocal(raw, 5).map(placeItem));
    }
    palIdx = 0; renderPal();
  }
  function renderPal() {
    const KL = { conn: '连接', place: '地点', geo: '搜索' };
    $('palList').innerHTML = palItems.map((a, i) => `<div class="po${i === palIdx ? ' on' : ''}" data-i="${i}"><span class="k ${a.kind || ''}">${KL[a.kind] || '操作'}</span><span class="l">${esc(a.label)}</span><small>${esc(a.hint)}</small></div>`).join('') || '<div class="po empty">没有匹配项</div>';
    const on = $('palList').querySelector('.po.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  $('palIn').addEventListener('input', filterPal);
  $('palIn').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); palIdx = Math.min(palItems.length - 1, palIdx + 1); renderPal(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palIdx = Math.max(0, palIdx - 1); renderPal(); }
    else if (e.key === 'Enter') { const a = palItems[palIdx]; if (a && a.keep) { a.run(); return; } closePalette(); if (a) a.run(); }
    else if (e.key === 'Escape') closePalette();
  });
  $('palList').addEventListener('click', e => { const el = e.target.closest('.po[data-i]'); if (!el) return; const a = palItems[+el.dataset.i]; if (a.keep) { a.run(); $('palIn').focus(); return; } closePalette(); a.run(); });
  for (const id of ['pal', 'form', 'settings']) $(id).addEventListener('mousedown', e => { if (e.target === $(id)) { if (id === 'pal') closePalette(); else $(id).hidden = true; } });
  $('openPal').onclick = openPalette;
  document.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if (e.ctrlKey && e.shiftKey && k === 'k') { e.preventDefault(); if ($('pal').hidden) openPalette(); else closePalette(); }
    else if (e.ctrlKey && !e.shiftKey && k === 'k' && !e.target.closest('.pane') && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) { e.preventDefault(); openPalette(); }
    else if (e.key === 'Escape') { if (!$('pal').hidden) closePalette(); else if (!$('form').hidden) $('form').hidden = true; else if (!$('settings').hidden) $('settings').hidden = true; }
  });

  /* ================= 剪贴板 / 提示 ================= */
  let toastT = null;
  function toast(msg, bad) {
    const t = $('toast'); t.textContent = msg; t.hidden = false; t.classList.toggle('bad', !!bad);
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600);
  }
  function copyText(text, okMsg) {
    const fallback = () => {
      const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch { /* */ }
      ta.remove();
      toast(ok ? okMsg : '复制失败，请手动选择复制', !ok);
    };
    try { navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); } catch { fallback(); }
  }

  /* ================= 禁用浏览器默认行为（拖选、全选、长按、右键菜单、拖拽） ================= */
  const asEl = n => (n && n.nodeType === 1 ? n : n && n.parentElement);
  const editable = n => { const el = asEl(n); return !!(el && el.closest('input,textarea,select,[contenteditable="true"]')); };
  // 终端（.xterm）不在这里：它自己处理文字选择，浏览器原生选择会和它叠在一起
  const selectableZone = n => { const el = asEl(n); return !!(el && el.closest('.selectable,.fp code,code,.target')); };
  document.addEventListener('contextmenu', e => {
    const el = asEl(e.target);
    if (el && el.closest('.pane')) return; // 终端自己处理：选中复制，没选中粘贴
    e.preventDefault();
    const inp = el && el.closest('input:not([type=checkbox]),textarea');
    if (!inp) return;
    // 输入框：选中了就复制（密码框除外），没选中就粘贴
    const sel = inp.value.slice(inp.selectionStart || 0, inp.selectionEnd || 0);
    if (sel && inp.type !== 'password') copyText(sel, '已复制');
    else if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then(txt => {
        if (!txt) return;
        inp.focus(); inp.setRangeText(txt, inp.selectionStart || 0, inp.selectionEnd || 0, 'end');
        inp.dispatchEvent(new Event('input', { bubbles: true }));
      }, () => toast('浏览器没有允许读取剪贴板，请用 Ctrl+V', true));
    }
  });
  // 触摸板双指捏合 = Ctrl+滚轮：地图里交给地球缩放；终端里调字号；其他地方不让浏览器缩放整个网页
  let pinchAcc = 0;
  document.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    const el = asEl(e.target);
    if (el && el.closest('#globe')) return; // 地球自己处理
    e.preventDefault();
    if (el && el.closest('.pane')) {
      e.stopPropagation(); // 不让终端把它当成滚动
      pinchAcc += e.deltaY * (e.deltaMode === 1 ? 40 : 1);
      if (Math.abs(pinchAcc) >= 50) { setFont(S.font + (pinchAcc < 0 ? 1 : -1)); toast(`终端字号 ${S.font}`); pinchAcc = 0; }
    }
  }, { passive: false, capture: true });
  document.addEventListener('selectstart', e => { if (!editable(e.target) && !selectableZone(e.target)) e.preventDefault(); });
  document.addEventListener('dragstart', e => { if (!editable(e.target)) e.preventDefault(); });
  document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !editable(e.target) && !selectableZone(e.target)) e.preventDefault(); });

  window.addEventListener('beforeunload', e => {
    if (S.sessions.some(s => s.state === 'connected')) { e.preventDefault(); e.returnValue = ''; }
  });

  function renderAll() { renderHosts(); renderIntel(); renderTabs(); updateKpis(); updateGlobe(); }
  renderTabs();
  connectWs();

  // 宣传视频演示（npm run promo 打开的 ?promo=1 页面）：把演示脚本需要用到的函数交给 promo.js
  if (/[?&]promo=1(&|$)/.test(location.search)) {
    window.GLP = { S, $, openSession, closeTab, input, activate, setBroadcast, openPalette, select, toggleMax, toggleMapMax, openForm, openSettings, toast, globe: () => globe, fx, astroSay, openUpload, upJob: () => UP.job };
    const sc = document.createElement('script'); sc.src = 'promo.js'; document.body.appendChild(sc);
  }
})();
