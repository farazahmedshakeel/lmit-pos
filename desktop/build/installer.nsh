; SnS PoS installer hooks.
; Business data lives in ProgramData\SnS PoS and is never removed by an update
; or by uninstall. The local database and folders are created automatically on
; first launch, and a damaged database is repaired from the newest local backup.

!macro customInstall
  ; Keep the shared business data folder for every Windows user on this computer.
  ReadEnvStr $0 "PROGRAMDATA"
  CreateDirectory "$0\SnS PoS"
  CreateDirectory "$0\SnS PoS\backups"
  CreateDirectory "$0\SnS PoS\database"
!macroend

!macro customUnInstall
  ; Business data stays unless the owner deletes it in Settings > Backup.
!macroend
