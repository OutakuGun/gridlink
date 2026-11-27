'use strict';
// 实时指标：在已连接的 SSH 连接上开一个 exec 通道读取 /proc（只读，不装任何东西）。
// 只支持 Linux；读不到就停止采集，界面显示“该主机不支持”。
const SCRIPT = [
  'cat /proc/loadavg', 'echo ---',
  'head -1 /proc/stat', 'echo ---',
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo", 'echo ---',
  'cat /proc/net/dev', 'echo ---',
  'nproc 2>/dev/null || echo 0', 'echo ---',
  'cat /proc/uptime',
].join('; ');

// text：脚本输出；prev：上一次的原始计数（算 CPU 和网速需要差值）
// → { out: {load, cores, uptime, mem, memTotalGiB, cpu?, rx?, tx?}, cur }，解析失败返回 null
function parse(text, prev) {
  const parts = String(text).split(/^---$/m).map(s => s.trim());
  if (parts.length < 6) return null;
  const [loadS, statS, memS, netS, nprocS, upS] = parts;
  const load = parseFloat(loadS);
  const f = statS.split(/\s+/).slice(1).map(Number).filter(n => !Number.isNaN(n));
  if (!statS.startsWith('cpu') || f.length < 4 || Number.isNaN(load)) return null;
  const idle = f[3] + (f[4] || 0);
  const total = f.reduce((a, b) => a + b, 0);
  const mt = +((/MemTotal:\s+(\d+)/.exec(memS) || [])[1] || 0);
  const ma = +((/MemAvailable:\s+(\d+)/.exec(memS) || [])[1] || 0);
  let rxB = 0, txB = 0;
  for (const line of netS.split('\n').slice(2)) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    const ifc = line.slice(0, i).trim();
    if (ifc === 'lo') continue;
    const v = line.slice(i + 1).trim().split(/\s+/).map(Number);
    rxB += v[0] || 0;
    txB += v[8] || 0;
  }
  const cur = { idle, total, rxB, txB, t: Date.now() };
  const out = {
    load,
    cores: parseInt(nprocS, 10) || null,
    uptime: parseFloat(upS) || null,
    mem: mt ? (1 - ma / mt) * 100 : null,
    memTotalGiB: mt ? mt / 1048576 : null,
  };
  if (prev) {
    const dT = total - prev.total, dI = idle - prev.idle;
    const s = Math.max(0.2, (cur.t - prev.t) / 1000);
    out.cpu = dT > 0 ? Math.max(0, Math.min(100, (1 - dI / dT) * 100)) : 0;
    out.rx = Math.max(0, (rxB - prev.rxB) * 8 / 1e6 / s); // Mb/s
    out.tx = Math.max(0, (txB - prev.txB) * 8 / 1e6 / s);
  }
  return { out, cur };
}

module.exports = { SCRIPT, parse };
