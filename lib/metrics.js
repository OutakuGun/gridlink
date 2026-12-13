'use strict';
// 实时指标：在已连接的 SSH 连接上开一个 exec 通道读取 /proc（只读，不装任何东西）。
// 只支持 Linux；读不到就停止采集，界面显示“该主机不支持”。
const SCRIPT = [
  'cat /proc/loadavg', 'echo ---',
  'head -1 /proc/stat', 'echo ---',
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo", 'echo ---',
  'cat /proc/net/dev', 'echo ---',
  'nproc 2>/dev/null || echo 0', 'echo ---',
  'cat /proc/uptime', 'echo ---',
  // 只取整块盘那几行，机器上 loop 设备再多也不会把输出撑大
  "grep -E ' ([shv]d[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+|mmcblk[0-9]+) ' /proc/diskstats 2>/dev/null", 'echo ---',
  // 只看本机磁盘（-l 不碰网络盘，防止 NFS 卡住）；有 timeout 命令就限 3 秒
  '{ timeout 3 df -Pkl || df -Pk; } 2>/dev/null', 'echo ---',
  // CPU 型号：x86 在 cpuinfo 里有 model name；ARM（比如 AWS Graviton）没有，用 lscpu 的 Model name
  "grep -m1 -E '^(model name|Hardware|cpu model)' /proc/cpuinfo 2>/dev/null || lscpu 2>/dev/null | grep -m1 '^Model name'",
].join('; ');

// “Intel(R) Xeon(R) CPU E5-2686 v4 @ 2.30GHz” → “Intel Xeon E5-2686 v4 @ 2.30GHz”
function cpuModel(text) {
  const line = String(text || '').split('\n').find(l => l.includes(':'));
  if (!line) return null;
  const m = line.slice(line.indexOf(':') + 1).replace(/\((R|TM|tm|r)\)/g, '').replace(/\bCPU\b|\bProcessor\b/g, '').replace(/\s+/g, ' ').trim();
  return m ? m.slice(0, 80) : null;
}

// 不算“磁盘”的：内存盘、容器层、snap 镜像、系统虚拟目录
const SKIP_FS = /^(tmpfs|devtmpfs|udev|overlay|shm|none|efivarfs|squashfs|cgroup2?|proc|sysfs)$|^\/dev\/loop/;
const SKIP_MNT = /^\/(dev|run|sys|proc|snap|boot\/efi)(\/|$)|^\/var\/lib\/(docker|kubelet|containers)\//;
// 整块盘（不含分区）：sda、vdb、xvda、nvme0n1、mmcblk0、hda
const WHOLE_DISK = /^(?:[shv]d[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

// df -Pk 输出 → [{mount, fs, sizeGiB, usedGiB, pct}]，根目录在前，其余按占用从高到低，最多 4 个
function parseDf(text) {
  const byDev = new Map();
  for (const line of String(text || '').split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6) continue;
    const [fs, total, used, avail] = f, mount = f.slice(5).join(' ');
    const T = +total, U = +used, A = +avail;
    if (!(T > 0) || Number.isNaN(U) || Number.isNaN(A) || SKIP_FS.test(fs) || SKIP_MNT.test(mount)) continue;
    const d = { mount, fs, sizeGiB: T / 1048576, usedGiB: U / 1048576, pct: U + A > 0 ? U / (U + A) * 100 : 0 };
    const old = byDev.get(fs); // 同一块盘挂了好几处（bind mount）只留路径最短的
    if (!old || mount.length < old.mount.length) byDev.set(fs, d);
  }
  const list = [...byDev.values()].sort((a, b) => (b.mount === '/') - (a.mount === '/') || b.pct - a.pct);
  return list.slice(0, 4);
}
// /proc/diskstats → 整块盘累计读写的扇区数（每扇区 512 字节）
function parseDiskstats(text) {
  let rd = 0, wr = 0, n = 0;
  for (const line of String(text || '').split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 10 || !WHOLE_DISK.test(f[2])) continue;
    rd += +f[5] || 0; wr += +f[9] || 0; n++;
  }
  return n ? { rd, wr } : null;
}

// text：脚本输出；prev：上一次的原始计数（算 CPU 和网速需要差值）
// → { out: {load, cores, cpuModel, uptime, mem, memTotalGiB, memUsedGiB, disks?, disk?, cpu?, rx?, tx?, dr?, dw?}, cur }，解析失败返回 null
function parse(text, prev) {
  const parts = String(text).split(/^---$/m).map(s => s.trim());
  if (parts.length < 6) return null;
  const [loadS, statS, memS, netS, nprocS, upS, dsS, dfS, cpuS] = parts;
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
  const io = parseDiskstats(dsS);
  const cur = { idle, total, rxB, txB, io, t: Date.now() };
  const out = {
    load,
    cores: parseInt(nprocS, 10) || null,
    uptime: parseFloat(upS) || null,
    mem: mt ? (1 - ma / mt) * 100 : null,
    memTotalGiB: mt ? mt / 1048576 : null,
    memUsedGiB: mt ? (mt - ma) / 1048576 : null,
    cpuModel: cpuModel(cpuS),
  };
  const disks = parseDf(dfS);
  if (disks.length) { out.disks = disks; out.disk = disks[0].pct; }
  if (prev) {
    const dT = total - prev.total, dI = idle - prev.idle;
    const s = Math.max(0.2, (cur.t - prev.t) / 1000);
    out.cpu = dT > 0 ? Math.max(0, Math.min(100, (1 - dI / dT) * 100)) : 0;
    out.rx = Math.max(0, (rxB - prev.rxB) * 8 / 1e6 / s); // Mb/s
    out.tx = Math.max(0, (txB - prev.txB) * 8 / 1e6 / s);
    if (io && prev.io) { // 磁盘读写速度 MB/s
      out.dr = Math.max(0, (io.rd - prev.io.rd) * 512 / 1e6 / s);
      out.dw = Math.max(0, (io.wr - prev.io.wr) * 512 / 1e6 / s);
    }
  }
  return { out, cur };
}

module.exports = { SCRIPT, parse, parseDf, parseDiskstats, cpuModel };
