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
    ok('瓦片参数越界被拒绝', (await get('/tiles/sat/3/99/0.jpg')).status === 404 && (await get('/tiles/xyz/0/0/0.jpg')).status !== 200);
    ok('地球引擎和国界数据', (await get('/vendor/cesium/Cesium.js')).status === 200 && (await get('/earth/borders.json')).status === 200 && (await get('/earth/labels.json')).body.includes('中国'));
    ok('地名数据（城市 / 省州 / 山峰 / 海域）', await (async () => { const r = await get('/earth/places.json'); if (r.status !== 200) return false; const p = JSON.parse(r.body); return p.c.length > 5000 && p.a.length > 3000 && p.p.some(x => x[0] === '珠穆朗玛峰') && p.c.some(x => x[0] === '东京'); })());
    ok('3D 小 G（three.js + astro.js）', (await get('/vendor/three/three.min.js')).status === 200 && (await get('/astro.js')).body.includes('window.Astro'));
    ok('宣传演示脚本（promo.js 可访问，app.js 只在 ?promo=1 时加载）', (await get('/promo.js')).body.includes('window.GLP') && (await get('/app.js')).body.includes('promo=1'));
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
    const tr = await waitFor(m => m.t === 'traffic', 3000, 'traffic');
    ok('流量统计', tr.list.some(x => x.sid === 'a'));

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
