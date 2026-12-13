'use strict';
// 宣传视频演示：一条命令启动「一组假服务器 + 独立数据目录的 GRIDLINK」，打开浏览器自动播放演示。
//   npm run promo
// 全部是本机假数据：
//   · 11 台“全球服务器”其实都是本机 127.0.0.1 上的假 SSH 服务器（端口 2201~2210），账号 demo / demo
//   · 其中 legacy-ftp 指向一个没人监听的端口，用来演示“不通”
//   · sydney-backup 没有预先信任指纹（演示核对指纹），virginia-k8s 没存密码（演示输入并保存密码）
//   · 每次启动都会重新生成演示数据
//   · 数据放在 demo/promo-data（不会动你自己的 config.json / known_hosts.json）
//   · 地图瓦片缓存和正式程序共用 tile-cache/，录第二遍时地图加载更快
const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Server, utils } = require('ssh2');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(__dirname, 'promo-data');
const WEB_PORT = parseInt(process.env.PROMO_PORT, 10) || 3210;
const KEY_FILE = path.join(__dirname, 'demo-hostkey');
if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, utils.generateKeyPairSync('ed25519').private);
const HOSTKEY = fs.readFileSync(KEY_FILE);
const FP = 'SHA256:' + crypto.createHash('sha256').update(utils.parseKey(HOSTKEY).getPublicSSH()).digest('base64').replace(/=+$/, '');

/* ---------------- 假服务器清单 ---------------- */
const HOSTS = [
  { name: 'tokyo-web-01', group: '生产', city: '东京', port: 2201, os: 'Ubuntu 24.04 LTS', role: 'web', load: 38, note: '主站 Web 集群' },
  { name: 'shanghai-gw', group: '生产', city: '上海', port: 2202, os: 'Rocky Linux 9.4', role: 'gw', load: 52, note: '国内接入网关' },
  { name: 'singapore-api', group: '生产', city: '新加坡', port: 2203, os: 'Ubuntu 22.04 LTS', role: 'api', load: 61, note: '东南亚 API' },
  { name: 'mumbai-ml', group: '计算', city: '孟买', port: 2204, os: 'Ubuntu 22.04 LTS', role: 'ml', load: 83, note: 'GPU 训练节点' },
  { name: 'bastion-eu', group: '跳板', city: '伦敦', port: 2205, os: 'Debian 12', role: 'bastion', load: 9, note: '欧洲跳板机' },
  { name: 'frankfurt-db', group: '生产', city: '法兰克福', port: 2206, os: 'Debian 12', role: 'db', load: 44, jump: 'bastion-eu', note: '主数据库（经跳板）' },
  { name: 'virginia-k8s', group: '生产', city: '弗吉尼亚', port: 2207, os: 'Ubuntu 24.04 LTS', role: 'k8s', load: 57, nopw: true, note: 'Kubernetes 控制面' },
  { name: 'oregon-cdn', group: '边缘', city: '俄勒冈', port: 2208, os: 'Alpine 3.20', role: 'edge', load: 23, note: 'CDN 边缘' },
  { name: 'saopaulo-edge', group: '边缘', city: '圣保罗', port: 2209, os: 'Alpine 3.20', role: 'edge', load: 31, note: '南美边缘' },
  { name: 'sydney-backup', group: '备份', city: '悉尼', port: 2210, os: 'Ubuntu 22.04 LTS', role: 'backup', load: 14, trust: false, note: '异地备份' },
  { name: 'legacy-ftp', group: '待下线', city: '硅谷', port: 2299, os: '', role: 'down', load: 0, note: '旧 FTP（已停机）' },
];

/* ---------------- 数据目录：配置 + 已信任指纹 ---------------- */
async function prepareData() {
  fs.mkdirSync(DATA, { recursive: true });
  process.env.GRIDLINK_HOME = DATA; // 让 secrets 的非 Windows 备用密钥也写进演示目录
  let enc = '';
  try { enc = await require('../lib/secrets').protect('demo'); } catch { /* 加密失败就用明文（演示账号） */ }
  const cfg = {
    me: { name: '我的电脑', city: '东京', auto: false },
    probe: { onStart: true, intervalSec: 30 },
    metrics: { enabled: true, intervalSec: 2 },
    geo: { enabled: false },
    maps: { online: true },
    importSshConfig: false,
    defaults: { user: 'demo', port: 22 },
    hosts: HOSTS.map(h => ({
      name: h.name, group: h.group, host: '127.0.0.1', port: h.port, user: 'demo', city: h.city, note: h.note,
      ...(h.jump ? { jump: h.jump } : {}),
      ...(h.nopw ? {} : enc ? { passwordEnc: enc } : { password: 'demo' }), // virginia-k8s 不存密码：演示输入密码 + 勾选保存
    })),
  };
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(cfg, null, 2));
  const known = {};
  for (const h of HOSTS) if (h.role !== 'down' && h.trust !== false) known[`127.0.0.1:${h.port}`] = { fp: FP, name: h.name, added: new Date().toISOString() };
  fs.writeFileSync(path.join(DATA, 'known_hosts.json'), JSON.stringify(known, null, 2));
}

/* ---------------- 假 shell ---------------- */
const E = { g: s => `\x1b[1;32m${s}\x1b[0m`, c: s => `\x1b[36m${s}\x1b[0m`, y: s => `\x1b[33m${s}\x1b[0m`, r: s => `\x1b[31m${s}\x1b[0m`, m: s => `\x1b[90m${s}\x1b[0m`, b: s => `\x1b[1;34m${s}\x1b[0m`, w: s => `\x1b[1;97m${s}\x1b[0m`, p: s => `\x1b[35m${s}\x1b[0m` };
const pad = (s, n) => { s = String(s); return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length); };
const rnd = (a, b) => a + Math.random() * (b - a);
const ip = () => `${Math.floor(rnd(11, 223))}.${Math.floor(rnd(0, 255))}.${Math.floor(rnd(0, 255))}.${Math.floor(rnd(1, 254))}`;

const ART = [
  '      .-""""-.      ',
  '    .\'  .--.  \'.    ',
  '   /   / () \\   \\   ',
  '  |---|  ()  |---|  ',
  '   \\   \\ () /   /   ',
  '    \'.  \'--\'  .\'    ',
  '      \'-....-\'      ',
];

function fakeShell(stream, h, user, size) {
  const host = h.name;
  const say = s => stream.write(s.replace(/\n/g, '\r\n'));
  const prompt = () => stream.write(`${E.g(`${user}@${host}`)}:${E.b('~')}$ `);
  let line = '', job = null;
  const done = () => { job = null; prompt(); };
  // 一个可以被 Ctrl+C 打断的任务：steps 依次执行，每步 [延迟毫秒, 函数]
  const runJob = (steps, onStop) => {
    let i = 0, t = 0, stopped = false;
    const next = () => {
      if (stopped) return;
      if (i >= steps.length) { done(); return; }
      const [ms, fn] = steps[i++];
      t = setTimeout(() => { if (stopped) return; fn(); next(); }, ms);
    };
    job = { stop() { stopped = true; clearTimeout(t); if (onStop) onStop(); } };
    next();
  };
  const stream_ = (everyMin, everyMax, fn) => { // 一直输出直到 Ctrl+C（tail -f / ping）
    let t = 0, stopped = false;
    const tick = () => { if (stopped) return; fn(); t = setTimeout(tick, rnd(everyMin, everyMax)); };
    job = { stop() { stopped = true; clearTimeout(t); } };
    tick();
  };

  const C = {
    help: () => say(`可用命令：${E.c('neofetch  htop  docker ps  kubectl get pods  deploy  tail -f  systemctl  df -h  free -h  nvidia-smi  ping  uptime  ls  clear  exit')}\n`),
    neofetch: () => {
      const info = [
        `${E.w(`${user}@${host}`)}`, E.m('─'.repeat(user.length + host.length + 1)),
        `${E.c('OS')}       ${h.os} x86_64`, `${E.c('Kernel')}   6.8.0-49-generic`, `${E.c('Uptime')}   37 days, 4 hours`,
        `${E.c('Region')}   ${h.city} · ${h.note}`, `${E.c('CPU')}      AMD EPYC 9654 (16) @ 3.7GHz`,
        `${E.c('Memory')}   ${(h.load / 100 * 64).toFixed(1)} GiB / 64 GiB`,
        ['31', '32', '33', '34', '35', '36', '37'].map(n => `\x1b[${n}m███\x1b[0m`).join(''),
      ];
      const rows = Math.max(ART.length, info.length);
      let out = '';
      for (let i = 0; i < rows; i++) out += `\x1b[36m${ART[i] || ' '.repeat(ART[0].length)}\x1b[0m  ${info[i] || ''}\n`;
      say(out);
    },
    uptime: () => say(` ${new Date().toTimeString().slice(0, 8)} up 37 days,  4:12,  3 users,  load average: ${(h.load / 40).toFixed(2)}, ${(h.load / 45).toFixed(2)}, ${(h.load / 50).toFixed(2)}\n`),
    whoami: () => say(user + '\n'),
    hostname: () => say(host + '\n'),
    date: () => say(new Date().toString() + '\n'),
    uname: () => say(`Linux ${host} 6.8.0-49-generic #49-Ubuntu SMP x86_64 GNU/Linux\n`),
    ls: () => say(`${E.b('deploy')}  ${E.b('logs')}  ${E.b('releases')}  ${E.g('healthcheck.sh')}  docker-compose.yml  README.md\n`),
    clear: () => stream.write('\x1b[2J\x1b[H'),
    df: () => say(`${E.m('Filesystem      Size  Used Avail Use% Mounted on')}\n/dev/nvme0n1p1  1.8T  ${Math.round(h.load * 9)}G  ${1800 - Math.round(h.load * 9)}G  ${Math.round(h.load / 2)}% /\n/dev/nvme1n1    3.6T  1.1T  2.5T  31% /data\ntmpfs            32G  1.2M   32G   1% /run\n`),
    free: () => say(`${E.m('               total        used        free      shared  buff/cache   available')}\nMem:            64Gi       ${(h.load / 100 * 64).toFixed(0)}Gi       ${(64 - h.load / 100 * 64 - 6).toFixed(0)}Gi       1.0Gi       6.2Gi        ${(64 - h.load / 100 * 64).toFixed(0)}Gi\nSwap:          8.0Gi          0B       8.0Gi\n`),
    docker: () => {
      const imgs = [['nginx:1.27-alpine', 'web', '0.0.0.0:443->443/tcp'], ['gridapp/api:4.2.1', 'api', '0.0.0.0:8080->8080/tcp'], ['redis:7.4', 'cache', '6379/tcp'], ['postgres:16', 'db', '5432/tcp'], ['grafana/grafana:11.3', 'grafana', '0.0.0.0:3000->3000/tcp'], ['prom/prometheus:v3.0', 'prometheus', '9090/tcp']];
      let out = E.m(`${pad('CONTAINER ID', 14)}${pad('IMAGE', 24)}${pad('STATUS', 22)}${pad('PORTS', 26)}NAMES`) + '\n';
      for (const [img, n, p] of imgs) out += `${pad(crypto.randomBytes(6).toString('hex'), 14)}${E.c(pad(img, 24))}${E.g(pad(`Up ${Math.floor(rnd(2, 40))} days (healthy)`, 22))}${pad(p, 26)}${n}\n`;
      say(out);
    },
    kubectl: () => {
      const pods = ['api-gateway', 'auth-service', 'order-service', 'payment-worker', 'search-indexer', 'notification', 'web-frontend', 'ingress-nginx'];
      let out = E.m(`${pad('NAMESPACE', 13)}${pad('NAME', 36)}${pad('READY', 8)}${pad('STATUS', 10)}${pad('RESTARTS', 10)}AGE`) + '\n';
      pods.forEach((p, i) => { out += `${pad(i > 6 ? 'ingress' : 'prod', 13)}${pad(`${p}-${crypto.randomBytes(3).toString('hex')}-${crypto.randomBytes(2).toString('hex')}`, 36)}${pad(i % 3 ? '1/1' : '2/2', 8)}${E.g(pad('Running', 10))}${pad(String(i === 3 ? 1 : 0), 10)}${Math.floor(rnd(3, 30))}d\n`; });
      say(out);
    },
    systemctl: args => {
      const svc = (args[1] || 'api').replace(/\.service$/, '');
      if (args[0] === 'status') { say(`${E.g('●')} ${svc}.service - ${svc} daemon\n     Loaded: loaded (/etc/systemd/system/${svc}.service; enabled)\n     Active: ${E.g('active (running)')} since ${new Date().toUTCString()}\n   Main PID: ${Math.floor(rnd(1000, 9999))}\n`); return; }
      runJob([[300, () => say(`${E.m('→')} Stopping ${svc}.service…\n`)], [500, () => say(`${E.m('→')} Starting ${svc}.service…\n`)], [600, () => say(`${E.g('✔')} ${svc}.service ${E.g('active (running)')} · ${host}\n`)]]);
      return 'job';
    },
    deploy: args => {
      const ver = args[0] || 'v4.3.0';
      const bar = p => { const n = Math.round(p / 5); return `\x1b[36m${'█'.repeat(n)}\x1b[90m${'░'.repeat(20 - n)}\x1b[0m ${String(p).padStart(3)}%`; };
      const steps = [[200, () => say(`${E.c('◆')} 发布 ${E.w(ver)} → ${host}\n`)]];
      [['拉取镜像', 'gridapp/api:' + ver], ['数据库迁移', '3 个迁移'], ['滚动更新', '6 个实例']].forEach(([t, d]) => {
        steps.push([150, () => say(`  ${pad(t, 10)}`)]);
        for (let p = 10; p <= 100; p += 15) steps.push([110, () => stream.write(`\r  ${pad(t, 10)}${bar(Math.min(100, p))} `)]);
        steps.push([120, () => say(`\r  ${pad(t, 10)}${bar(100)} ${E.g('✔')} ${E.m(d)}\n`)]);
      });
      steps.push([250, () => say(`  健康检查  ${E.g('200 OK')} ${E.m('p99 41ms')}\n${E.g('✔ 发布完成')} ${E.m(`用时 ${rnd(8, 14).toFixed(1)}s`)}\n`)]);
      runJob(steps);
      return 'job';
    },
    tail: () => {
      const paths = ['/api/v2/orders', '/api/v2/login', '/static/app.js', '/healthz', '/api/v2/search?q=robot', '/ws', '/api/v2/cart'];
      const codes = [200, 200, 200, 200, 201, 304, 200, 404, 200, 502];
      stream_(90, 260, () => {
        const c = codes[Math.floor(Math.random() * codes.length)];
        const col = c >= 500 ? E.r : c >= 400 ? E.y : E.g;
        say(`${E.m(new Date().toISOString().slice(11, 23))} ${pad(ip(), 16)}${E.c(pad(Math.random() < .7 ? 'GET' : 'POST', 5))}${pad(paths[Math.floor(Math.random() * paths.length)], 26)}${col(c)} ${E.m(Math.round(rnd(3, 180)) + 'ms')}\n`);
      });
      return 'job';
    },
    ping: args => {
      const target = args[0] || 'gridlink.local';
      let seq = 1;
      say(`PING ${target} (10.0.${Math.floor(rnd(0, 9))}.${Math.floor(rnd(2, 250))}) 56(84) bytes of data.\n`);
      stream_(700, 900, () => say(`64 bytes from ${target}: icmp_seq=${seq++} ttl=57 time=${rnd(0.4, 2.2).toFixed(2)} ms\n`));
      return 'job';
    },
    'nvidia-smi': () => {
      if (h.role !== 'ml') { say('nvidia-smi: command not found\n'); return; }
      let out = `${E.m('+-----------------------------------------------------------------------------+')}\n| NVIDIA-SMI 560.35   Driver Version: 560.35   CUDA Version: 12.6             |\n${E.m('|  GPU  Name            Temp  Power        Memory-Usage          GPU-Util       |')}\n`;
      for (let g = 0; g < 4; g++) out += `|   ${g}  H100 80GB HBM3   ${Math.round(rnd(58, 71))}C   ${Math.round(rnd(540, 690))}W / 700W   ${Math.round(rnd(61, 78))}GiB / 80GiB    ${E.g(Math.round(rnd(88, 99)) + '%')}           |\n`;
      say(out + E.m('+-----------------------------------------------------------------------------+') + '\n');
    },
    htop: () => {
      // 全屏刷新几秒（和真的 htop 一样用备用屏幕），按 q 或 Ctrl+C 退出，5 秒后自动退出
      const cols = Math.max(60, Math.min(size.cols || 100, 140));
      const procs = ['node /srv/api/server.js', 'nginx: worker process', 'postgres: writer', 'redis-server *:6379', 'python train.py --epochs 90', 'prometheus --config.file', 'dockerd', 'sshd: demo@pts/0'];
      const frame = () => {
        const w = Math.max(20, Math.floor((cols - 16) / 2));
        let o = '\x1b[H\x1b[2J';
        for (let c = 0; c < 8; c++) {
          const v = Math.min(99, Math.max(2, h.load + rnd(-25, 25))), n = Math.round(v / 100 * w);
          o += `${(c % 2 ? '' : '')}${E.c(String(c).padStart(3))}[${'\x1b[32m' + '|'.repeat(Math.round(n * .6)) + '\x1b[31m' + '|'.repeat(n - Math.round(n * .6)) + '\x1b[0m'}${' '.repeat(w - n)}${v.toFixed(1).padStart(5)}%]` + (c % 2 ? '\r\n' : '  ');
        }
        const mem = Math.round(h.load / 100 * 30);
        o += `  ${E.c('Mem')}[\x1b[32m${'|'.repeat(mem)}\x1b[0m${' '.repeat(30 - mem)}${(h.load / 100 * 64).toFixed(1)}G/64G]   ${E.c('Tasks:')} 211, 9 running   ${E.c('Load:')} ${(h.load / 40).toFixed(2)}\r\n\r\n`;
        o += `\x1b[30;46m${pad('    PID USER       CPU%  MEM%   TIME+    Command', cols)}\x1b[0m\r\n`;
        procs.map(p => [p, rnd(0.2, h.load)]).sort((a, b) => b[1] - a[1]).forEach(([p, v], i) => {
          o += `${String(1000 + i * 137).padStart(7)} ${pad(i % 3 ? 'app' : 'root', 9)} ${v.toFixed(1).padStart(5)} ${rnd(0.3, 12).toFixed(1).padStart(5)}  ${Math.floor(rnd(1, 90))}:${String(Math.floor(rnd(0, 59))).padStart(2, '0')}.${Math.floor(rnd(10, 99))}  ${i === 0 ? E.w(p) : p}\r\n`;
        });
        o += `\r\n\x1b[30;46mF1\x1b[0mHelp  \x1b[30;46mF6\x1b[0mSortBy  \x1b[30;46mF9\x1b[0mKill  \x1b[30;46mq\x1b[0mQuit`;
        stream.write(o);
      };
      stream.write('\x1b[?1049h\x1b[?25l');
      const steps = []; for (let i = 0; i < 9; i++) steps.push([i ? 600 : 0, frame]);
      runJob(steps.concat([[300, () => stream.write('\x1b[?25h\x1b[?1049l')]]), () => stream.write('\x1b[?25h\x1b[?1049l'));
      job.htop = true;
      return 'job';
    },
    echo: (args, raw) => say(raw.replace(/^\s*echo\s?/, '') + '\n'),
    exit: () => { say('logout\n'); stream.exit(0); stream.end(); return 'exit'; },
  };
  C.top = C.htop; C.logout = C.exit; C.cat = () => say(`# ${host}\n${h.note} · 由 GRIDLINK 管理\n`);

  const run = raw => {
    let parts = raw.trim().split(/\s+/);
    if (parts[0] === 'sudo') parts = parts.slice(1);
    const [c, ...args] = parts;
    if (!c) return;
    const fn = C[c];
    if (!fn) { say(`${c}: command not found\n`); return; }
    return fn(c === 'docker' || c === 'kubectl' ? args.slice(1) : args, raw);
  };

  say(`${E.c('Welcome to')} ${E.w(h.os)} ${E.m(`· ${host} · ${h.city}`)}\n${E.m(` System load: ${(h.load / 40).toFixed(2)}   Memory: ${h.load}%   Users logged in: 3`)}\n${E.m(' 这是 GRIDLINK 宣传演示用的假服务器（本机），输入 help 查看命令。')}\n\n`);
  prompt();
  stream.on('data', data => {
    const s = data.toString('utf8');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (job) { // 任务运行中：只认 Ctrl+C（htop 里还认 q）
        if (ch === '\x03' || (job.htop && ch === 'q')) { job.stop(); job = null; if (ch === '\x03') stream.write('^C\r\n'); prompt(); }
        continue;
      }
      if (ch === '\x1b') { while (i < s.length && !/[A-Za-z~]/.test(s[i + 1] || 'A')) i++; i++; continue; }
      if (ch === '\r') { stream.write('\r\n'); const r = run(line); line = ''; if (r === 'exit') return; if (r !== 'job') prompt(); }
      else if (ch === '\x7f' || ch === '\b') { if (line) { line = line.slice(0, -1); stream.write('\b \b'); } }
      else if (ch === '\x03') { line = ''; stream.write('^C\r\n'); prompt(); }
      else if (ch >= ' ') { line += ch; stream.write(ch); }
    }
  });
  stream.on('close', () => { if (job) job.stop(); });
}

// 假 /proc：每台的负载不一样，界面上的 CPU / 内存 / 网速曲线各有起伏
function fakeProc(st, h) {
  const busy = Math.max(3, Math.min(97, h.load + rnd(-14, 14)));
  st.user += busy * 3; st.sys += busy; st.idle += (100 - busy) * 4;
  st.rx += (2e6 + Math.random() * 6e6) * (h.load / 40); st.tx += (1e6 + Math.random() * 3e6) * (h.load / 40);
  st.rd += Math.random() * 9000 * (h.load / 40); st.wr += (1500 + Math.random() * 14000) * (h.load / 40);
  const root = Math.min(96, 30 + h.load * 0.55), data = Math.min(97, 20 + h.load * 0.8), K = 1024 * 1024; // 磁盘占用跟着负载走；K：GiB → KiB
  const up = (Date.now() - st.t0) / 1000 + 3600 * 24 * 37;
  return [
    `${(busy / 40).toFixed(2)} 0.71 0.66 2/311 4123`, '---',
    `cpu  ${Math.round(st.user)} 0 ${Math.round(st.sys)} ${Math.round(st.idle)} 1200 0 300 0 0 0`, '---',
    'MemTotal:       67108864 kB', `MemAvailable:    ${Math.round(67108864 * (1 - h.load / 100) * rnd(0.95, 1.05))} kB`, '---',
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
    '    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
    `  eth0: ${Math.round(st.rx)} 900 0 0 0 0 0 0 ${Math.round(st.tx)} 700 0 0 0 0 0 0`, '---',
    '16', '---',
    `${up.toFixed(2)} ${(up * 6).toFixed(2)}`, '---',
    ` 259       0 nvme0n1 9000 10 ${Math.round(st.rd)} 500 7000 20 ${Math.round(st.wr)} 900 0 800 1400`, '---',
    'Filesystem     1024-blocks     Used Available Capacity Mounted on',
    `/dev/nvme0n1p2 ${200 * K} ${Math.round(200 * K * root / 100)} ${Math.round(200 * K * (1 - root / 100))} ${Math.round(root)}% /`,
    'tmpfs 8000000 2000 7998000 1% /run',
    `/dev/nvme1n1 ${2048 * K} ${Math.round(2048 * K * data / 100)} ${Math.round(2048 * K * (1 - data / 100))} ${Math.round(data)}% /data`, '---',
    h.role === 'ml' ? 'model name\t: AMD EPYC 7R13 Processor' : 'model name\t: Intel(R) Xeon(R) Platinum 8375C CPU @ 2.90GHz',
  ].join('\n') + '\n';
}

function startFake(h) {
  const st = { user: 100000, sys: 30000, idle: 900000, rx: 5e9, tx: 2e9, rd: 4e7, wr: 9e7, t0: Date.now() };
  const srv = new Server({ hostKeys: [HOSTKEY] }, client => {
    let user = 'demo';
    client.on('error', () => {});
    client.on('authentication', ctx => {
      user = ctx.username;
      if (ctx.method === 'password' && ctx.username === 'demo' && ctx.password === 'demo') return ctx.accept();
      ctx.reject(['password']);
    });
    client.on('ready', () => {
      client.on('session', accept => {
        const session = accept();
        const size = { cols: 100, rows: 30 };
        session.on('pty', (a, r, info) => { size.cols = info.cols; size.rows = info.rows; if (a) a(); });
        session.on('window-change', (a, r, info) => { size.cols = info.cols; size.rows = info.rows; if (a) a(); });
        session.on('env', a => a && a());
        session.on('sftp', a => require('./fake-sftp').attach(a())); // 上传文件：只写在本机沙盒 demo/sftp-root
        session.on('shell', a => fakeShell(a(), h, user, size));
        session.on('exec', (a, r, info) => {
          const stream = a();
          if (info.command.includes('/proc/loadavg')) stream.write(fakeProc(st, h));
          else stream.stderr.write('promo server: exec 只支持指标脚本\n');
          stream.exit(0); stream.end();
        });
      });
      // 跳板机：只允许转发到本机的其他假服务器
      client.on('tcpip', (a, r, info) => {
        if (!['127.0.0.1', 'localhost'].includes(info.destIP)) return r();
        const ch = a();
        const sock = net.connect(info.destPort, '127.0.0.1');
        ch.pipe(sock).pipe(ch);
        sock.on('error', () => { try { ch.close(); } catch { /* */ } });
        ch.on('error', () => sock.destroy());
        ch.on('close', () => sock.destroy());
      });
    });
  });
  return new Promise((res, rej) => { srv.once('error', rej); srv.listen(h.port, '127.0.0.1', () => res(srv)); });
}

/* ---------------- 启动 ---------------- */
(async () => {
  await prepareData();
  for (const h of HOSTS.filter(x => x.role !== 'down')) {
    try { await startFake(h); } catch (e) { console.error(`端口 ${h.port} 启动失败（${e.code || e.message}），先关掉占用它的程序或上一次的演示`); process.exit(1); }
  }
  console.log(`假服务器已启动：${HOSTS.filter(x => x.role !== 'down').length} 台（127.0.0.1:2201~2210，demo / demo）`);
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, GRIDLINK_HOME: DATA, PORT: String(WEB_PORT), GRIDLINK_TILE_CACHE: path.join(ROOT, 'tile-cache') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const url = `http://127.0.0.1:${WEB_PORT}/?promo=1`;
  let opened = false;
  child.stdout.on('data', d => {
    process.stdout.write(d);
    if (!opened && /已启动/.test(String(d))) {
      opened = true;
      console.log(`\n宣传演示页面：${url}\n  1. 浏览器按 F11 全屏\n  2. 打开录屏（Win+Alt+R 录当前窗口，或截图工具的“录制”）\n  3. 页面上按 空格 开始播放；Esc 随时停止；按 R 从头再来\n  结束演示：在这个窗口按 Ctrl+C\n`);
      if (process.platform === 'win32' && process.env.PROMO_NO_OPEN !== '1') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    }
  });
  child.on('exit', code => { console.log(`GRIDLINK 已退出（${code}）`); process.exit(code || 0); });
  const stop = () => { try { child.kill(); } catch { /* */ } process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
})();
