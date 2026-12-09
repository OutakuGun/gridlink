'use strict';
// 保存的密码加密：
//   Windows：DPAPI（绑定当前 Windows 用户，config.json 拷到别的电脑或别的账户都解不开）→ "dpapi:<base64>"
//   其他系统：AES-256-GCM，密钥放在数据目录的 secret.key（权限 600）→ "aes:<base64>"
// 明文只经过标准输入传给 PowerShell，不出现在命令行参数里；解密结果按密文缓存在内存。
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA } = require('./paths');

const cache = new Map(); // 密文 → 明文（只在内存）

function ps(script, input) {
  return new Promise((resolve, reject) => {
    const p = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 20 }, (e, out, err) => {
      if (e) reject(new Error(String(err || e.message).trim().split('\n')[0]));
      else resolve(String(out).trim());
    });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
const PS_PROTECT = "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";
const PS_UNPROTECT = "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";

function aesKey() {
  const f = path.join(DATA, 'secret.key');
  try { return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'base64'); } catch { /* 第一次 */ }
  const k = crypto.randomBytes(32);
  fs.writeFileSync(f, k.toString('base64'), { mode: 0o600 });
  return k;
}

async function protect(plain) {
  const text = String(plain);
  let enc;
  if (process.platform === 'win32') {
    enc = 'dpapi:' + await ps(PS_PROTECT, Buffer.from(text, 'utf8').toString('base64'));
  } else {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', aesKey(), iv);
    const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    enc = 'aes:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
  }
  cache.set(enc, text);
  return enc;
}

// 解密要启动一次 PowerShell，约 1 秒。同一个密文同时被要多次（比如同时连几台）只解一次
const pending = new Map();
function unprotect(enc) {
  if (cache.has(enc)) return Promise.resolve(cache.get(enc));
  if (!pending.has(enc)) pending.set(enc, unprotect1(enc).finally(() => pending.delete(enc)));
  return pending.get(enc);
}
// 预热：程序启动后在后台把已保存的密码一次解好（一个 PowerShell 解全部），第一次连接时不用再等这 1 秒。
// 明文和平时一样只放在本程序的内存里
const PS_UNPROTECT_MANY = "Add-Type -AssemblyName System.Security; foreach($l in ([Console]::In.ReadToEnd() -split \"`r?`n\")){ if($l.Trim()){ try { [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($l.Trim()),$null,'CurrentUser')) } catch { '-' } } }";
async function warm(list) {
  const todo = [...new Set(list)].filter(e => typeof e === 'string' && e.startsWith('dpapi:') && !cache.has(e));
  if (!todo.length || process.platform !== 'win32') return 0;
  const out = (await ps(PS_UNPROTECT_MANY, todo.map(e => e.slice(6)).join('\n'))).split(/\r?\n/);
  let n = 0;
  todo.forEach((e, i) => { const b = (out[i] || '').trim(); if (b && b !== '-') { cache.set(e, Buffer.from(b, 'base64').toString('utf8')); n++; } });
  return n;
}

async function unprotect1(enc) {
  let text;
  if (enc.startsWith('dpapi:')) {
    if (process.platform !== 'win32') throw new Error('这是在 Windows 上加密的密码，这台电脑解不开');
    try { text = Buffer.from(await ps(PS_UNPROTECT, enc.slice(6)), 'base64').toString('utf8'); }
    catch { throw new Error('解不开（可能换了 Windows 用户或电脑）'); }
  } else if (enc.startsWith('aes:')) {
    const b = Buffer.from(enc.slice(4), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', aesKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    text = Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } else throw new Error('无法识别的加密格式');
  cache.set(enc, text);
  return text;
}

module.exports = { protect, unprotect, warm };
