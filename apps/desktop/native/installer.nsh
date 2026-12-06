; Custom NSIS hooks for neko harness Windows fallback updates (--updated).
;
; When launched directly by the desktop updater with `--updated /D=<installDir>`
; (without `/S`), skip Install Mode, Directory, and Finish pages so the user
; sees only the native Windows progress bar and the new app launches automatically.
; Fresh manual installs (without `--updated`) keep the full assisted wizard.

!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${if} ${isUpdated}
      ${if} $hasPerMachineInstallation == "1"
      ${andIf} $hasPerUserInstallation == "0"
        StrCpy $isForceMachineInstall "1"
      ${else}
        StrCpy $isForceCurrentInstall "1"
      ${endif}
    ${endif}
  !endif
!macroend

!macro customFinishPage
  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endif}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInstall
  ${if} ${isUpdated}
    ${IfNot} ${Silent}
      SetAutoClose true
      HideWindow
      Call StartApp
    ${endif}
  ${endif}
!macroend
