; SnS PoS Windows installer (user edition and admin edition).
; Build command example:
;   makensis /DEDITION=user /DOUTFILE=..\dist\SnS-PoS-Setup-User.exe /DAPPVER=1.0.0.0 /DAPPVERSION=1.0.0 SnS-PoS.nsi

!ifndef EDITION
  !define EDITION "user"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\dist\SnS-PoS-Setup-User.exe"
!endif
!ifndef APPVER
  !define APPVER "1.0.0.0"
!endif
!ifndef APPVERSION
  !define APPVERSION "1.0.0"
!endif

!if "${EDITION}" == "admin"
  !define APPNAME "SnS PoS Admin"
  !define SHORTNAME "SnS PoS Admin"
  !define EDITIONLABEL "Admin"
  !define APPURL "https://sns-pos.obiz.workers.dev/admin"
  !define UNINSTKEY "SnSPoS-Admin"
!else
  !define APPNAME "SnS PoS"
  !define SHORTNAME "SnS PoS"
  !define EDITIONLABEL "User"
  !define APPURL "https://sns-pos.obiz.workers.dev/"
  !define UNINSTKEY "SnSPoS-User"
!endif

Unicode True
Name "${APPNAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\SnS PoS\${EDITIONLABEL}"
RequestExecutionLevel user
BrandingText "SnS PoS ${APPVERSION}"
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${APPVER}"
VIAddVersionKey /LANG=1033 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=1033 "CompanyName" "SnS PoS"
VIAddVersionKey /LANG=1033 "FileDescription" "${APPNAME} Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${APPVERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${APPVERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "SnS PoS"

!include "MUI2.nsh"

!define MUI_ICON "${NSISDIR}\Contrib\Graphics\Icons\modern-install.ico"
!define MUI_UNICON "${NSISDIR}\Contrib\Graphics\Icons\modern-uninstall.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to ${APPNAME}"
!define MUI_WELCOMEPAGE_TEXT "This will install ${APPNAME} ${APPVERSION} on your computer.$\r$\n$\r$\nClick Next to continue, or Cancel to stop."
!define MUI_FINISHPAGE_TITLE "Installation complete"
!define MUI_FINISHPAGE_TEXT "${APPNAME} is ready.$\r$\n$\r$\nUse the desktop shortcut to open ${APPNAME}."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchApp
!define MUI_FINISHPAGE_RUN_TEXT "Open ${APPNAME} now"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Function LaunchApp
  ${If} ${FileExists} "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
    Exec '"$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe" --app=${APPURL} --start-maximized'
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
    Exec '"$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe" --app=${APPURL} --start-maximized'
  ${Else}
    ExecShell "open" "${APPURL}"
  ${EndIf}
FunctionEnd

!macro MakeShortcut LINKPATH
  ${If} ${FileExists} "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe"
    CreateShortCut "${LINKPATH}" "$PROGRAMFILES64\Microsoft\Edge\Application\msedge.exe" "--app=${APPURL} --start-maximized" "" "" SW_SHOWNORMAL "" "${APPNAME}"
  ${ElseIf} ${FileExists} "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe"
    CreateShortCut "${LINKPATH}" "$PROGRAMFILES32\Microsoft\Edge\Application\msedge.exe" "--app=${APPURL} --start-maximized" "" "" SW_SHOWNORMAL "" "${APPNAME}"
  ${Else}
    CreateShortCut "${LINKPATH}" "$SYSDIR\rundll32.exe" "url.dll,FileProtocolHandler ${APPURL}" "" "" SW_SHOWNORMAL "" "${APPNAME}"
  ${EndIf}
!macroend

Section "Install"
  SetOutPath "$INSTDIR"
  WriteINIStr "$INSTDIR\config.ini" "SnS" "Edition" "${EDITION}"
  WriteINIStr "$INSTDIR\config.ini" "SnS" "URL" "${APPURL}"
  WriteINIStr "$INSTDIR\config.ini" "SnS" "Version" "${APPVERSION}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  !insertmacro MakeShortcut "$DESKTOP\${SHORTNAME}.lnk"
  !insertmacro MakeShortcut "$SMPROGRAMS\${SHORTNAME}.lnk"

  WriteRegStr HKCU "Software\SnS PoS\${EDITION}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "Publisher" "SnS PoS"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayIcon" "$SYSDIR\shell32.dll,220"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\${SHORTNAME}.lnk"
  Delete "$SMPROGRAMS\${SHORTNAME}.lnk"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$INSTDIR\config.ini"
  RMDir "$INSTDIR"
  RMDir "$LOCALAPPDATA\Programs\SnS PoS"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}"
  DeleteRegKey HKCU "Software\SnS PoS\${EDITION}"
  MessageBox MB_OK "${APPNAME} was removed. Your store data and backups are still safe and were not deleted."
SectionEnd
