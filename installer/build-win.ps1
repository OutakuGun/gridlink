# GRIDLINK Windows 安装包构建脚本（只在开发者电脑上运行；用户只需要生成的 Setup.exe）
#   npm run build:win
# 依赖全部复用本地已有的：
#   - Node.js 运行时：dist\build-cache → robot-web 已下载的缓存 → 实在没有才从 nodejs.org 下载（校验 SHA256）
#   - npm 依赖：直接用项目里的 node_modules（不执行 npm install）
#   - NSIS：本机已安装的 makensis.exe
param([string]$NodeVersion='22.16.0')
$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$dist=Join-Path $root 'dist'
$stage=Join-Path $dist 'payload'
$cache=Join-Path $dist 'build-cache'
$runtime=Join-Path $cache ('node-v'+$NodeVersion+'-win-x64')
$version=(Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
New-Item -ItemType Directory -Force -Path $cache | Out-Null

# ---- 1. Node.js 运行时 ----
if(-not (Test-Path (Join-Path $runtime 'node.exe'))){
  $sibling=Join-Path $root ('..\robot-web\dist\build-cache\node-v'+$NodeVersion+'-win-x64')
  if(Test-Path (Join-Path $sibling 'node.exe')){
    Write-Host "复用 robot-web 已下载的 Node.js $NodeVersion"
    New-Item -ItemType Directory -Force -Path $runtime | Out-Null
    Copy-Item (Join-Path $sibling 'node.exe') $runtime -Force
    Copy-Item (Join-Path $sibling 'LICENSE') $runtime -Force -ErrorAction SilentlyContinue
  } else {
    $zip=Join-Path $cache ('node-v'+$NodeVersion+'-win-x64.zip')
    $url='https://nodejs.org/dist/v'+$NodeVersion+'/node-v'+$NodeVersion+'-win-x64.zip'
    Write-Host "下载 Node.js 运行时（只在开发者电脑上下载一次）：$url"
    [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    if($NodeVersion -eq '22.16.0'){
      $expected='21c2d9735c80b8f86dab19305aa6a9f6f59bbc808f68de3eef09d5832e3bfbbd'
      $actual=(Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLowerInvariant()
      if($actual -ne $expected){Remove-Item $zip -Force;throw 'Node.js 压缩包 SHA256 校验失败'}
    } else { Write-Warning "Node $NodeVersion 没有内置 SHA256，请自行核对 https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" }
    Expand-Archive -Path $zip -DestinationPath $cache -Force
  }
}
$node=Join-Path $runtime 'node.exe'

# ---- 2. NSIS ----
$nsis=$null
$cmd=Get-Command makensis.exe -ErrorAction SilentlyContinue
if($cmd){$nsis=$cmd.Source}
foreach($c in @("${env:ProgramFiles(x86)}\NSIS\makensis.exe","${env:ProgramFiles}\NSIS\makensis.exe")){ if(-not $nsis -and (Test-Path $c)){$nsis=$c} }
if(-not $nsis){throw '需要 NSIS（只有开发者需要）：winget install --id NSIS.NSIS -e'}

# ---- 3. 用要打包的 Node 版本跑一遍端到端测试 ----
Write-Host "用 Node $NodeVersion 运行测试…"
Push-Location $root
try { & $node (Join-Path $root 'test\smoke.js'); if($LASTEXITCODE -ne 0){throw '测试没有通过，已停止打包'} } finally { Pop-Location }

# ---- 4. 准备安装内容（绝不复制 config.json、known_hosts.json、logs、演示服务器私钥） ----
if(Test-Path $stage){Remove-Item $stage -Recurse -Force}
$app=Join-Path $stage 'app'
New-Item -ItemType Directory -Force -Path $app | Out-Null
foreach($f in @('server.js','package.json','config.example.json')){Copy-Item (Join-Path $root $f) $app -Force}
foreach($d in @('lib','public')){Copy-Item (Join-Path $root $d) (Join-Path $app $d) -Recurse -Force}
$mods=Join-Path $app 'node_modules'
New-Item -ItemType Directory -Force -Path $mods | Out-Null
# 运行需要的包（ssh2 的 cpu-features / sshcrypto 原生加速是可选的，不带：ssh2 自动用纯 JS 实现）
foreach($p in @('ws','ssh2','asn1','safer-buffer','bcrypt-pbkdf','tweetnacl','xterm','xterm-addon-fit')){
  Copy-Item (Join-Path $root "node_modules\$p") (Join-Path $mods $p) -Recurse -Force
}
$ssh2=Join-Path $mods 'ssh2'
foreach($rel in @('test','examples','.github','util','install.js','lib\protocol\crypto\build','lib\protocol\crypto\src','lib\protocol\crypto\binding.gyp')){$t=Join-Path $ssh2 $rel; if(Test-Path $t){Remove-Item $t -Recurse -Force}}
foreach($p in @('xterm','xterm-addon-fit')){foreach($d in @('src','typings')){$t=Join-Path $mods "$p\$d"; if(Test-Path $t){Remove-Item $t -Recurse -Force}}}
Get-ChildItem $mods -Directory | ForEach-Object { foreach($d in @('test','tests','example','examples','.github')){$t=Join-Path $_.FullName $d; if(Test-Path $t){Remove-Item $t -Recurse -Force}} }
foreach($f in @('nacl.js','nacl.min.js','nacl-fast.min.js')){$t=Join-Path $mods "tweetnacl\$f"; if(Test-Path $t){Remove-Item $t -Force}}
Get-ChildItem $mods -Recurse -File -Include '*.map','*.md','*.ts','*.pdb' | Where-Object {$_.Name -notmatch '^(licen[cs]e|copying|notice)'} | Remove-Item -Force
foreach($f in @('xterm\lib\xterm.js','xterm\css\xterm.css','xterm-addon-fit\lib\xterm-addon-fit.js')){if(-not (Test-Path (Join-Path $mods $f))){throw "缺少页面需要的文件：node_modules\$f"}}
& $node -e "const a=process.argv[1];require(a+'/node_modules/ws');const s=require(a+'/node_modules/ssh2');if(typeof s.Client!=='function')process.exit(1);console.log('依赖检查通过')" $app
if($LASTEXITCODE -ne 0){throw '打包后的依赖无法加载'}

New-Item -ItemType Directory -Force -Path (Join-Path $stage 'runtime') | Out-Null
Copy-Item $node (Join-Path $stage 'runtime\node.exe') -Force
if(Test-Path (Join-Path $runtime 'LICENSE')){Copy-Item (Join-Path $runtime 'LICENSE') (Join-Path $stage 'runtime\LICENSE') -Force}
Copy-Item (Join-Path $root 'installer\README.txt') (Join-Path $stage 'README.txt') -Force

# ---- 5. 图标 + 启动器 ----
$icon=Join-Path $cache 'GridLink.ico'
& $node (Join-Path $root 'installer\make-icon.js') $icon
if($LASTEXITCODE -ne 0){throw '图标生成失败'}
Copy-Item $icon (Join-Path $stage 'GridLink.ico') -Force
function Compile-GuiLauncher([string]$source,[string]$output,[string]$iconFile){
  $provider=New-Object Microsoft.CSharp.CSharpCodeProvider
  $parameters=New-Object System.CodeDom.Compiler.CompilerParameters
  $parameters.GenerateExecutable=$true
  $parameters.GenerateInMemory=$false
  $parameters.OutputAssembly=$output
  [void]$parameters.ReferencedAssemblies.Add('System.dll')
  [void]$parameters.ReferencedAssemblies.Add('System.Windows.Forms.dll')
  $parameters.CompilerOptions='/target:winexe /win32icon:"'+$iconFile+'"'
  $code=[IO.File]::ReadAllText($source,[Text.Encoding]::UTF8)
  $result=$provider.CompileAssemblyFromSource($parameters,$code)
  if($result.Errors.HasErrors){throw ('启动器编译失败：'+(($result.Errors | ForEach-Object {$_.ToString()}) -join [Environment]::NewLine))}
}
Compile-GuiLauncher (Join-Path $root 'launcher\GridLink.cs') (Join-Path $stage 'GridLink.exe') $icon
Compile-GuiLauncher (Join-Path $root 'launcher\GridLinkStop.cs') (Join-Path $stage 'GridLinkStop.exe') $icon

# ---- 6. 生成安装程序 ----
$out=Join-Path $dist ("GridLink-Setup-$version.exe")
& $nsis "/DPAYLOAD=$stage" "/DAPPICON=$icon" "/DVERSION=$version" "/DOUTFILE=$out" (Join-Path $root 'installer\GridLink.nsi')
if($LASTEXITCODE -ne 0){throw 'NSIS 编译失败'}
$size=[math]::Round((Get-Item $out).Length/1MB,1)
Write-Host ""
Write-Host "安装包已生成：$out（$size MB）"
Write-Host '包含 Node.js 和全部依赖：对方电脑不需要安装 Node.js，也不需要联网。'
