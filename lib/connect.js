'use strict';
// 建立 SSH 连接：支持多级跳板机、主机指纹校验（首次确认 / 变化拦截）、
// 认证顺序：ssh-agent（开启时）→ 私钥（指定的，或 ~/.ssh 默认密钥）→ 已保存的密码 → 询问用户。
// 私钥口令和密码只放在内存里；用户勾选“本次运行期间记住”才会缓存，程序退出即清空。
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client, utils } = require('ssh2');
const known = require('./known-hosts');
const secrets = require('./secrets');

const passphraseCache = new Map(); // 私钥文件 → 口令
const passwordCache = new Map();   // user@host:port → 密码
// user@host:port → 上次登录成功的方式（agent / key:文件 / enc / saved / cache / ask）。
// 下次先试它：用密码登录的服务器不用每次先把 ~/.ssh 里的几个默认密钥挨个试一遍（每试一个多一个来回）。只在内存里
const lastOk = new Map();
const tagOf = m => (m.kind === 'key' ? 'key:' + m.file : m.kind === 'pw' ? (m.cached ? 'cache' : 'saved') : m.kind);

const expandHome = p => (p && p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
function keyFiles(h) {
  if (h.key) return [expandHome(h.key)];
  return ['id_ed25519', 'id_ecdsa', 'id_rsa']
    .map(n => path.join(os.homedir(), '.ssh', n))
    .filter(f => { try { return fs.statSync(f).isFile(); } catch { return false; } });
}
const agentPath = () => (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : process.env.SSH_AUTH_SOCK);
const fingerprint = key => 'SHA256:' + crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '');

function makeAuth(h, ui) {
  const user = h.user;
  const id = `${user}@${h.host}:${h.port}`;
  const queue = [];
  if (h.agent && agentPath()) queue.push({ kind: 'agent' });
  for (const f of keyFiles(h)) queue.push({ kind: 'key', file: f });
  if (h.passwordEnc) queue.push({ kind: 'enc', enc: h.passwordEnc });
  else if (h.password) queue.push({ kind: 'pw', password: h.password, label: '已保存的密码', saved: true }); // 旧版明文
  if (passwordCache.has(id)) queue.push({ kind: 'pw', password: passwordCache.get(id), label: '本次记住的密码', cached: true });
  queue.push({ kind: 'ask' }, { kind: 'ask' }, { kind: 'ask' });
  const hint = lastOk.get(id);
  const hi = hint ? queue.findIndex(m => tagOf(m) === hint) : -1;
  if (hi > 0) queue.unshift(queue.splice(hi, 1)[0]);
  // 保存的密码要启动 PowerShell 解密（约 1 秒）：一开始就在后台解，和建立网络连接同时进行
  if (h.passwordEnc) secrets.unprotect(h.passwordEnc).catch(() => {});
  const canSave = h.source === 'config';
  let used = '', usedTag = '';
  let asked = 0;
  let triedCached = false;
  let triedSaved = false;
  let pendingSave = null;

  function pwAuth(pw, allow) {
    if (allow('password')) return { type: 'password', username: user, password: pw };
    if (allow('keyboard-interactive')) {
      return { type: 'keyboard-interactive', username: user, prompt: (n, i, l, prompts, finish) => finish(prompts.map(() => pw)) };
    }
    return null;
  }

  function handler(left, partial, cb) {
    const allow = t => !left || left.includes(t);
    const m = queue.shift();
    if (!m) return cb(false);
    const cb0 = cb;
    cb = a => { if (a) usedTag = tagOf(m); cb0(a); }; // 记下这次实际用的是哪一种
    const skip = () => handler(left, partial, cb0);

    if (m.kind === 'agent') {
      if (!allow('publickey')) return skip();
      used = 'ssh-agent';
      return cb({ type: 'agent', username: user, agent: agentPath() });
    }
    if (m.kind === 'key') {
      if (!allow('publickey')) return skip();
      let data;
      try { data = fs.readFileSync(m.file); } catch { ui.note(`读不到私钥 ${m.file}，跳过`); return skip(); }
      const ok = pp => !(utils.parseKey(data, pp) instanceof Error);
      const cached = passphraseCache.get(m.file);
      if (ok(cached)) {
        used = `私钥 ${path.basename(m.file)}`;
        return cb({ type: 'publickey', username: user, key: data, passphrase: cached });
      }
      const why = utils.parseKey(data, cached);
      if (!/passphrase|encrypt|decrypt|integrity/i.test(why.message)) { ui.note(`私钥 ${path.basename(m.file)} 无法识别（${why.message}），跳过`); return skip(); }
      const askPass = n => ui.ask('passphrase', { file: m.file, retry: n > 0 }).then(r => {
        if (!r || !r.value) return skip();
        if (!ok(r.value)) return n < 2 ? askPass(n + 1) : skip();
        if (r.remember) passphraseCache.set(m.file, r.value);
        used = `私钥 ${path.basename(m.file)}`;
        cb({ type: 'publickey', username: user, key: data, passphrase: r.value });
      });
      askPass(0);
      return;
    }
    if (m.kind === 'enc') {
      if (!allow('password') && !allow('keyboard-interactive')) return skip();
      secrets.unprotect(m.enc).then(pw => {
        const a = pwAuth(pw, allow);
        if (!a) return skip();
        triedSaved = true;
        used = '已保存的密码';
        cb(a);
      }, e => { ui.note(`已保存的密码${e.message}，请重新输入`); skip(); });
      return;
    }
    if (m.kind === 'pw') {
      const a = pwAuth(m.password, allow);
      if (!a) return skip();
      if (m.cached) triedCached = true;
      if (m.saved) triedSaved = true;
      used = m.label;
      return cb(a);
    }
    if (m.kind === 'ask') {
      if (!allow('password') && !allow('keyboard-interactive')) return cb(false);
      if (triedCached) { passwordCache.delete(id); triedCached = false; } // 记住的密码已经不对了
      const reason = triedSaved && asked === 0 ? 'saved-wrong' : null;
      ui.ask('password', { id, retry: asked++ > 0, canSave, reason }).then(r => {
        if (!r || typeof r.value !== 'string' || !r.value) return cb(false);
        const a = pwAuth(r.value, allow);
        if (!a) return cb(false);
        if (r.remember || r.save) passwordCache.set(id, r.value);
        pendingSave = r.save && canSave ? r.value : null; // 登录成功后才真正保存
        used = '密码';
        cb(a);
      });
    }
  }
  // 登录成功后调用：记住这次的方式。手输的密码如果勾了保存 / 记住，下次直接用保存的那份，不必再问
  function remember() {
    let t = usedTag;
    if (t === 'ask') t = pendingSave ? 'enc' : passwordCache.has(id) ? 'cache' : 'ask';
    if (t) lastOk.set(id, t);
  }
  return { handler, used: () => used, pendingSave: () => pendingSave, remember };
}

// 分阶段等待（毫秒）。以前用 ssh2 的 readyTimeout 20 秒，从发起连接一直算到登录成功，
// 连弹框等人确认指纹、输入密码的时间也算在里面：网络慢（手机共享网络连海外服务器）或者对着指纹多看一会儿，
// 都会被判成“连接超时：不通”。现在每一步单独计时，弹框等人操作时暂停计时；等得久了在终端里提示已经等了多久
const LIMIT = { tcp: 30000, kex: 60000, auth: 60000 };
const PHASE = { tcp: '正在建立网络连接', kex: '网络已连上，等待服务器完成 SSH 握手', auth: '正在登录' };

function connectOne(h, sock, ui0) {
  return new Promise((resolve, reject) => {
    const c = new Client();
    const info = { name: h.name, user: h.user, host: h.host, port: h.port, fp: null };
    let settled = false;
    let rejectReason = null;
    let phase = 'tcp', asking = 0, timer = null, ticker = null;
    const stopWatch = () => { clearTimeout(timer); clearInterval(ticker); };
    const fail = e => { if (settled) return; settled = true; stopWatch(); e.hop = h; if (rejectReason) e.message = rejectReason; try { c.end(); } catch { /* */ } reject(e); };
    // 开始（或重新开始）当前这一步的计时；有弹框在等人操作时不计时
    const arm = () => {
      stopWatch();
      if (settled || asking) return;
      const t0 = Date.now(), lim = LIMIT[phase];
      ticker = setInterval(() => ui0.note(`${PHASE[phase]}，已等 ${Math.round((Date.now() - t0) / 1000)} 秒…（最多 ${lim / 1000} 秒，关掉标签可取消）`), 10000);
      timer = setTimeout(() => fail(Object.assign(new Error(`${PHASE[phase]}超时`), { code: 'GL_TIMEOUT', phase, waited: lim / 1000 })), lim);
    };
    const ui = { ...ui0, ask: (kind, data) => { asking++; arm(); return ui0.ask(kind, data).finally(() => { asking--; arm(); }); } };
    const auth = makeAuth(h, ui);
    c.once('connect', () => { phase = 'kex'; arm(); });
    c.on('handshake', n => {
      info.kex = n.kex; info.cipher = n.cs && n.cs.cipher; info.hostKeyType = n.serverHostKey;
      if (phase !== 'auth') { phase = 'auth'; arm(); }
    });
    c.once('ready', () => {
      settled = true;
      stopWatch();
      info.auth = auth.used();
      auth.remember();
      const pw = auth.pendingSave();
      if (pw && ui.savePassword) ui.savePassword(h, pw);
      resolve({ client: c, info });
    });
    c.once('error', fail);
    c.once('close', () => fail(new Error('连接被对方关闭')));
    try {
      c.connect({
        host: h.host,
        port: h.port,
        sock,
        username: h.user,
        readyTimeout: 0, // 不用 ssh2 的总超时，见上面的 LIMIT（建立网络连接的 30 秒也由它管）
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
        hostVerifier: (key, verify) => {
          const fp = fingerprint(key);
          info.fp = fp;
          const r = known.check(h.host, h.port, fp);
          if (r.state === 'ok') { verify(true); return; }
          ui.ask(r.state === 'new' ? 'hostkey-new' : 'hostkey-changed', { name: h.name, host: h.host, port: h.port, fp, old: r.old || null })
            .then(yes => {
              if (yes === true) {
                known.save(h.host, h.port, fp, h.name);
                ui.audit('key', r.state === 'new' ? `信任 ${h.name}（${h.host}:${h.port}）的主机指纹 ${fp}` : `${h.name} 的主机指纹已更新：${r.old} → ${fp}`);
                verify(true);
              } else {
                rejectReason = r.state === 'new' ? '已取消：没有信任这台主机的指纹' : '已拒绝连接：主机指纹和上次不一致';
                if (r.state === 'changed') ui.audit('deny', `${h.name} 的主机指纹变了（${r.old} → ${fp}），已拒绝连接`);
                verify(false);
              }
            });
        },
        authHandler: auth.handler,
      });
      arm();
    } catch (e) { fail(e); }
  });
}

const forwardOut = (client, host, port) => new Promise((resolve, reject) => {
  client.forwardOut('127.0.0.1', 0, host, port, (e, stream) => {
    if (e) reject(Object.assign(new Error(`跳板机无法转发到 ${host}:${port}（${e.message}）`), { code: 'JUMPFWD' }));
    else resolve(stream);
  });
});

// target：目标主机；resolveJump(spec) → 主机；返回 { client, jumps, infos, hops }
async function connectChain(target, resolveJump, ui) {
  const hops = [];
  const seen = new Set();
  for (let cur = target; cur;) {
    if (seen.has(cur.name)) throw new Error(`跳板机配置成环了：${[...seen].join(' → ')} → ${cur.name}`);
    if (hops.length >= 5) throw new Error('跳板机层数太多（最多 4 层）');
    seen.add(cur.name);
    hops.unshift(cur);
    if (!cur.jump) break;
    const next = resolveJump(cur.jump);
    if (!next) throw new Error(`找不到跳板机 ${cur.jump}`);
    cur = next;
  }
  const clients = [];
  const infos = [];
  try {
    let sock;
    for (let i = 0; i < hops.length; i++) {
      const h = hops[i];
      ui.note(`${i ? `经 ${hops[i - 1].name} ` : ''}连接 ${h.name}（${h.user}@${h.host}:${h.port}）…`);
      if (i) {
        try { sock = await forwardOut(clients[i - 1], h.host, h.port); } catch (e) { e.hop = h; throw e; }
      }
      const { client, info } = await connectOne(h, sock, ui);
      ui.note(`✓ ${h.name} 已认证（${info.auth || '无需认证'}）`, true);
      clients.push(client);
      infos.push(info);
    }
    // 认证完成后的错误由调用方处理；这里先挂一个，避免未监听的 error 让进程退出
    for (const c of clients) c.on('error', () => {});
    const client = clients[clients.length - 1];
    return { client, jumps: clients.slice(0, -1), infos, hops };
  } catch (e) {
    for (const c of clients) { try { c.end(); } catch { /* */ } }
    throw e;
  }
}

// 把常见错误翻译成能照着处理的中文
function friendly(e) {
  const h = e.hop || {};
  const m = String((e && e.message) || e);
  const code = e && e.code;
  const where = h.host ? `${h.host}:${h.port}` : '';
  if (code === 'GL_TIMEOUT') {
    if (e.phase === 'tcp') return `连不上 ${where}：${e.waited} 秒内没有响应。可能需要 VPN、被防火墙拦截，或者网络很慢`;
    if (e.phase === 'kex') return `${where} 的网络已经连上，但服务器 ${e.waited} 秒内没有完成 SSH 握手：网络很慢（比如在用手机共享网络连海外服务器）或服务器很忙，稍后再试`;
    return `已连上 ${where}，但登录 ${e.waited} 秒没有完成：服务器很忙或网络很慢，稍后再试`;
  }
  if (code === 'ECONNREFUSED') return `连接被拒绝：${where} 没有运行 SSH，或端口写错了`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `找不到主机 ${h.host}：请检查地址拼写，或是否需要连 VPN`;
  if (code === 'ETIMEDOUT' || /Timed out while waiting for handshake/i.test(m)) return `连接超时：${where} 不通，可能需要 VPN，或被防火墙拦截`;
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `网络不可达：${h.host}，请检查网络或 VPN`;
  if (code === 'ECONNRESET') return `连接被重置：${where} 或中间网络断开了连接`;
  if (/All configured authentication methods failed/i.test(m)) return `认证失败：${h.user}@${h.host} 不接受这些密钥或密码`;
  return m;
}
// 真的连不上（标成“不通”）。网络连上了只是慢的不算
const isNetworkError = e => ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(e && e.code)
  || (e && e.code === 'GL_TIMEOUT' && e.phase === 'tcp')
  || /Timed out while waiting for handshake/i.test(String(e && e.message));

module.exports = { connectChain, friendly, isNetworkError, fingerprint, LIMIT };
