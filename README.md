# GRIDLINK —— SSH 管理平台

深空主题的本机 SSH 管理工具（整个屏幕是宇宙，地球铺满中间、终端浮在地球上，按当前时间实时显示昼夜）：浏览器里的真实终端（xterm.js）＋ 可缩放到山地细节的真实地球（CesiumJS）＋ 实时指标 ＋ 审计流，还有吉祥物「小 G」和樱花飘落特效。
后台只监听 `127.0.0.1:3200`。断网也能用（内置离线底图）；联网时才会访问下面「联网说明」里列出的服务。

## 运行（开发）

依赖已经从 `ssh-quick` 复制到 `node_modules`，**不需要 `npm install`，也不需要联网**。

```powershell
cd C:\Users\RRJP485\Desktop\w\gridlink
npm start                 # 浏览器打开 http://127.0.0.1:3200
```

先体验（不碰任何真实服务器）：另开一个终端运行 `npm run demo-server`，它会在本机 127.0.0.1:2222 启动一个演示用的 SSH 服务器（账号 demo / 密码 demo）。然后在页面里双击「演示-本机」或「演示-经跳板」。

## 连接你自己的服务器

1. 点左上角 **＋ 添加**，填写名称、地址、端口、用户名（可选：分组、跳板机、所在城市）。
2. **双击**服务器（或选中后按 Enter）打开终端。
3. 第一次连接会显示**主机指纹**，核对后点「信任并连接」。以后指纹一旦变化，会拦截并警告。
4. 认证会按这个顺序自动尝试：
   - ssh-agent（需要在服务器设置里选择）
   - 私钥：指定的私钥文件，没有指定就用 `~/.ssh` 里的 id_ed25519 / id_ecdsa / id_rsa
   - 已保存的密码（加密）
   - 弹窗询问密码。勾选「保存密码，下次自动登录」后，**登录成功才保存**，用 Windows 账户加密。以后密码改了，会提示「已保存的密码登录失败」，输入新密码后会覆盖旧的。
   
   私钥有口令时会弹窗询问。
5. 需要经过跳板机时，在「跳板机」里选另一台服务器即可（相当于 `ssh -J`），支持多级。
6. `~/.ssh/config` 里已有的服务器会自动显示（只读取，不修改；可在设置里关闭）。

> 公司内网或需要 VPN 的服务器：先连好 VPN，再连接。连不上时终端里会用中文写明原因（端口不通、超时、认证失败等）。

## 常用操作

| 操作 | 方式 |
|---|---|
| 复制 / 粘贴 | 选中后右键复制，未选中时右键粘贴；或 Ctrl+Shift+C / Ctrl+Shift+V |
| 命令面板 | Ctrl+Shift+K（或点顶部搜索框） |
| 广播输入 | 终端工具栏「广播」：键盘输入同时发到所有已连接会话 |
| 断开后重连 | 在终端里按 Enter，或双击标签 |
| 字号 | A− / A+（会记住） |
| 检测连通性 | 左下「检测连通性」，只连 SSH 端口，不登录 |

## 数据和安全

数据目录（开发时是项目目录；安装版是安装目录）：

- `config.json` —— 服务器清单和设置。保存的密码（登录时勾选「保存密码」，或在表单里填写）用 **Windows 账户加密（DPAPI）** 存成 `passwordEnc`，没有明文；这个文件拷到别的电脑或别的 Windows 账户上都解不开。旧版明文 `password` 仍然兼容，重新保存一次就会变成加密。即便如此，这个文件也不要发给别人，已在 `.gitignore` 里。
- `known_hosts.json` —— 已信任的主机指纹（格式同 `ssh-keygen -lf`：`SHA256:…`）。
- `logs/audit-YYYY-MM.log` —— 审计日志：连接、断开、失败原因、指纹、配置修改、广播开关。**不记录密码、口令和终端输入内容。**

其他安全措施：

- 只监听 127.0.0.1，并校验 Host 和 Origin，别的网页和别的电脑都连不上后台。
- 密码不会发给浏览器。
- 「退出」接口需要启动器生成的一次性口令。
- 实时指标通过已登录的连接读取 `/proc`（只读）。
- 定时检测默认关闭，因为检测会在服务器日志里留下连接记录。可以在设置里打开。

## 打包成安装程序（给别人用）

```powershell
npm run build:win
```

生成 `dist\GridLink-Setup-<版本>.exe`（约 22 MB）。对方电脑**不需要安装 Node.js，也不需要联网**，也不需要管理员权限：

- 程序装在 `%LOCALAPPDATA%\Programs\GridLink`。
- 安装后会有桌面图标和开始菜单（启动 / 退出 / 卸载）。
- 升级时直接安装新版本即可，`config.json` 和 `known_hosts.json` 会保留，卸载时也会保留。

构建只在开发者电脑上进行，用到的东西都尽量复用本地已有的：

- Node.js 运行时依次查找：本项目的 `dist\build-cache` → robot-web 的缓存 → 都没有才从 nodejs.org 下载，并校验 SHA256。
- NSIS 用本机已安装的。
- 构建前会用要打包的那个 Node 版本跑一遍 `npm test`，不通过就停止打包。

## 地球和定位

- 拖动旋转，滚轮缩放。**双击**地面或服务器，会斜着飞过去看地形，山会放大 1.6 倍显示，起伏更明显。
- 右下角的按钮依次是：放大、缩小、回到我的位置、暂停或继续自转、地图全屏。
- 服务器的位置按这个顺序确定：
  1. 编辑里手动填的城市
  2. 按 IP 在线定位
  3. 内网地址：跟随它的跳板机
  4. 都没有：放在「我」附近
- 我的位置：按公网 IP 推断，查不到就用设置里填的城市。

## 联网说明（都可以在设置里关闭）

| 用途 | 服务 | 发出去的内容 |
|---|---|---|
| 高清卫星图 | tiles.maps.eox.at（Sentinel-2 cloudless 2023） | 正在看的地图瓦片编号 |
| 拉近后的高清航拍 | server.arcgisonline.com（Esri World Imagery） | 正在看的地图瓦片编号（只在拉近到约 15 公里以内时） |
| 夜景城市灯光 | gibs.earthdata.nasa.gov（NASA） | 正在看的夜景瓦片编号 |
| 3D 地形 | s3.amazonaws.com/elevation-tiles-prod | 正在看的地形瓦片编号 |
| 服务器位置 | ipwho.is（失败时用 ipapi.co） | 服务器的**公网 IP**（内网 IP 不发） |
| 我的位置 | ipwho.is（失败时用 ipapi.co） | 不额外发送任何内容，对方只能看到本机的公网出口 IP |

- 看过的地图会缓存在数据目录的 `tile-cache/`，最多 1 GB，以后断网也能看。
- 定位结果缓存在 `geo-cache.json`：服务器的缓存 30 天，自己位置的缓存 6 小时。

## 数据来源与许可

- 地球引擎：CesiumJS 1.147.0（Apache-2.0），在 `vendor/cesium`，许可证见同目录下的 `LICENSE.md`。
- 卫星图：Sentinel-2 cloudless 2023，© EOX IT Services GmbH，CC BY-NC-SA 4.0（仅限非商业使用），内含经过处理的 Copernicus Sentinel 2023 数据。程序自带 0～5 级离线底图（`public/earth/sat`，约 6 MB），可以用 `node tools/fetch-tiles.js 5` 重新下载。
- 高清航拍：Esri World Imagery（Esri、Maxar、Earthstar Geographics 及 GIS 用户社区），个人非商业使用，只在线、拉近时显示（城市里约 0.3～0.6 米一个像素，能看清每栋楼）。夜里拉近时的城市灯光是用这张航拍图按 NASA 夜景亮度合成的（屋顶、街道发光，植被和水面不亮），不是真实的夜间照片。
- 夜景城市灯光：NASA VIIRS Black Marble 2016（公有领域），自带 0～3 级离线瓦片（`public/earth/night`，约 2 MB），联网时最高到 8 级；用 `node tools/fetch-tiles.js 3 night` 重新下载。
- 地形：AWS Terrain Tiles（Mapzen 开放数据，来源包括 SRTM、GMTED、ETOPO1 等）。
- 地名：Natural Earth 1:10m（公有领域），包括城市 7342 个、省州 4605 个、山脉沙漠岛屿 1282 个、山峰 639 座、海域 295 个，自带中文名，部分是繁体。用 `node tools/build-places.js <geojson 目录>` 生成 `public/earth/places.json`。地图右下角的「文」按钮可以显示或隐藏地名。
- 国界：Natural Earth 1:50m（公有领域，来自 world-atlas 包）。中文国名和中心点来自 world-countries 包（ODbL）。可以用 `tools/build-geo.js` 重新生成。
- 字体：Fredoka 和 Nunito（SIL OFL），在 `public/fonts`。

## 小 G 和终端里的地球

- 小 G 是一个 3D 太空人，会在整个屏幕里飞来飞去，用气泡说操作提示；连接中、连上、失败、保存密码时也会说话、做动作。点它一下会翻跟头，再说下一句。
- 地球铺满整个屏幕，所有信息都浮在上面。在终端上也能操作地球：按住右键拖动、按住 Alt 用左键拖动、触摸板两指左右滑来旋转；按住 Alt 滚动滚轮来缩放。只单击右键仍然是复制/粘贴，普通滚轮仍然是终端滚动。
- 夜晚那一侧显示城市灯光：NASA 夜景影像在浏览器里逐张加工（暗底压成纯黑、灯光染成暖金色并加光晕）。
- 3D 引擎：three.js 0.160.0（MIT），复用 robot-web 里的 `three.min.js`，放在 `vendor/three`。

## 界面特效

在设置里可以选「全部 / 精简 / 关闭」，选择会保存在本机：

- **全部**：樱花飘落、光标拖着花瓣、连接成功时撒花，小 G 会跟着连接状态换表情。
- **精简**：花瓣更少、帧率更低，适合比较卡的电脑。
- **关闭**：完全静态。

## 宣传视频演示

```
npm run promo
```

启动 10 台本机假服务器（127.0.0.1:2201~2210，demo / demo）和一个独立数据目录的 GRIDLINK（端口 3210），并打开 `http://127.0.0.1:3210/?promo=1`：

1. 浏览器按 F11 全屏
2. 开始录屏（Win+Alt+R 录当前窗口，或「截图工具」的录制）
3. 页面上按 **空格** 开始自动演示（约 2 分钟）；Esc 停止，停止或播完后按 R 从头再来
4. 结束：在命令行窗口按 Ctrl+C

全部是假数据，数据放在 `demo/promo-data`，不会动你自己的配置。地图瓦片和正式程序共用 `tile-cache/`，建议先完整播一遍预热地图，第二遍再录。

## 测试

```powershell
npm test
```

端到端测试，共 42 项，覆盖指纹确认、密码重试、跳板、指纹变化拦截、实时指标、服务器增删改、审计日志不含密码等。测试只连本机演示服务器，使用临时数据目录，不会碰真实服务器，也不会修改你的 `config.json`。

## 目录

```
server.js            后台入口（HTTP + WebSocket）
lib/config.js        配置读写、~/.ssh/config 导入、城市坐标
lib/connect.js       SSH 连接：跳板链、认证顺序、指纹校验、中文错误
lib/known-hosts.js   主机指纹
lib/metrics.js       /proc 指标解析
lib/audit.js         审计日志
public/              页面（index.html、style.css、app.js、globe.js）
demo/demo-server.js  本机演示 SSH 服务器
test/smoke.js        端到端测试
launcher/            启动器 / 停止器（C#，打包时编译）
installer/           NSIS 脚本、构建脚本、图标生成
```
