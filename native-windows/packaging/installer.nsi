Unicode True
!include "MUI2.nsh"

!define APPNAME "SnS PoS Native"
!define COMPANY "SnS PoS"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SnSPosNative"

Name "${APPNAME}"
OutFile "..\dist\SnS-PoS-Native-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\SnS PoS Native"
InstallDirRegKey HKCU "Software\SnS PoS Native" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "..\..\desktop\build\icon.ico"
!define MUI_UNICON "..\..\desktop\build\icon.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\SnSPos.Native.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start SnS PoS"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Arabic"

Section "Install"
  SetOutPath "$INSTDIR"
  File /r "..\publish\*"
  CreateShortCut "$DESKTOP\SnS PoS Native.lnk" "$INSTDIR\SnSPos.Native.exe"
  CreateShortCut "$SMPROGRAMS\SnS PoS Native.lnk" "$INSTDIR\SnSPos.Native.exe"
  CreateShortCut "$SMPROGRAMS\SnS PoS Native (Test).lnk" "$INSTDIR\SnSPos.Native.exe" "--test"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\SnS PoS Native" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "1.0.0"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "${COMPANY}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\SnSPos.Native.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\Uninstall.exe$\""
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\SnS PoS Native.lnk"
  Delete "$SMPROGRAMS\SnS PoS Native.lnk"
  Delete "$SMPROGRAMS\SnS PoS Native (Test).lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\SnS PoS Native"
SectionEnd
