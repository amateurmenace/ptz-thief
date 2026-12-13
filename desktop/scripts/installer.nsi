Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID zlib
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PTZThief"
!define MUI_ICON "..\assets\lookout\PTZ Thief.ico"
!define MUI_UNICON "..\assets\lookout\PTZ Thief.ico"
Name "PTZ Thief"
OutFile "..\dist\${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\PTZ Thief"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "PTZ Thief"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "PTZ Thief Setup"
VIAddVersionKey "LegalCopyright" "PTZ Thief contributors"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\.tmp\runtime-win32\LICENSE.txt"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\PTZ Thief.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "This edition requires 64-bit Windows 10 or newer."
    Abort
  ${EndIf}
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\PTZ Thief"
FunctionEnd

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "..\dist\PTZ Thief-win32-x64\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\PTZ Thief.lnk" "$INSTDIR\PTZ Thief.exe"
  WriteRegStr HKCU "${KEY}" "DisplayName" "PTZ Thief"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "Publisher" "PTZ Thief contributors"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\PTZ Thief.exe"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\PTZ Thief"
  Delete "$SMPROGRAMS\PTZ Thief.lnk"
  !include "..\.tmp\uninstall.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${KEY}"
SectionEnd
