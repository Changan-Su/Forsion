; Avoid launching multiple PowerShell hosts just to discover that the app has
; already exited. Leave builder in charge of every busy or uncertain case.
!macro checkWindowsUpdateProcesses
  !ifmacrondef customCheckAppRunning
  ${if} ${isUpdated}
  ${andIfNot} ${UAC_IsAdmin}
  ${andIf} $installMode == "CurrentUser"
    ${GetParent} "$INSTDIR" $R1
    ${if} $R1 == "$LOCALAPPDATA\Programs"
      ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
      ${if} $R1 == "$INSTDIR"
        File "/oname=$PLUGINSDIR\payload-update.exe" "${FORSION_DELTA_HELPER}"
        nsExec::Exec /TIMEOUT=2000 '"$PLUGINSDIR\payload-update.exe" --idle "$INSTDIR" "${APP_EXECUTABLE_FILENAME}"'
        Pop $R1
        StrCmp $R1 "0" forsion_no_processes
      ${endif}
    ${endif}
  ${endif}
  !endif
  !insertmacro CHECK_APP_RUNNING
  forsion_no_processes:
!macroend

; Called after builder has stopped the app and resolved shortcut ownership.
; Only installers with the same uninstallation/registration contract can reuse files.
!macro tryWindowsPayloadUpdate
  ${ifNot} ${isUpdated}
    Goto forsion_full_install
  ${endif}
  ${if} ${isDeleteAppData}
    Goto forsion_full_install
  ${endif}
  ${if} ${UAC_IsAdmin}
    Goto forsion_full_install
  ${endif}
  StrCmp $installMode "CurrentUser" 0 forsion_full_install
  StrCmp $keepShortcuts "true" 0 forsion_full_install
  ${GetParent} "$INSTDIR" $R1
  StrCmp $R1 "$LOCALAPPDATA\Programs" 0 forsion_full_install
  ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCmp $R1 "$INSTDIR" 0 forsion_full_install
  ReadRegStr $R1 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
  StrCmp $R1 '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser' 0 forsion_full_install
  ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" ForsionPayloadLayout
  StrCmp $R1 "1" forsion_apply_payload
  ; These stock Forsion releases use the same shortcuts, associations and data policy.
  !if "${APP_ID}" == "com.forsion.tangu-desktop2"
    StrCmp $R1 "" 0 forsion_full_install
    ReadRegStr $R1 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    StrCmp $R1 "2.14.5" forsion_apply_payload
    StrCmp $R1 "2.14.6" forsion_apply_payload
  !endif
  Goto forsion_full_install

  forsion_apply_payload:
  File "/oname=$PLUGINSDIR\payload-update.exe" "${FORSION_DELTA_HELPER}"
  File "/oname=$PLUGINSDIR\payload-uninstall.exe" "${UNINSTALLER_OUT_FILE}"
  File "/oname=$PLUGINSDIR\7za.exe" "${FORSION_DELTA_TOOLS}\7za.exe"
  File "/oname=$PLUGINSDIR\7zip-license.txt" "${FORSION_DELTA_TOOLS}\LICENSE.txt"
  File "/oname=$PLUGINSDIR\7zip-copying.txt" "${FORSION_DELTA_TOOLS}\COPYING"
  File "/oname=$PLUGINSDIR\payload-index.txt" "${FORSION_DELTA_INDEX}"
  CreateDirectory "$PLUGINSDIR\delta-files"
  nsExec::ExecToLog '"$PLUGINSDIR\payload-update.exe" "$EXEPATH" "$INSTDIR" "$PLUGINSDIR\delta-files" "${UNINSTALL_FILENAME}" "$PLUGINSDIR\payload-index.txt"'
  Pop $R1
  ; A helper interrupted after commit still leaves a complete new installation.
  IfFileExists "$PLUGINSDIR\delta-files\committed" 0 forsion_delta_failed
  StrCpy $forsionPayloadApplied "1"
  Goto forsion_install_metadata

  forsion_delta_failed:
  RMDir /r "$PLUGINSDIR\delta-files"
  forsion_full_install:
  ClearErrors
!macroend
