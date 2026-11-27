Unicode true
!ifndef PAYLOAD
  !error "Pass /DPAYLOAD=<absolute staging path> to makensis"
!endif
!ifndef APPICON
  !error "Pass /DAPPICON=<full path to GridLink.ico>"
!endif
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!ifndef OUTFILE
  !define OUTFILE "GridLink-Setup.exe"
!endif
Name "GRIDLINK"
Caption "GRIDLINK ${VERSION} 安装"
Icon "${APPICON}"
UninstallIcon "${APPICON}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\GridLink"
InstallDirRegKey HKCU "Software\GridLink" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show
ShowUninstDetails show
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "GRIDLINK"
VIAddVersionKey "FileDescription" "GRIDLINK SSH 管理平台安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "安装"
  ; 升级：先停掉正在运行的后台（node.exe 被占用），再删除旧程序文件。
  ; 保留：config.json、known_hosts.json、logs（用户自己的数据）。
  IfFileExists "$INSTDIR\GridLinkStop.exe" 0 not_running
  ExecWait '"$INSTDIR\GridLinkStop.exe" /silent'
  Sleep 800
  not_running:
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\GRIDLINK"
  CreateShortcut "$DESKTOP\GRIDLINK.lnk" "$INSTDIR\GridLink.exe" "" "$INSTDIR\GridLink.ico" 0
  CreateShortcut "$SMPROGRAMS\GRIDLINK\GRIDLINK.lnk" "$INSTDIR\GridLink.exe" "" "$INSTDIR\GridLink.ico" 0
  CreateShortcut "$SMPROGRAMS\GRIDLINK\退出 GRIDLINK.lnk" "$INSTDIR\GridLinkStop.exe" "" "$INSTDIR\GridLink.ico" 0
  CreateShortcut "$SMPROGRAMS\GRIDLINK\卸载 GRIDLINK.lnk" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\GridLink" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "DisplayName" "GRIDLINK"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "DisplayIcon" "$INSTDIR\GridLink.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "Publisher" "GRIDLINK"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink" "NoRepair" 1
SectionEnd

Section "Uninstall"
  IfFileExists "$INSTDIR\GridLinkStop.exe" 0 after_stop
  ExecWait '"$INSTDIR\GridLinkStop.exe" /silent'
  Sleep 800
  after_stop:
  Delete "$DESKTOP\GRIDLINK.lnk"
  RMDir /r "$SMPROGRAMS\GRIDLINK"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\GridLink.exe"
  Delete "$INSTDIR\GridLinkStop.exe"
  Delete "$INSTDIR\GridLink.ico"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\service.lock"
  Delete "$INSTDIR\Uninstall.exe"
  ; 保留 config.json、known_hosts.json 和 logs，避免服务器清单和信任的指纹被悄悄删掉。
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "Software\GridLink"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GridLink"
SectionEnd
