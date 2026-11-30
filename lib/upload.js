'use strict';
// 本机文件上传到服务器：复用会话已有的 SSH 连接开 SFTP 通道（经跳板机的会话同样可用）。
//   · 浏览器用 POST /upload 把文件内容流式发过来，这里边收边写，不在本机落盘、不整文件放内存
//   · 先写到同目录的临时文件，传完、字节数对上才改成正式文件名：中途失败或取消不会留下半个文件
//   · 目录不存在时自动创建（mkdir -p）；同名文件默认不覆盖，用户确认后才覆盖
const crypto = require('crypto');
const posix = require('path').posix;

// 会话的 SFTP 通道：第一次用时打开，之后复用；会话断开时一起关闭
function sftpOf(s) {
  if (!s.client) return Promise.reject(new Error('会话还没有连上'));
  if (!s.sftpP) {
    s.sftpP = new Promise((resolve, reject) => {
      s.client.sftp((err, sftp) => {
        if (err) { s.sftpP = null; reject(new Error('服务器不支持 SFTP 文件传输（' + err.message + '）')); return; }
        sftp.on('close', () => { s.sftpP = null; });
        sftp.on('error', () => {});
        resolve(sftp);
      });
    });
  }
  return s.sftpP;
}
function closeSftp(s) {
  if (!s.sftpP) return;
  s.sftpP.then(x => { try { x.end(); } catch { /* */ } }, () => {});
  s.sftpP = null;
}

const call = (sftp, fn, ...args) => new Promise((res, rej) => sftp[fn](...args, (e, v) => (e ? rej(e) : res(v))));
const statOrNull = (sftp, p) => call(sftp, 'stat', p).catch(() => null);
const isDir = st => !!(st && st.isDirectory && st.isDirectory());

// 目标目录：空 / ~ 是家目录；~/x 和相对路径都相对家目录
async function resolveDir(sftp, dir) {
  dir = String(dir || '').trim();
  if (dir.includes('\0') || dir.length > 1024) throw new Error('目录路径不合法');
  const home = await call(sftp, 'realpath', '.');
  if (!dir || dir === '~') return home;
  if (dir.startsWith('~/')) return posix.join(home, dir.slice(2));
  if (!dir.startsWith('/')) return posix.join(home, dir);
  return posix.normalize(dir);
}

// 相对路径（拖进来的文件夹里的文件会带上子目录），每一段都检查，不能跳出目标目录
function safeRel(rel) {
  const parts = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || parts.length > 64) throw new Error('文件名不合法');
  for (const p of parts) {
    if (p === '.' || p === '..' || p.includes('\0') || p.length > 255) throw new Error(`文件名不合法：${p}`);
  }
  return parts.join('/');
}

async function mkdirp(sftp, dir) {
  const st = await statOrNull(sftp, dir);
  if (isDir(st)) return;
  if (st) throw new Error(`${dir} 已经存在，但不是目录`);
  const parent = posix.dirname(dir);
  if (parent !== dir) await mkdirp(sftp, parent);
  try { await call(sftp, 'mkdir', dir); } catch (e) {
    if (!isDir(await statOrNull(sftp, dir))) throw new Error(`不能创建目录 ${dir}（${e.message}）`);
  }
}

// 上传前检查：解析目录、目录是否存在、哪些文件已经存在
async function check(s, dir, rels) {
  const sftp = await sftpOf(s);
  const abs = await resolveDir(sftp, dir);
  const st = await statOrNull(sftp, abs);
  if (st && !isDir(st)) throw new Error(`${abs} 不是目录`);
  const exists = [];
  for (const r of (rels || []).slice(0, 2000)) {
    let rel; try { rel = safeRel(r); } catch { continue; }
    if (await statOrNull(sftp, posix.join(abs, rel))) exists.push(r);
  }
  return { dir: abs, dirExists: !!st, exists };
}

// 把 req（HTTP 请求体）写到服务器上的 dir/rel
async function receive(s, req, { dir, rel, size, overwrite }) {
  const sftp = await sftpOf(s);
  const abs = await resolveDir(sftp, dir);
  rel = safeRel(rel);
  const target = posix.join(abs, rel);
  const parent = posix.dirname(target);
  await mkdirp(sftp, parent);
  const old = await statOrNull(sftp, target);
  if (old && isDir(old)) throw Object.assign(new Error(`${target} 是一个目录，不能用文件覆盖`), { code: 409 });
  if (old && !overwrite) throw Object.assign(new Error(`${target} 已经存在`), { code: 409, exists: true });
  const tmp = posix.join(parent, `.${posix.basename(target)}.gridlink-${crypto.randomBytes(4).toString('hex')}.part`);
  let bytes = 0;
  await new Promise((resolve, reject) => {
    const w = sftp.createWriteStream(tmp, { mode: old && old.mode ? old.mode & 0o7777 : 0o644 });
    // 注意：ssh2 的 SFTP 写入流写完直接触发 close，不会触发 finish，所以用“请求体收完 + 写入流正常关闭”判断成功
    let failed = null, ended = false;
    const fail = e => { if (failed) return; failed = e; try { req.unpipe(w); } catch { /* */ } w.destroy(); };
    req.on('data', c => { bytes += c.length; });
    req.on('end', () => { ended = true; });
    req.on('aborted', () => fail(new Error('上传被取消')));
    req.on('error', fail);
    w.on('error', e => fail(new Error('写入服务器失败：' + e.message)));
    w.on('close', () => {
      if (!failed && !ended) failed = new Error('上传被中断');
      if (!failed && Number.isFinite(size) && size >= 0 && bytes !== size) failed = new Error(`文件不完整（收到 ${bytes} / ${size} 字节）`);
      if (failed) { sftp.unlink(tmp, () => reject(failed)); return; }
      resolve();
    });
    req.pipe(w);
  });
  // 传完了：临时文件改成正式文件名（覆盖时优先用 OpenSSH 的原子替换）
  try {
    if (old) {
      try { await call(sftp, 'ext_openssh_rename', tmp, target); }
      catch { await call(sftp, 'unlink', target).catch(() => {}); await call(sftp, 'rename', tmp, target); }
    } else await call(sftp, 'rename', tmp, target);
  } catch (e) {
    await call(sftp, 'unlink', tmp).catch(() => {});
    throw new Error('保存文件失败：' + e.message);
  }
  return { path: target, bytes, replaced: !!old };
}

module.exports = { check, receive, closeSftp, safeRel };
