'use strict';
// 演示 / 测试用的 SFTP 服务端：只在一个本机沙盒目录里读写（默认 demo/sftp-root，已加入 .gitignore）。
// 服务器上的 /home/demo 对应沙盒里的 home/demo；任何路径都不能跳出沙盒。
const fs = require('fs');
const path = require('path');
const { utils: { sftp: { STATUS_CODE, OPEN_MODE } } } = require('ssh2');

const ROOT = path.resolve(process.env.DEMO_SFTP_ROOT || path.join(__dirname, 'sftp-root'));
const HOME = '/home/demo';
fs.mkdirSync(path.join(ROOT, 'home', 'demo'), { recursive: true });

const vnorm = p => {
  let v = String(p || '.');
  if (!v.startsWith('/')) v = path.posix.join(HOME, v);
  return path.posix.normalize(v);
};
const local = v => {
  const f = path.resolve(ROOT, '.' + v);
  if (f !== ROOT && !f.startsWith(ROOT + path.sep)) throw new Error('outside sandbox');
  return f;
};
const attrsOf = st => ({ mode: st.isDirectory() ? 0o40755 : 0o100644, uid: 1000, gid: 1000, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });

function attach(sftp) {
  const handles = new Map(); let seq = 0;
  const newHandle = v => { const h = Buffer.alloc(4); h.writeUInt32BE(++seq); handles.set(seq, v); return h; };
  const getHandle = h => (h.length === 4 ? handles.get(h.readUInt32BE(0)) : undefined);
  const fail = (id, e) => sftp.status(id, e && e.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : e && (e.code === 'EACCES' || e.message === 'outside sandbox') ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE, e && e.message);
  const statReq = (id, p) => { try { fs.stat(local(vnorm(p)), (e, st) => (e ? fail(id, e) : sftp.attrs(id, attrsOf(st)))); } catch (e) { fail(id, e); } };

  sftp.on('REALPATH', (id, p) => { const v = vnorm(p); sftp.name(id, [{ filename: v, longname: v, attrs: {} }]); });
  sftp.on('STAT', statReq);
  sftp.on('LSTAT', statReq);
  sftp.on('FSTAT', (id, h) => { const o = getHandle(h); if (!o || o.fd == null) return fail(id); fs.fstat(o.fd, (e, st) => (e ? fail(id, e) : sftp.attrs(id, attrsOf(st)))); });
  sftp.on('OPEN', (id, p, flags) => {
    try {
      const f = local(vnorm(p));
      let mode = 'r';
      if (flags & OPEN_MODE.WRITE) mode = (flags & OPEN_MODE.TRUNC) ? 'w' : (flags & OPEN_MODE.CREAT) ? 'w' : 'r+';
      if ((flags & OPEN_MODE.EXCL) && fs.existsSync(f)) return sftp.status(id, STATUS_CODE.FAILURE, 'exists');
      fs.open(f, mode, (e, fd) => (e ? fail(id, e) : sftp.handle(id, newHandle({ fd }))));
    } catch (e) { fail(id, e); }
  });
  sftp.on('WRITE', (id, h, offset, data) => { const o = getHandle(h); if (!o || o.fd == null) return fail(id); fs.write(o.fd, data, 0, data.length, offset, e => (e ? fail(id, e) : sftp.status(id, STATUS_CODE.OK))); });
  sftp.on('READ', (id, h, offset, len) => {
    const o = getHandle(h); if (!o || o.fd == null) return fail(id);
    const buf = Buffer.alloc(Math.min(len, 65536));
    fs.read(o.fd, buf, 0, buf.length, offset, (e, n) => (e ? fail(id, e) : n ? sftp.data(id, buf.subarray(0, n)) : sftp.status(id, STATUS_CODE.EOF)));
  });
  sftp.on('CLOSE', (id, h) => {
    const o = getHandle(h); if (!o) return fail(id);
    handles.delete(h.readUInt32BE(0));
    if (o.fd != null) fs.close(o.fd, () => sftp.status(id, STATUS_CODE.OK)); else sftp.status(id, STATUS_CODE.OK);
  });
  sftp.on('OPENDIR', (id, p) => { try { const f = local(vnorm(p)); fs.readdir(f, (e, names) => (e ? fail(id, e) : sftp.handle(id, newHandle({ dir: f, names, done: false })))); } catch (e) { fail(id, e); } });
  sftp.on('READDIR', (id, h) => {
    const o = getHandle(h); if (!o || !o.dir) return fail(id);
    if (o.done) return sftp.status(id, STATUS_CODE.EOF);
    o.done = true;
    sftp.name(id, o.names.map(n => { let st; try { st = fs.statSync(path.join(o.dir, n)); } catch { st = null; } return { filename: n, longname: n, attrs: st ? attrsOf(st) : {} }; }));
  });
  sftp.on('MKDIR', (id, p) => { try { fs.mkdir(local(vnorm(p)), e => (e ? fail(id, e) : sftp.status(id, STATUS_CODE.OK))); } catch (e) { fail(id, e); } });
  sftp.on('RMDIR', (id, p) => { try { fs.rmdir(local(vnorm(p)), e => (e ? fail(id, e) : sftp.status(id, STATUS_CODE.OK))); } catch (e) { fail(id, e); } });
  sftp.on('REMOVE', (id, p) => { try { fs.unlink(local(vnorm(p)), e => (e ? fail(id, e) : sftp.status(id, STATUS_CODE.OK))); } catch (e) { fail(id, e); } });
  sftp.on('RENAME', (id, a, b) => {
    try {
      const fa = local(vnorm(a)), fb = local(vnorm(b));
      if (fs.existsSync(fb)) return sftp.status(id, STATUS_CODE.FAILURE, 'target exists'); // 和标准 SFTP 一样：目标存在时不覆盖
      fs.rename(fa, fb, e => (e ? fail(id, e) : sftp.status(id, STATUS_CODE.OK)));
    } catch (e) { fail(id, e); }
  });
  sftp.on('SETSTAT', id => sftp.status(id, STATUS_CODE.OK));
  sftp.on('FSETSTAT', id => sftp.status(id, STATUS_CODE.OK));
  sftp.on('EXTENDED', id => sftp.status(id, STATUS_CODE.OP_UNSUPPORTED));
}

module.exports = { attach, ROOT, HOME };
