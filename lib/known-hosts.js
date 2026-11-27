'use strict';
// 主机指纹（首次连接时由用户确认，之后每次校验）。格式：{ "host:port": { fp, name, added } }
// 指纹是 OpenSSH 同样的写法：SHA256:base64，可以和 `ssh-keygen -lf` 的输出直接对照。
const fs = require('fs');
const { KNOWN_HOSTS } = require('./paths');

function read() {
  try { return JSON.parse(fs.readFileSync(KNOWN_HOSTS, 'utf8')) || {}; } catch { return {}; }
}
function write(data) {
  const tmp = KNOWN_HOSTS + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, KNOWN_HOSTS);
}
const keyOf = (host, port) => `${String(host).toLowerCase()}:${port}`;

// → { state: 'ok' | 'new' | 'changed', old }
function check(host, port, fp) {
  const e = read()[keyOf(host, port)];
  if (!e) return { state: 'new' };
  if (e.fp === fp) return { state: 'ok' };
  return { state: 'changed', old: e.fp };
}
function save(host, port, fp, name) {
  const d = read();
  d[keyOf(host, port)] = { fp, name, added: new Date().toISOString() };
  write(d);
}
function forget(host, port) {
  const d = read();
  const k = keyOf(host, port);
  if (!d[k]) return false;
  delete d[k];
  write(d);
  return true;
}
function get(host, port) { return read()[keyOf(host, port)] || null; }
function count() { return Object.keys(read()).length; }

module.exports = { check, save, forget, get, count };
