'use strict';
// APP  = 程序文件（server.js、public、node_modules）所在目录
// DATA = 用户数据（config.json、known_hosts.json、logs）所在目录
//   开发时：项目根目录
//   安装后：安装目录（启动器设置 GRIDLINK_HOME），升级时只替换 app\，数据保留
const path = require('path');
const fs = require('fs');

const APP = path.resolve(__dirname, '..');
const DATA = process.env.GRIDLINK_HOME ? path.resolve(process.env.GRIDLINK_HOME) : APP;
const LOGS = path.join(DATA, 'logs');
try { fs.mkdirSync(LOGS, { recursive: true }); } catch { /* 只读目录时日志写不了，不影响使用 */ }

module.exports = {
  APP,
  DATA,
  LOGS,
  PUBLIC: path.join(APP, 'public'),
  VENDOR: path.join(APP, 'vendor'),
  CONFIG: path.join(DATA, 'config.json'),
  CONFIG_EXAMPLE: path.join(APP, 'config.example.json'),
  KNOWN_HOSTS: path.join(DATA, 'known_hosts.json'),
};
