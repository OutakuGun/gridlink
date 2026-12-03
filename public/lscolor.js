// 终端输出着色：认出 `ls -l` / `ll` 这种目录列表的行，给每一列换上不同的颜色（只改显示，不改服务器、不改复制出来的文字）
//   权限位  r 琥珀 / w 珊瑚 / x 薄荷 / - 暗灰，类型 d 蓝 / l 青
//   归属者  自己（登录用户）薄荷绿 · root 珊瑚红 · 其他人琥珀；组 浅蓝
//   大小    按量级由冷到暖：字节 → K → M → G
//   文件名  ls 已经上了色的（目录、链接、可执行）保持不变；没上色的按类型：压缩包、图片、代码、配置、脚本、文档、隐藏文件
// 浏览器里是 window.LsColor；Node 里 require 进来做测试。
(function (root) {
  'use strict';
  const fg = (rgb, bold) => `\x1b[${bold ? '1;' : ''}38;2;${rgb}m`;
  const R = '\x1b[22;39m'; // 只恢复粗细和前景色，不动背景
  const COL = {
    dir: '74;168;255', link: '92;242;255', dim: '70;88;110', faint: '107;127;150',
    r: '255;210;122', w: '255;122;143', x: '46;230;182', s: '205;182;255', none: '58;74;94',
    me: '125;255;208', root: '255;122;143', other: '255;210;122', group: '156;196;255',
    b: '143;160;184', k: '92;242;255', m: '255;210;122', g: '255;122;143',
    date: '127;150;176', text: '214;228;242',
    archive: '255;138;158', media: '205;182;255', code: '156;196;255', conf: '255;210;122', script: '46;230;182', doc: '230;240;250', log: '143;160;184',
  };
  const EXT = {};
  const addExt = (kind, list) => list.split(' ').forEach(e => { EXT[e] = kind; });
  addExt('archive', 'tar gz tgz zip xz bz2 7z rar zst deb rpm apk jar war iso dmg whl');
  addExt('media', 'png jpg jpeg gif svg webp ico bmp tiff mp4 mov mkv avi webm mp3 wav flac ogg m4a');
  addExt('code', 'js mjs cjs ts tsx jsx py go rs java kt swift c h cc cpp hpp cs rb php dart lua vue svelte css scss html htm sql');
  addExt('conf', 'json yaml yml toml ini conf cfg env xml lock properties plist service');
  addExt('script', 'sh bash zsh fish ps1 bat cmd');
  addExt('doc', 'md markdown txt rst pdf doc docx xls xlsx ppt pptx csv');
  addExt('log', 'log out pid sock tmp bak swp');

  const ESC = /\x1b\[[0-9;?]*[A-Za-z]/;
  // 权限 10 位（可带 SELinux 的 . / ACL 的 + / macOS 的 @），链接数，属主，属组，大小（或设备号），日期（三段或 ISO），文件名
  const LINE = /^((?:\x1b\[[0-9;]*m)*)([-dlcbpsD])([rwxsStT-]{9})([.+@]?)( +)(\d+)( +)(\S+)( +)(\S+)( +)(\d+, *\d+|[\d.,]+[KMGTPE]?i?B?)( +)(\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d(?:\.\d+)?)?(?: [+-]\d{4})?|\S+ +\S+ +\S+)( )(.+)$/;
  const TOTAL = /^((?:\x1b\[[0-9;]*m)*)(total|合计|合計|總計|insgesamt|totale|итого)( +\S+)$/;
  // 一行还没收完时，看起来像目录列表的开头就先等一下（几十毫秒），收完整再上色
  const LOOKS = /^(?:\x1b\[[0-9;]*m)*(?:[-dlcbps][rwxsStT-]{1,9}(?:[.+@]? .*)?|total(?: .*)?)$/;

  const perm = p => p.split('').map(ch => fg(ch === 'r' ? COL.r : ch === 'w' ? COL.w : ch === 'x' ? COL.x : ch === '-' ? COL.none : COL.s) + ch).join('') + R;
  function size(tok) {
    if (/,/.test(tok) && /^\d+, *\d+$/.test(tok)) return fg(COL.faint) + tok + R; // 设备号
    let n;
    const m = /^([\d.,]+)([KMGTPE]?)/.exec(tok);
    if (!m) return tok;
    n = parseFloat(m[1].replace(',', '.'));
    const unit = m[2];
    const lvl = unit ? 'BKMGTPE'.indexOf(unit) : n < 1024 ? 0 : n < 1048576 ? 1 : n < 1073741824 ? 2 : 3;
    return fg(lvl <= 0 ? COL.b : lvl === 1 ? COL.k : lvl === 2 ? COL.m : COL.g, lvl >= 2) + tok + R;
  }
  function name(type, p, rest) {
    if (ESC.test(rest)) return rest; // ls 自己已经上色（目录、链接、可执行等），保持原样
    let target = '';
    const arrow = rest.indexOf(' -> ');
    if (type === 'l' && arrow > 0) { target = rest.slice(arrow); rest = rest.slice(0, arrow); }
    let c, bold = false;
    if (type === 'd') { c = COL.dir; bold = true; }
    else if (type === 'l') c = COL.link;
    else if (type !== '-') c = COL.r;
    else {
      const base = rest.replace(/[*/=@|]$/, '');
      const dot = base.lastIndexOf('.');
      const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
      const kind = EXT[ext];
      if (kind) c = COL[kind];
      else if (/x/.test(p)) { c = COL.x; bold = true; }
      else if (base.startsWith('.')) c = COL.faint;
      else c = COL.text;
      if (base.startsWith('.') && kind !== 'script') c = kind === 'conf' ? COL.conf : COL.faint;
    }
    return fg(c, bold) + rest + R + (target ? fg(COL.faint) + target + R : '');
  }

  // 给一整行上色；不是目录列表的行原样返回
  function colorLine(line, user) {
    if (!line || line.length > 2000 || line.includes('\r')) return line;
    const c0 = line.charCodeAt(0);
    if (c0 !== 27 && '-dlcbpsDt合總iи'.indexOf(line[0]) < 0) return line; // 快速排除
    let m = LINE.exec(line);
    if (m) {
      const [, pre, type, p, extra, s1, links, s2, owner, s3, group, s4, sz, s5, date, s6, rest] = m;
      const tcol = type === 'd' ? fg(COL.dir, true) : type === 'l' ? fg(COL.link, true) : type === '-' ? fg(COL.dim) : fg(COL.s, true);
      const ocol = owner === user ? fg(COL.me, true) : owner === 'root' ? fg(COL.root, true) : fg(COL.other);
      const gcol = group === 'root' ? fg(COL.root) : fg(COL.group);
      return pre + tcol + type + R + perm(p) + (extra ? fg(COL.faint) + extra + R : '') + s1 + fg(COL.dim) + links + R + s2 +
        ocol + owner + R + s3 + gcol + group + R + s4 + size(sz) + s5 + fg(COL.date) + date + R + s6 + name(type, p, rest);
    }
    m = TOTAL.exec(line);
    if (m) return m[1] + fg(COL.faint) + m[2] + m[3] + R;
    return line;
  }

  // 流式处理：服务器的输出可能把一行切成两半送来。完整的行马上上色写出；
  // 最后半行如果像目录列表的开头，先留在 st.pend 里，等下一段数据（或 flush）再处理
  function feed(st, data, user) {
    const s = (st.pend || '') + data;
    st.pend = '';
    let out = '', i = 0;
    for (;;) {
      const j = s.indexOf('\n', i);
      if (j < 0) break;
      let line = s.slice(i, j), cr = '';
      if (line.endsWith('\r')) { cr = '\r'; line = line.slice(0, -1); }
      out += colorLine(line, user) + cr + '\n';
      i = j + 1;
    }
    const tail = s.slice(i);
    if (tail && tail.length < 400 && LOOKS.test(tail)) st.pend = tail; else out += tail;
    return out;
  }
  function flush(st, user) { const t = st.pend || ''; st.pend = ''; return colorLine(t, user); }

  const api = { colorLine, feed, flush };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LsColor = api;
})(typeof window !== 'undefined' ? window : globalThis);
