; SnS Pos Printer Helper - one-file Windows installer (offline, uninstallable).
;
; Build steps (Windows or Linux with NSIS 3):
;   cd agent/helper
;   CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -H=windowsgui" -o SnS-Print-Helper.exe .
;   makensis installer.nsi
;
; The installer copies SnS-Print-Helper.exe to %LOCALAPPDATA%\SnSPrintHelper,
; adds a logon start entry for the current user, registers an entry in Windows
; Settings > Apps, starts the helper, and shows a short setup guide.
; No admin rights are needed. The helper creates config.json with a random
; pairing token on first start; updates keep the existing config.

Unicode True
!include "MUI2.nsh"
!include "nsDialogs.nsh"

!define APPNAME "SnS Pos Printer Helper"
!define APPVERSION "1.2.0"
!define APPURL "https://sns-pos.obiz.workers.dev"
!define EXENAME "SnS-Print-Helper.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SnSPrintHelper"

Name "${APPNAME}"
OutFile "SnS-Print-Helper-Setup.exe"
InstallDir "$LOCALAPPDATA\SnSPrintHelper"
InstallDirRegKey HKCU "${UNINSTKEY}" "InstallLocation"
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUninstDetails nevershow

!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TITLE "SnS Pos - Printer Helper"
!define MUI_WELCOMEPAGE_TEXT "This installs the small helper that lets SnS Pos send receipts to Wi-Fi and Ethernet receipt printers.$\r$\n$\r$\nThe helper works offline. It needs no other software.$\r$\n$\r$\nIt runs quietly in the background and starts with Windows.$\r$\n$\r$\nPress Next to continue."
!insertmacro MUI_PAGE_WELCOME

Page custom GuidePage
!insertmacro MUI_PAGE_INSTFILES

!define MUI_FINISHPAGE_TITLE "Printer Helper is ready"
!define MUI_FINISHPAGE_TEXT "The helper is installed and running.$\r$\n$\r$\nIn SnS Pos: open Settings > Devices & Printers, press Connect network printer, then press Connect. The helper pairs by itself.$\r$\n$\r$\nYou can remove the helper any time from Windows Settings > Apps."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open SnS Pos in my browser"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenApp
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function GuidePage
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 112u "How to connect a network printer$\r$\n$\r$\n1. Keep this computer and the printer on the same Wi-Fi or wired network.$\r$\n2. In SnS Pos, open Settings > Devices & Printers.$\r$\n3. Press Connect network printer, then press Connect. SnS Pos pairs with the helper by itself.$\r$\n4. Add the printer address (for example 192.168.1.50, port 9100) and print a test receipt.$\r$\n$\r$\nThe helper starts with Windows and prints only for your SnS Pos store.$\r$\nPress Install to finish."
  Pop $1
  nsDialogs::Show
FunctionEnd

Function OpenApp
  ExecShell "open" "${APPURL}"
FunctionEnd

Section "Install"
  nsExec::Exec 'taskkill /F /IM "${EXENAME}"'
  Pop $0
  Sleep 500
  SetOutPath "$INSTDIR"
  File "/oname=${EXENAME}" "SnS-Print-Helper.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SnS Print Helper" '"$INSTDIR\${EXENAME}"'
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "SnS POS"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
  Exec '"$INSTDIR\${EXENAME}"'
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM "${EXENAME}"'
  Pop $0
  Sleep 800
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "SnS Print Helper"
  DeleteRegKey HKCU "${UNINSTKEY}"
SectionEnd
