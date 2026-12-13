'use strict';
// 端到端测试：只连本机演示 SSH 服务器，用临时数据目录，不碰真实服务器、不改项目里的 config.json。
//   npm test
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3299, DEMO_PORT = 2298, DEMO_PORT2 = 2297;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gridlink-test-'));
const sftpRoot = path.join(tmp, 'sftp-root'); // 演示服务器收文件的沙盒（/home/demo → sftp-root/home/demo）
fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({
  me: { name: 'test', city: '东京' },
  probe: { onStart: true, intervalSec: 0 },
  metrics: { enabled: true, intervalSec: 2 },
  importSshConfig: false,
  hosts: [
    { name: 'demo', host: '127.0.0.1', port: DEMO_PORT, user: 'demo', city: '东京' },
    { name: 'inner', host: '127.0.0.1', port: DEMO_PORT, user: 'demo', jump: 'demo', city: '新加坡' },
    { name: 'dead', host: '127.0.0.1', port: 1, user: 'demo' },
    { name: 'saved-pw', host: '127.0.0.1', port: DEMO_PORT, user: 'demo', password: 'demo' },
  ],
}));

const procs = [];
const results = [];
const ok = (name, cond, extra) => { results.push([name, !!cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function start(file, env) {
  const p = spawn(process.execPath, [file], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', d => process.env.VERBOSE && process.stdout.write('[' + path.basename(file) + '] ' + d));
  p.stderr.on('data', d => process.stderr.write('[' + path.basename(file) + ' ERR] ' + d));
  procs.push(p);
  return p;
}
function get(p, headers = {}) {
  return new Promise(resolve => {
    http.get({ host: '127.0.0.1', port: PORT, path: p, headers }, res => { let b = ''; res.on('data', d => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); }).on('error', e => resolve({ status: 0, body: e.message }));
  });
}

(async () => {
  try {
    start('demo/demo-server.js', { DEMO_PORT: String(DEMO_PORT), DEMO_SFTP_ROOT: sftpRoot });
    start('demo/demo-server.js', { DEMO_PORT: String(DEMO_PORT2), DEMO_SFTP_ROOT: sftpRoot });
    start('server.js', { PORT: String(PORT), GRIDLINK_HOME: tmp, GRIDLINK_OFFLINE: '1' }); // 测试不发任何外部请求
    for (let i = 0; i < 50; i++) { const r = await get('/healthz'); if (r.status === 200) break; await sleep(100); }

    // ---- HTTP ----
    ok('healthz', (await get('/healthz')).body.startsWith('GridLink'));
    ok('首页', (await get('/')).body.includes('GRIDLINK'));
    ok('xterm 本地提供', (await get('/vendor/xterm.js')).status === 200);
    ok('拒绝路径穿越', [403, 404].includes((await get('/..%2fconfig.json')).status));
    ok('拒绝非本机 Host', (await get('/', { Host: 'evil.example:3299' })).status === 403);
    // ---- 地图 ----
    ok('离线底图瓦片', (await get('/tiles/sat/0/0/0.jpg')).status === 200 && (await get('/tiles/sat/5/27/12.jpg')).status === 200);
    ok('离线夜景瓦片（城市灯光）', (await get('/tiles/night/0/0/0.png')).status === 200 && (await get('/tiles/night/3/6/2.png')).status === 200 && (await get('/tiles/night/9/1/1.png')).status === 404);
    ok('离线时没缓存的高清瓦片返回 404', (await get('/tiles/sat/9/400/200.jpg')).status === 404 && (await get('/tiles/dem/8/100/100.png')).status === 404);
    ok('高清航拍占位图识别（普通图片不误判）', (() => { const T = require(path.join(ROOT, 'lib', 'tiles.js')); return !T.isPlaceholder('hi', Buffer.from('not a placeholder')) && !T.isPlaceholder('sat', Buffer.alloc(100)); })());
    // ---- 拉近后的详细地名 ----
    ok('详细地名：解码矢量瓦片并筛选（中文名优先、车站补“站”字、去掉匝道和诊所、同名路只留一条、丢掉瓦片外的）', (() => {
      const L = require(path.join(ROOT, 'lib', 'labels.js'));
      // 最小的矢量瓦片编码器：[图层名, [[属性, 点的数组], …]]
      const vi = n => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } o.push(n); return o; };
      const f = (id, b) => [...vi(id * 8 + 2), ...vi(b.length), ...b], str = t => [...Buffer.from(t)], zz = n => (n < 0 ? -n * 2 - 1 : n * 2);
      const layer = ([name, feats]) => {
        const keys = [], vals = [], body = [...f(1, str(name))];
        for (const [props, pts] of feats) {
          const tags = []; for (const k in props) { if (!keys.includes(k)) keys.push(k); vals.push(props[k]); tags.push(...vi(keys.indexOf(k)), ...vi(vals.length - 1)); }
          const g = []; let x = 0, y = 0; pts.forEach(([a, b], i) => { if (i === 0) g.push(...vi(9)); else if (i === 1) g.push(...vi((pts.length - 1) * 8 + 2)); g.push(...vi(zz(a - x)), ...vi(zz(b - y))); x = a; y = b; });
          body.push(...f(2, [...f(2, tags), ...f(4, g)]));
        }
        keys.forEach(k => body.push(...f(3, str(k))));
        vals.forEach(v => body.push(...f(4, typeof v === 'number' ? [32, ...vi(v)] : f(1, str(v)))));
        return f(3, [...body, ...vi(40), ...vi(4096)]);
      };
      const buf = Buffer.from([
        ['building', [[{ name: '房子' }, [[1, 1]]]]],
        ['place', [[{ class: 'suburb', name: 'Shibuya', 'name:zh': '涩谷区', rank: 3 }, [[2048, 2048]]], [{ class: 'town', name: '隔壁镇' }, [[-50, 100]]], [{ class: 'country', name: '日本' }, [[9, 9]]]]],
        ['poi', [[{ class: 'railway', subclass: 'station', name: '大手町' }, [[100, 100]]], [{ class: 'hospital', subclass: 'clinic', name: '小诊所' }, [[200, 100]]]]],
        ['transportation_name', [[{ class: 'primary', name: '中央通' }, [[0, 500], [400, 500]]], [{ class: 'primary', name: '中央通' }, [[0, 900], [2000, 900]]], [{ class: 'motorway', name: '神田橋出口' }, [[0, 0], [3000, 0]]]]],
      ].flatMap(layer));
      const r = L.extract(buf, 14, 14552, 6451), got = r.map(x => x[1] + x[0]).sort().join(',');
      const road = r.find(x => x[1] === 'R'), mid = (14552 + 1000 / 4096) / 2 ** 14 * 360 - 180;
      return got === ['R中央通', 'S大手町站', 's涩谷区'].sort().join(',') && Math.abs(road[2] - mid) < 1e-4 && L.extract(Buffer.alloc(0), 14, 0, 0).length === 0;
    })());
    ok('详细地名：重要的先放、重叠的让位、同一条路不重复、越近用越细的数据', (() => {
      const N = require(path.join(ROOT, 'public', 'placenames.js'));
      const c = (text, kind, x, y, o = {}) => ({ text, kind, rank: 1, x, y, ...o });
      const got = N.layout([c('小路', 'd', 402, 300), c('川崎市', 'c', 400, 300), c('国道1号', 'R', 100, 100), c('国道1号', 'R', 250, 100), c('国道1号', 'R', 700, 500), c('屏幕外', 'c', 5000, 10)], 1000, 600).map(x => x.text).sort().join(',');
      const keep = N.layout([c('甲村', 'v', 300, 300), c('乙村', 'v', 305, 300, { on: true })], 1000, 600)[0].text; // 正显示着的优先，不来回换
      return got === ['国道1号', '国道1号', '川崎市'].sort().join(',') && keep === '乙村' && N.zoomFor(1500, 35) === 14 && N.zoomFor(1.5e5, 35) === 9 && N.tilesAround(179.99, 0, 10).every(t => t.x >= 0 && t.x < 1024) && N.layout([c('被挡住', 'c', 900, 300)], 1000, 600, [{ l: 800, t: 0, r: 1000, b: 600 }]).length === 0 && N.layout(Array.from({ length: 500 }, (_, i) => c('村' + i, 'v', (i % 25) * 120, Math.floor(i / 25) * 60)), 4000, 2000).length === 90;
    })());
    fs.mkdirSync(path.join(tmp, 'tile-cache', 'labels-1', '14', '100'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tile-cache', 'labels-1', '14', '100', '200.json'), '[["测试镇","t",1,2,3]]');
    ok('详细地名接口：看过的离线也有，没缓存的 404，参数越界拒绝', (await get('/tiles/labels/14/100/200.json')).body.includes('测试镇') && (await get('/tiles/labels/14/100/201.json')).status === 404 && (await get('/tiles/labels/15/1/1.json')).status === 404 && (await get('/tiles/labels/8/256/1.json')).status === 404);
    ok('详细地名页面脚本', (await get('/placenames.js')).body.includes('PlaceNames') && (await get('/')).body.includes('placenames.js'));
    ok('瓦片参数越界被拒绝', (await get('/tiles/sat/3/99/0.jpg')).status === 404 && (await get('/tiles/xyz/0/0/0.jpg')).status !== 200);
    ok('地球引擎和国界数据', (await get('/vendor/cesium/Cesium.js')).status === 200 && (await get('/earth/borders.json')).status === 200 && (await get('/earth/labels.json')).body.includes('中国'));
    ok('地名数据（城市 / 省州 / 山峰 / 海域）', await (async () => { const r = await get('/earth/places.json'); if (r.status !== 200) return false; const p = JSON.parse(r.body); return p.c.length > 5000 && p.a.length > 3000 && p.p.some(x => x[0] === '珠穆朗玛峰') && p.c.some(x => x[0] === '东京'); })());
    ok('3D 小 G（three.js + astro.js）', (await get('/vendor/three/three.min.js')).status === 200 && (await get('/astro.js')).body.includes('window.Astro'));
    ok('宣传演示脚本（promo.js 可访问，app.js 只在 ?promo=1 时加载）', (await get('/promo.js')).body.includes('window.GLP') && (await get('/app.js')).body.includes('promo=1'));
    ok('目录列表着色（ls -l：列上色、文字不变、分段拼接、非列表行不动）', (() => {
      const L = require(path.join(ROOT, 'public', 'lscolor.js'));
      const strip = s => s.replace(/\x1b\[[0-9;]*m/g, '');
      const lines = ['total 48', '-rw-rw-r-- 1 bruce bruce 9186 Dec  3 08:43 README.md', 'drwxr-xr-x 2 root root 4096 12月  3 08:43 \x1b[01;34mlib\x1b[0m', '-rwxr-xr-x. 1 www adm 15K 2024-12-03 08:43 deploy'];
      const allColored = lines.every(l => { const c = L.colorLine(l, 'bruce'); return c !== l && strip(c) === strip(l); });
      const untouched = ['bruce@h:~$ ll', 'hello -rw', ''].every(l => L.colorLine(l, 'bruce') === l);
      const st = { pend: '' };
      const out = L.feed(st, '-rw-r--r-- 1 bruce br', 'bruce') + L.feed(st, 'uce 450 Dec  1 20:30 a.yaml\r\n$ ', 'bruce');
      return allColored && untouched && strip(out) === '-rw-r--r-- 1 bruce bruce 450 Dec  1 20:30 a.yaml\r\n$ ' && out.includes('38;2;125;255;208') && !st.pend;
    })() && (await get('/lscolor.js')).status === 200);
    ok('three 目录不能穿越', [403, 404].includes((await get('/vendor/three/..%2f..%2fconfig.json')).status));
    ok('地球引擎目录不能穿越', [403, 404].includes((await get('/vendor/cesium/..%2f..%2fconfig.json')).status));
    const geoMod = require(path.join(ROOT, 'lib', 'geo.js'));
    ok('内网 IP 识别', ['10.1.2.3', '192.168.1.5', '172.20.0.1', '127.0.0.1', '100.64.1.1', 'fd00::1'].every(geoMod.isPrivate) && !['8.8.8.8', '16.176.231.248', '2001:4860::8888'].some(geoMod.isPrivate));
    ok('拒绝无口令关闭', await new Promise(r => { const q = http.request({ host: '127.0.0.1', port: PORT, path: '/internal/shutdown', method: 'POST', agent: false }, res => { res.resume(); r(res.statusCode === 403); }); q.on('error', () => r(false)); q.end(); }));

    // ---- WebSocket：错误来源被拒 ----
    const bad = await new Promise(r => { const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: 'http://evil.example' } }); w.on('open', () => { w.close(); r(false); }); w.on('error', () => r(true)); });
    ok('拒绝外部网页的 WebSocket', bad);

    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
    const msgs = [];
    const waiters = [];
    ws.on('message', raw => { const m = JSON.parse(raw); msgs.push(m); for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); } });
    const waitFor = (pred, ms = 8000, label = '') => {
      const hit = msgs.find(pred); if (hit) { msgs.splice(msgs.indexOf(hit), 1); return Promise.resolve(hit); }
      return new Promise((resolve, reject) => { const w = { pred, resolve: m => { msgs.splice(msgs.indexOf(m), 1); clearTimeout(t); resolve(m); } }; const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error('超时：' + label)); }, ms); waiters.push(w); });
    };
    const sendj = m => ws.send(JSON.stringify(m));
    await new Promise(r => ws.on('open', r));
    const hosts = await waitFor(m => m.t === 'hosts', 3000, 'hosts');
    ok('收到服务器清单', hosts.hosts.length === 4);
    // 定位可能在连上之前就完成了（结果已经在第一份清单里），否则等后续的清单
    const isDone = m => m.hosts.find(h => h.name === 'dead').geo.src === 'private';
    const geoHosts = isDone(hosts) ? hosts : await waitFor(m => m.t === 'hosts' && isDone(m), 6000, 'geo private').catch(() => null);
    ok('位置：手动城市优先，内网 IP 不查询', geoHosts && geoHosts.hosts.find(h => h.name === 'demo').geo.src === 'manual' && geoHosts.hosts.find(h => h.name === 'inner').geo.src === 'manual');
    ok('密码不会发给浏览器',!JSON.stringify(hosts).includes('"password"') && hosts.hosts.find(h => h.name === 'saved-pw').hasPassword === true);

    // 启动时的检测可能在连上之前就做完了：结果会出现在服务器清单的 status 里，否则等 status 消息
    const statusOf = async name => (hosts.status && hosts.status[name]) || (await waitFor(m => m.t === 'status' && m.name === name, 6000, 'probe ' + name)).s;
    ok('检测：不通的端口', (await statusOf('dead')).st === 'down');
    const st2 = await statusOf('demo');
    ok('检测：可达', st2.st === 'ok' && st2.rtt >= 1);

    // ---- 首次连接：确认指纹 + 输入密码 ----
    sendj({ t: 'open', sid: 'a', name: 'demo', cols: 100, rows: 30 });
    const hk = await waitFor(m => m.t === 'ask' && m.sid === 'a', 8000, 'hostkey ask');
    ok('首次连接询问指纹', hk.kind === 'hostkey-new' && /^SHA256:/.test(hk.fp));
    sendj({ t: 'answer', qid: hk.qid, value: true });
    const pw = await waitFor(m => m.t === 'ask' && m.sid === 'a', 8000, 'password ask');
    ok('询问密码（可保存）', pw.kind === 'password' && pw.canSave === true);
    sendj({ t: 'answer', qid: pw.qid, value: { value: 'wrong', remember: false } });
    const pw2 = await waitFor(m => m.t === 'ask' && m.sid === 'a', 8000, 'password retry');
    ok('密码错误后重新询问', pw2.kind === 'password' && pw2.retry === true);
    sendj({ t: 'answer', qid: pw2.qid, value: { value: 'demo', save: true } });
    const con = await waitFor(m => m.t === 'state' && m.sid === 'a' && m.state !== 'connecting', 8000, 'connected');
    ok('连接成功', con.state === 'connected', con.msg || '');
    ok('连接信息含加密算法', con.infos && con.infos[0].cipher && con.infos[0].auth === '密码');
    const cfgPath = path.join(tmp, 'config.json');
    const savedHosts = await waitFor(m => m.t === 'hosts' && m.hosts.find(h => h.name === 'demo').hasPassword, 10000, 'password saved');
    const cfg1 = fs.readFileSync(cfgPath, 'utf8');
    const demoCfg = JSON.parse(cfg1).hosts.find(h => h.name === 'demo');
    ok('勾选“保存密码”后加密保存', savedHosts && /^(dpapi|aes):/.test(demoCfg.passwordEnc || '') && !('password' in demoCfg), JSON.stringify({ ...demoCfg, passwordEnc: (demoCfg.passwordEnc || '').slice(0, 12) + '…' }));
    sendj({ t: 'open', sid: 'a2', name: 'demo', cols: 80, rows: 24 });
    const conA2 = await waitFor(m => (m.t === 'state' && m.sid === 'a2' && m.state !== 'connecting') || (m.t === 'ask' && m.sid === 'a2'), 10000, 'auto login');
    ok('下次连接自动登录（不再询问）', conA2.t === 'state' && conA2.state === 'connected' && conA2.infos[0].auth === '已保存的密码', conA2.kind || '');
    sendj({ t: 'close', sid: 'a2' });
    sendj({ t: 'in', sid: 'a', d: 'whoami\r' });
    let outText = '';
    await waitFor(m => { if (m.t === 'out' && m.sid === 'a') outText += m.d; return /whoami\r?\n?\r?\n?demo/.test(outText.replace(/\x1b\[[0-9;]*m/g, '')); }, 5000, 'whoami output').catch(() => {});
    ok('终端交互（whoami）', /demo/.test(outText.replace(/\x1b\[[0-9;]*m/g, '').split('whoami').pop() || ''));
    const met = await waitFor(m => m.t === 'metrics' && m.name === 'demo' && m.m && m.m.cpu != null, 9000, 'metrics');
    ok('实时指标', met.m.cpu >= 0 && met.m.mem > 0 && met.m.rx >= 0);
    ok('实时指标含核数、CPU 型号、内存已用 / 总量', met.m.cores === 8 && met.m.cpuModel === 'Intel Xeon Platinum 8259CL @ 2.50GHz' && Math.abs(met.m.memTotalGiB - 15.56) < 0.01 && met.m.memUsedGiB > 0 && met.m.memUsedGiB < met.m.memTotalGiB, JSON.stringify({ c: met.m.cores, m: met.m.cpuModel, t: met.m.memTotalGiB, u: met.m.memUsedGiB }));
    ok('CPU 型号整理（ARM 用 lscpu、读不到为空）', (() => { const M = require(path.join(ROOT, 'lib', 'metrics.js')); return M.cpuModel('Model name:          Neoverse-N1') === 'Neoverse-N1' && M.cpuModel('') === null && M.cpuModel('model name : AMD EPYC 7R13 Processor') === 'AMD EPYC 7R13'; })());
    ok('实时指标含磁盘（占用 + 读写速度，过滤 tmpfs / EFI，根目录在前）', Array.isArray(met.m.disks) && met.m.disks.map(x => x.mount).join(',') === '/,/data' && Math.round(met.m.disks[1].pct) === 97 && met.m.dr >= 0 && met.m.dw > 0, JSON.stringify(met.m.disks));
    ok('磁盘解析（bind mount 去重、loop / snap / docker 排除、只算整块盘的读写）', (() => {
      const M = require(path.join(ROOT, 'lib', 'metrics.js'));
      const df = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 1000 600 400 60% /\n/dev/sdb1 1000 950 50 95% /data\n/dev/sdb1 1000 950 50 95% /srv/data\n/dev/loop3 50 50 0 100% /snap/core/1\noverlay 1000 10 990 1% /var/lib/docker/overlay2/x/merged\nrpool/home 2000 1000 1000 50% /home\n';
      const d = M.parseDf(df).map(x => x.mount + ':' + Math.round(x.pct)).join(',');
      const io = M.parseDiskstats('8 0 sda 1 0 100 0 1 0 300 0 0 0 0\n8 1 sda1 1 0 100 0 1 0 300 0 0 0 0\n7 0 loop0 1 0 9 0 1 0 9 0 0 0 0\n259 0 nvme0n1 1 0 10 0 1 0 30 0 0 0 0');
      return d === '/:60,/data:95,/home:50' && io.rd === 110 && io.wr === 330 && M.parseDf('').length === 0 && M.parseDiskstats('') === null;
    })());
    const tr = await waitFor(m => m.t === 'traffic', 3000, 'traffic');
    ok('流量统计', tr.list.some(x => x.sid === 'a'));

    // ---- 流量控制：页面说“停”就不再收到输出，说“继续”接着来；Ctrl+C 能停下大量输出 ----
    let floodBytes = 0;
    const floodCount = raw => { const m = JSON.parse(raw); if (m.t === 'out' && m.sid === 'a') floodBytes += m.d.length; };
    ws.on('message', floodCount);
    sendj({ t: 'in', sid: 'a', d: 'flood\r' });
    for (let i = 0; i < 80 && floodBytes < 300000; i++) await sleep(50);
    ok('大量输出能收到', floodBytes >= 300000, floodBytes + ' 字');
    sendj({ t: 'flow', sid: 'a', on: false });
    await sleep(400); // 已经在路上的消息
    const p0 = floodBytes; await sleep(800);
    ok('页面说停：不再收到输出', floodBytes - p0 < 70000, (floodBytes - p0) + ' 字');
    sendj({ t: 'flow', sid: 'a', on: true });
    const r0 = floodBytes; await sleep(600);
    ok('页面说继续：输出恢复', floodBytes - r0 > 100000, (floodBytes - r0) + ' 字');
    // Ctrl+C：已经在路上的积压送完后就安静了（测试客户端自己不做流量控制，积压比真实页面多，所以给几秒）
    sendj({ t: 'in', sid: 'a', d: '\x03' });
    let quiet = false;
    for (let i = 0; i < 20 && !quiet; i++) { const c0 = floodBytes; await sleep(400); quiet = floodBytes - c0 < 2000; }
    ok('Ctrl+C 停下大量输出', quiet);
    ws.off('message', floodCount);
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].t === 'out' && msgs[i].sid === 'a') msgs.splice(i, 1); // 清掉攒下的输出消息
    const big = 'x'.repeat(100000); // 粘贴大段文字：页面按 32K 一段发，后台逐段写进终端
    for (let i = 0; i < big.length; i += 32768) sendj({ t: 'in', sid: 'a', d: big.slice(i, i + 32768) });
    sendj({ t: 'in', sid: 'a', d: '\x03' });
    let echo = '';
    await waitFor(m => { if (m.t === 'out' && m.sid === 'a') echo += m.d; return echo.includes('^C'); }, 8000, 'paste echo').catch(() => {});
    ok('分段粘贴 100K 字全部送到', (echo.match(/x/g) || []).length === 100000, (echo.match(/x/g) || []).length + ' 字');

    // ---- 记住的密码 + 跳板 ----
    sendj({ t: 'open', sid: 'b', name: 'inner', cols: 80, rows: 24 });
    const con2 = await waitFor(m => (m.t === 'state' && m.sid === 'b' && m.state !== 'connecting') || (m.t === 'ask' && m.sid === 'b'), 10000, 'jump');
    ok('经跳板连接（使用本次记住的密码，无需再问）', con2.t === 'state' && con2.state === 'connected' && con2.chain.join('>') === 'demo>inner', con2.kind || con2.msg || '');

    // ---- 配置里保存的密码 ----
    sendj({ t: 'open', sid: 'c', name: 'saved-pw', cols: 80, rows: 24 });
    const con3 = await waitFor(m => (m.t === 'state' && m.sid === 'c' && m.state !== 'connecting') || (m.t === 'ask' && m.sid === 'c'), 10000, 'saved pw');
    ok('使用配置里保存的密码', con3.t === 'state' && con3.state === 'connected');

    // ---- 上传文件到服务器（SFTP，写进演示服务器的沙盒目录） ----
    const hello = await waitFor(m => m.t === 'hello', 3000, 'hello');
    const token = hello.upToken;
    const post = (p, body, headers = {}) => new Promise(resolve => {
      const q = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'POST', agent: false, headers: { 'Content-Length': body.length, Origin: `http://127.0.0.1:${PORT}`, 'X-GridLink-Token': token, ...headers } }, res => {
        let b = ''; res.on('data', d => { b += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch { /* */ } resolve({ status: res.statusCode, json: j }); });
      });
      q.on('error', () => resolve({ status: 0, json: null }));
      q.end(body);
    });
    const upUrl = (sid, dir, rel, extra = '') => `/upload?sid=${sid}&dir=${encodeURIComponent(dir)}&rel=${encodeURIComponent(rel)}&batch=t1${extra}`;
    const home = path.join(sftpRoot, 'home', 'demo');
    ok('上传：页面拿到一次性令牌', /^[0-9a-f]{48}$/.test(token || ''));
    sendj({ t: 'upCheck', rid: 1, sid: 'a', dir: '~/up-test', files: ['a.txt'] });
    const chk = await waitFor(m => m.t === 'upCheck' && m.rid === 1, 8000, 'upCheck');
    ok('上传前检查：解析 ~ 目录、目录不存在、没有同名文件', chk.ok && chk.dir === '/home/demo/up-test' && chk.dirExists === false && chk.exists.length === 0, JSON.stringify(chk));
    const u1 = await post(upUrl('a', '~/up-test', 'a.txt'), Buffer.from('hello gridlink 你好'));
    ok('上传文件（自动建目录）', u1.status === 200 && u1.json.ok && u1.json.path === '/home/demo/up-test/a.txt' && fs.readFileSync(path.join(home, 'up-test', 'a.txt'), 'utf8') === 'hello gridlink 你好', JSON.stringify(u1.json));
    const u2 = await post(upUrl('a', '~/up-test', 'a.txt'), Buffer.from('second'));
    ok('同名文件默认不覆盖', u2.status === 409 && u2.json.exists === true && fs.readFileSync(path.join(home, 'up-test', 'a.txt'), 'utf8') === 'hello gridlink 你好');
    const u3 = await post(upUrl('a', '~/up-test', 'a.txt', '&overwrite=1'), Buffer.from('second'));
    ok('确认后覆盖', u3.status === 200 && u3.json.replaced === true && fs.readFileSync(path.join(home, 'up-test', 'a.txt'), 'utf8') === 'second');
    const bin = require('crypto').randomBytes(700 * 1024);
    const u4 = await post(upUrl('a', 'up-test', 'folder/sub/b.bin'), bin);
    ok('上传文件夹里的文件（相对路径、二进制 700KB 完整）', u4.status === 200 && fs.readFileSync(path.join(home, 'up-test', 'folder', 'sub', 'b.bin')).equals(bin), JSON.stringify(u4.json));
    const u5 = await post(upUrl('b', '/home/demo/up-test', 'via-jump.txt'), Buffer.from('jump'));
    ok('经跳板机的会话也能上传', u5.status === 200 && fs.readFileSync(path.join(home, 'up-test', 'via-jump.txt'), 'utf8') === 'jump', JSON.stringify(u5.json));
    ok('上传完不留临时文件', !fs.readdirSync(path.join(home, 'up-test')).some(n => n.endsWith('.part')));
    sendj({ t: 'upCheck', rid: 2, sid: 'a', dir: '~/up-test', files: ['a.txt', 'new.txt', 'folder/sub/b.bin'] });
    const chk2 = await waitFor(m => m.t === 'upCheck' && m.rid === 2, 8000, 'upCheck2');
    ok('上传前检查：找出已存在的文件', chk2.ok && chk2.dirExists && chk2.exists.join() === 'a.txt,folder/sub/b.bin', JSON.stringify(chk2.exists));
    ok('上传：没有令牌被拒绝', (await post(upUrl('a', '~', 'x.txt'), Buffer.from('x'), { 'X-GridLink-Token': 'bad' })).status === 403);
    ok('上传：外部网页来源被拒绝', (await post(upUrl('a', '~', 'x.txt'), Buffer.from('x'), { Origin: 'http://evil.example' })).status === 403);
    ok('上传：不存在的会话被拒绝', (await post(upUrl('zzz', '~', 'x.txt'), Buffer.from('x'))).status === 409);
    const trav = await post(upUrl('a', '~/up-test', '../../escape.txt'), Buffer.from('x'));
    ok('上传：文件名不能带 .. 跳出目录', trav.status === 500 && /不合法/.test(trav.json.msg) && !fs.existsSync(path.join(home, 'escape.txt')) && !fs.existsSync(path.join(sftpRoot, 'home', 'escape.txt')));
    // 中途取消：发一半就断开，服务器上不能留下半个文件或临时文件
    await new Promise(resolve => {
      const q = http.request({ host: '127.0.0.1', port: PORT, path: upUrl('a', '~/up-test', 'half.bin'), method: 'POST', agent: false, headers: { 'Content-Length': 2 * 1048576, 'X-GridLink-Token': token } });
      q.on('error', () => resolve());
      q.write(Buffer.alloc(256 * 1024, 1));
      setTimeout(() => { q.destroy(); resolve(); }, 400);
    });
    await sleep(1200);
    ok('上传中途取消：不留半个文件和临时文件', !fs.existsSync(path.join(home, 'up-test', 'half.bin')) && !fs.readdirSync(path.join(home, 'up-test')).some(n => n.endsWith('.part')));
    sendj({ t: 'upDone', sid: 'a', batch: 't1' });
    const upAud = await waitFor(m => m.t === 'audit' && m.ev.type === 'file', 5000, 'upload audit').catch(() => null);
    ok('上传写入审计日志（文件数、大小、目录）', upAud && /上传到 demo：4 个文件/.test(upAud.ev.msg) && /覆盖 1 个/.test(upAud.ev.msg), upAud && upAud.ev.msg);

    // ---- 连接失败的中文提示 ----
    sendj({ t: 'open', sid: 'd', name: 'dead', cols: 80, rows: 24 });
    const e1 = await waitFor(m => m.t === 'state' && m.sid === 'd' && m.state === 'error', 8000, 'dead error');
    ok('不通时给出中文原因', /连接被拒绝/.test(e1.msg), e1.msg);

    // ---- 指纹变化被拦截 ----
    const khFile = path.join(tmp, 'known_hosts.json');
    const kh = JSON.parse(fs.readFileSync(khFile, 'utf8'));
    kh[`127.0.0.1:${DEMO_PORT}`].fp = 'SHA256:fakefakefakefakefakefakefakefakefakefakefak';
    fs.writeFileSync(khFile, JSON.stringify(kh));
    sendj({ t: 'open', sid: 'e', name: 'demo', cols: 80, rows: 24 });
    const chg = await waitFor(m => m.t === 'ask' && m.sid === 'e', 8000, 'changed ask');
    ok('指纹变化时警告', chg.kind === 'hostkey-changed' && chg.old.startsWith('SHA256:fake'));
    sendj({ t: 'answer', qid: chg.qid, value: false });
    const e2 = await waitFor(m => m.t === 'state' && m.sid === 'e' && m.state === 'error', 8000, 'changed reject');
    ok('拒绝后不连接', /指纹/.test(e2.msg), e2.msg);

    // ---- 表单保存的密码加密；保存的密码失效时重新询问并覆盖 ----
    sendj({ t: 'saveHost', host: { name: 'pw-wrong', host: '127.0.0.1', port: DEMO_PORT2, user: 'demo', auth: 'auto', password: 'wrongpw' } });
    const svw = await waitFor(m => m.t === 'saved', 10000, 'save pw-wrong');
    const cfg2 = JSON.parse(fs.readFileSync(cfgPath, 'utf8')).hosts.find(h => h.name === 'pw-wrong');
    ok('表单里填的密码加密保存（无明文）', svw.ok && /^(dpapi|aes):/.test(cfg2.passwordEnc || '') && !('password' in cfg2) && !fs.readFileSync(cfgPath, 'utf8').includes('wrongpw'));
    sendj({ t: 'open', sid: 'w', name: 'pw-wrong', cols: 80, rows: 24 });
    const hkw = await waitFor(m => m.t === 'ask' && m.sid === 'w', 8000, 'hostkey w');
    sendj({ t: 'answer', qid: hkw.qid, value: true });
    const pww = await waitFor(m => m.t === 'ask' && m.sid === 'w', 12000, 'saved-wrong ask');
    ok('已保存的密码不对时重新询问并说明原因', pww.kind === 'password' && pww.reason === 'saved-wrong');
    sendj({ t: 'answer', qid: pww.qid, value: { value: 'demo', save: true } });
    const conw = await waitFor(m => m.t === 'state' && m.sid === 'w' && m.state !== 'connecting', 10000, 'w connected');
    let cfg3 = cfg2;
    for (let i = 0; i < 100 && cfg3.passwordEnc === cfg2.passwordEnc; i++) { await sleep(200); cfg3 = JSON.parse(fs.readFileSync(cfgPath, 'utf8')).hosts.find(h => h.name === 'pw-wrong'); }
    ok('用新密码覆盖保存', conw.state === 'connected' && cfg3.passwordEnc && cfg3.passwordEnc !== cfg2.passwordEnc, `state=${conw.state} ${conw.msg || ''} changed=${cfg3.passwordEnc !== cfg2.passwordEnc}`);
    sendj({ t: 'close', sid: 'w' });

    // ---- 服务器管理 ----
    sendj({ t: 'saveHost', host: { name: 'new-one', host: '127.0.0.1', port: DEMO_PORT, user: 'demo', auth: 'auto', city: '大阪' } });
    const sv = await waitFor(m => m.t === 'saved', 3000, 'save');
    const h2 = await waitFor(m => m.t === 'hosts' && m.hosts.some(h => h.name === 'new-one'), 3000, 'hosts after save');
    ok('添加服务器', sv.ok && h2.hosts.find(h => h.name === 'new-one').lat === 34.69);
    sendj({ t: 'saveHost', host: { name: 'bad name', host: 'x' } });
    const sv2 = await waitFor(m => m.t === 'saved', 3000, 'save bad');
    ok('非法名称被拒绝', !sv2.ok && /空格/.test(sv2.msg));
    sendj({ t: 'deleteHost', name: 'new-one' });
    const dl = await waitFor(m => m.t === 'saved', 3000, 'delete');
    ok('删除服务器', dl.ok && !JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8')).hosts.some(h => h.name === 'new-one'));

    // ---- 页面断开后会话在后台保留，重新连上后接回 ----
    const page = () => new Promise(resolve => {
      const w = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
      const box = [], ws_ = [];
      const recv = {}, text = {};
      w.on('message', raw => { const m = JSON.parse(raw); if (m.t === 'out') { recv[m.sid] = (recv[m.sid] || 0) + m.d.length; text[m.sid] = (text[m.sid] || '') + m.d; } box.push(m); for (const x of [...ws_]) if (x.pred(m)) { ws_.splice(ws_.indexOf(x), 1); x.resolve(m); } });
      const wait = (pred, ms = 8000, label = '') => {
        const hit = box.find(pred); if (hit) { box.splice(box.indexOf(hit), 1); return Promise.resolve(hit); }
        return new Promise((res, rej) => { const x = { pred, resolve: m => { box.splice(box.indexOf(m), 1); clearTimeout(t); res(m); } }; const t = setTimeout(() => { ws_.splice(ws_.indexOf(x), 1); rej(new Error('超时：' + label)); }, ms); ws_.push(x); });
      };
      const send = m => w.send(JSON.stringify(m));
      // 打开会话直到连上（前面的测试改过演示服务器的指纹，会问是否信任新指纹：回答信任）
      const connect = async (sid, name) => {
        send({ t: 'open', sid, name, cols: 80, rows: 24 });
        for (;;) {
          const m = await wait(x => (x.t === 'state' && x.sid === sid && x.state !== 'connecting') || (x.t === 'ask' && x.sid === sid), 10000, 'connect ' + sid);
          if (m.t === 'state') return m;
          send({ t: 'answer', qid: m.qid, value: m.kind === 'password' ? { value: 'demo' } : true });
        }
      };
      w.on('open', () => resolve({ w, wait, send, connect, recv, text }));
    });
    const p1 = await page();
    const kc = await p1.connect('k', 'saved-pw');
    ok('会话带钥匙（用于接回）', kc.state === 'connected' && /^[0-9a-f]{24}$/.test(kc.key || ''));
    p1.w.terminate(); // 模拟切换网页后浏览器冻结标签页，连接断开（欢迎信息和提示符多半在断开之后才到）
    await sleep(600);
    const p2 = await page();
    const det = await p2.wait(m => m.t === 'detached', 3000, 'detached list');
    ok('页面断开后会话在后台保留', det.list.some(d => d.key === kc.key && d.name === 'saved-pw'));
    p2.send({ t: 'attach', list: [{ key: kc.key, sid: 'k2', recv: p1.recv.k || 0, cols: 90, rows: 30 }, { key: 'nope', sid: 'k3' }] });
    const back = await p2.wait(m => m.t === 'state' && m.sid === 'k2', 3000, 'resume');
    ok('重新连上后接回原来的会话', back.state === 'connected' && back.resumed === true && back.key === kc.key && back.t0 === kc.t0);
    const missed = await p2.wait(m => m.t === 'out' && m.sid === 'k2', 1500, 'missed output').catch(() => ({ d: '' }));
    // 断开前收到的 + 接回时补的：欢迎信息正好一次、结尾是提示符（不缺也不重复，和断开的时机无关）
    const whole = ((p1.text.k || '') + missed.d).replace(/\x1b\[[0-9;]*m/g, '');
    ok('补上页面断开期间漏掉的输出（不缺不重）', whole.split('Welcome to GRIDLINK demo').length === 2 && /\$ $/.test(whole), `断开前收到 ${p1.recv.k || 0} 字，补了 ${missed.d.length} 字`);
    const gone = await p2.wait(m => m.t === 'state' && m.sid === 'k3', 3000, 'unknown key');
    ok('不存在的会话告知已结束', gone.state === 'closed' && !!gone.msg);
    p2.send({ t: 'in', sid: 'k2', d: 'whoami\r' });
    let kOut = '';
    await p2.wait(m => { if (m.t === 'out' && m.sid === 'k2') kOut += m.d; return /whoami[\s\S]*demo/.test(kOut.replace(/\x1b\[[0-9;]*m/g, '')); }, 5000, 'resumed io').catch(() => {});
    ok('接回后可以继续输入', /whoami[\s\S]*demo/.test(kOut.replace(/\x1b\[[0-9;]*m/g, '')));
    p2.send({ t: 'close', sid: 'k2' });
    await sleep(200);
    p2.w.close();
    // 设置成“立即断开”：页面一断开就关掉会话（和以前一样）
    const cfgK = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfgK, session: { keepMinutes: 0 } }));
    const p3 = await page();
    const zc = await p3.connect('z', 'saved-pw');
    p3.w.terminate();
    await sleep(600);
    const p4 = await page();
    const det0 = await p4.wait(m => m.t === 'detached', 3000, 'detached list 0');
    ok('保留时间设为 0 时页面断开立即关闭', zc.state === 'connected' && !det0.list.some(d => d.key === zc.key));
    p4.w.close();
    fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify({ ...cfgK }));

    // ---- 关闭会话 ----
    sendj({ t: 'close', sid: 'a' });
    await sleep(400);
    const audit = fs.readdirSync(path.join(tmp, 'logs')).filter(f => f.startsWith('audit-'));
    const auditText = audit.map(f => fs.readFileSync(path.join(tmp, 'logs', f), 'utf8')).join('');
    ok('审计日志已写入', /连接 demo/.test(auditText) && /指纹变了/.test(auditText));
    ok('审计日志不含密码和输入内容', !/"wrong"|wrongpw|whoami/.test(auditText) && !auditText.includes('dpapi:'));
    // saved-pw 是专门测试“旧版明文密码仍兼容”的，除它之外不应有明文
    ok('配置文件里没有明文密码', JSON.parse(fs.readFileSync(cfgPath, 'utf8')).hosts.filter(h => h.name !== 'saved-pw').every(h => !('password' in h)) && !fs.readFileSync(cfgPath, 'utf8').includes('wrongpw'));
    ws.close();
  } catch (e) {
    ok('测试运行', false, e.message);
  } finally {
    for (const p of procs) p.kill();
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* */ }
    const fail = results.filter(r => !r[1]).length;
    console.log(`\n${results.length - fail}/${results.length} 通过`);
    process.exit(fail ? 1 : 0);
  }
})();
