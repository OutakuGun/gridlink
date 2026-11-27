'use strict';
// 审计流：连接、认证、指纹、广播、配置修改等事件。
// 不记录任何密码、口令和终端里输入的内容。写入 logs/audit-YYYY-MM.log（每行一个 JSON）。
const fs = require('fs');
const path = require('path');
const { LOGS } = require('./paths');

const recent = [];
let listener = null;

function audit(type, msg) {
  const ev = { time: new Date().toISOString(), type, msg: String(msg) };
  recent.push(ev);
  if (recent.length > 200) recent.shift();
  const d = new Date();
  const file = path.join(LOGS, `audit-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.log`);
  fs.appendFile(file, JSON.stringify(ev) + '\n', () => {});
  if (listener) listener(ev);
  return ev;
}
audit.recent = () => recent.slice();
audit.onEvent = fn => { listener = fn; };

module.exports = audit;
