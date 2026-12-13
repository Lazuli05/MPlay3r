Unicode true
!define PRODUCT "MPlay3r Tagger"
!define EXE "MPlay3r-Tagger.exe"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\MPlay3rTagger"
Name "${PRODUCT}"
OutFile "dist\MPlay3r-Tagger-${VERSION}-installer.exe"
InstallDir "$LOCALAPPDATA\Programs\${PRODUCT}"
RequestExecutionLevel user
Icon "build\icon.ico"
UninstallIcon "build\icon.ico"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "${PRODUCT} Installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "MPlay3r"
SetCompress off
AutoCloseWindow true
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  AllowSkipFiles off
  File "/oname=${EXE}" "dist\MPlay3r-Tagger-${VERSION}-portable.exe"
  File "/oname=tagger-mp3.ico" "build\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\tagger-mp3.ico"
  CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\tagger-mp3.ico"
  WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "MPlay3r"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  IfSilent +2
  Exec '"$INSTDIR\${EXE}"'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  ClearErrors
  Delete "$INSTDIR\${EXE}"
  IfErrors 0 +3
  MessageBox MB_OK "Close ${PRODUCT} and try again." /SD IDOK
  Abort
  Delete "$SMPROGRAMS\${PRODUCT}.lnk"
  Delete "$DESKTOP\${PRODUCT}.lnk"
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\tagger-mp3.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
