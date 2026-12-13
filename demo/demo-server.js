'use strict';
// 本机演示 SSH 服务器：只监听 127.0.0.1，账号 demo / 密码 demo。
// 用来体验 GRIDLINK 和跑自动测试，不会碰任何真实服务器。
//   npm run demo-server        （默认端口 2222，可用 DEMO_PORT 修改）
// 支持：交互式终端（一个简单的假 shell）、实时指标（假的 /proc 数据）、跳板转发（direct-tcpip 到本机）。
const fs = require('fs');
const net = require('net');
const path = require('path');
const { Server, utils } = require('ssh2');

const PORT = parseInt(process.env.DEMO_PORT, 10) || 2222;
const KEY_FILE = path.join(__dirname, 'demo-hostkey');
if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, utils.generateKeyPairSync('ed25519').private);

const C = { g: s => `\x1b[1;32m${s}\x1b[0m`, c: s => `\x1b[36m${s}\x1b[0m`, y: s => `\x1b[33m${s}\x1b[0m`, r: s => `\x1b[31m${s}\x1b[0m`, m: s => `\x1b[90m${s}\x1b[0m`, b: s => `\x1b[1;34m${s}\x1b[0m` };
const startedAt = Date.now();

// 假 /proc：计数器持续增长，界面能算出变化的 CPU 和网速
const proc = { user: 100000, sys: 30000, idle: 900000, rx: 5e9, tx: 2e9, rd: 4e7, wr: 9e7 };
function fakeProc() {
  const busy = 20 + Math.random() * 45;
  proc.user += busy * 3; proc.sys += busy; proc.idle += (100 - busy) * 4;
  proc.rx += 2e6 + Math.random() * 6e6; proc.tx += 1e6 + Math.random() * 3e6;
  proc.rd += Math.random() * 8000; proc.wr += 2000 + Math.random() * 12000; // 磁盘读写扇区数
  const up = (Date.now() - startedAt) / 1000 + 3600 * 24 * 12;
  return [
    `${(busy / 40).toFixed(2)} 0.71 0.66 2/311 4123`, '---',
    `cpu  ${Math.round(proc.user)} 0 ${Math.round(proc.sys)} ${Math.round(proc.idle)} 1200 0 300 0 0 0`, '---',
    'MemTotal:       16318412 kB', `MemAvailable:    ${Math.round(6e6 + Math.random() * 1e6)} kB`, '---',
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
    '    lo: 1000 10 0 0 0 0 0 0 1000 10 0 0 0 0 0 0',
    `  eth0: ${Math.round(proc.rx)} 900 0 0 0 0 0 0 ${Math.round(proc.tx)} 700 0 0 0 0 0 0`, '---',
    '8', '---',
    `${up.toFixed(2)} ${(up * 6).toFixed(2)}`, '---',
    `   8       0 sda 9000 10 ${Math.round(proc.rd)} 500 7000 20 ${Math.round(proc.wr)} 900 0 800 1400`, '---',
    'Filesystem     1024-blocks     Used Available Capacity Mounted on',
    '/dev/sda2        102626232 63912240  33454872      66% /',
    'tmpfs              1631840     2104   1629736       1% /run',
    '/dev/sda1           523248     6220    517028       2% /boot/efi',
    '/dev/sdb1        515927296 474653112  15039668      97% /data', '---',
    'model name\t: Intel(R) Xeon(R) Platinum 8259CL CPU @ 2.50GHz',
  ].join('\n') + '\n';
}

function fakeShell(stream, user) {
  const host = 'demo-node';
  const prompt = () => stream.write(`${C.g(`${user}@${host}`)}:${C.b('~')}$ `);
  stream.write(`Welcome to GRIDLINK demo server (Ubuntu 24.04 LTS 模拟)\r\n${C.m('这是本机的演示服务器，输入 help 查看可用命令。')}\r\n\r\n`);
  prompt();
  let line = '', flooding = false;
  const out = s => stream.write(s.replace(/\n/g, '\r\n'));
  // flood：不停地输出，直到 Ctrl+C（测试流量控制：写不进去就等着，和 cat 大文件、yes 这类真程序一样）
  const flood = () => {
    let n = 0;
    flooding = true;
    stream.once('close', () => { flooding = false; });
    const pump = () => { while (flooding) { if (!stream.write(`${String(++n).padStart(9)}  GRIDLINK flood test ${'.'.repeat(60)}\r\n`)) { stream.once('drain', pump); return; } } };
    pump();
  };
  const run = cmd => {
    const [c] = cmd.trim().split(/\s+/);
    switch (c) {
      case '': break;
      case 'help': out(`可用命令：${C.c('ls  whoami  hostname  uptime  date  uname -a  top  colors  echo  clear  flood  exit')}\n`); break;
      case 'ls': out(`${C.b('deploy')}  ${C.b('logs')}  ${C.g('healthcheck.sh')}  notes.md  README.md\n`); break;
      case 'whoami': out(user + '\n'); break;
      case 'hostname': out(host + '\n'); break;
      case 'date': out(new Date().toString() + '\n'); break;
      case 'uname': out(`Linux ${host} 6.8.0-49-generic #49-Ubuntu SMP x86_64 GNU/Linux\n`); break;
      case 'uptime': out(` ${new Date().toTimeString().slice(0, 8)} up 12 days,  2 users,  load average: 0.52, 0.71, 0.66\n`); break;
      case 'echo': out(cmd.trim().slice(5) + '\n'); break;
      case 'clear': stream.write('\x1b[2J\x1b[H'); break;
      case 'colors': out([31, 32, 33, 34, 35, 36, 37, 91, 92, 93, 94, 95, 96].map(n => `\x1b[${n}m■ ${n}\x1b[0m`).join(' ') + '\n'); break;
      case 'top': out(`top - ${new Date().toTimeString().slice(0, 8)} up 12 days, load average: 0.52, 0.71, 0.66\n${C.m('    PID USER      %CPU  %MEM COMMAND')}\n   1123 www       23.1   4.2 nginx\n   2231 app       18.7  12.9 node\n   3318 postgres   9.4  21.0 postgres\n    811 root       0.3   0.1 sshd\n`); break;
      case 'flood': flood(); return 'busy';
      case 'exit': case 'logout': out('logout\n'); stream.exit(0); stream.end(); return false;
      default: out(`${c}: command not found\n`);
    }
    return true;
  };
  stream.on('data', data => {
    const s = data.toString('utf8');
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '\x1b') { while (i < s.length && !/[A-Za-z~]/.test(s[i + 1] || 'A')) i++; i++; continue; } // 忽略方向键等
      if (flooding) { if (ch === '\x03') { flooding = false; stream.write('^C\r\n'); prompt(); } continue; } // 输出期间只认 Ctrl+C
      if (ch === '\r') { stream.write('\r\n'); const cont = run(line); line = ''; if (cont === true) prompt(); else if (!cont) return; }
      else if (ch === '\x7f' || ch === '\b') { if (line) { line = line.slice(0, -1); stream.write('\b \b'); } }
      else if (ch === '\x03') { line = ''; stream.write('^C\r\n'); prompt(); }
      else if (ch === '\x04') { if (!line) { stream.exit(0); stream.end(); return; } }
      else if (ch >= ' ') { line += ch; stream.write(ch); }
    }
  });
}

const srv = new Server({ hostKeys: [fs.readFileSync(KEY_FILE)] }, client => {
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
      session.on('pty', a => a && a());
      session.on('window-change', a => a && a());
      session.on('env', a => a && a());
      session.on('sftp', a => require('./fake-sftp').attach(a())); // 上传文件：只写在本机沙盒 demo/sftp-root
      session.on('shell', a => fakeShell(a(), user));
      session.on('exec', (a, r, info) => {
        const stream = a();
        if (info.command.includes('/proc/loadavg')) stream.write(fakeProc());
        else stream.stderr.write('demo server: exec 只支持指标脚本\n');
        stream.exit(0); stream.end();
      });
    });
    // 跳板转发：只允许转发到本机（演示多级跳板）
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
srv.listen(PORT, '127.0.0.1', () => {
  console.log(`演示 SSH 服务器已启动：127.0.0.1:${PORT}  账号 demo  密码 demo`);
});
