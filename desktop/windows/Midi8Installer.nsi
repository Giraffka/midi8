Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

!ifndef PRODUCT_VERSION
!error "Provide PRODUCT_VERSION, PLUGIN_DIR and OUTPUT_FILE."
!endif
!ifndef PLUGIN_DIR
!error "PLUGIN_DIR must point to the staged Windows midi8.vst3 bundle."
!endif
!if ! /FileExists "${PLUGIN_DIR}/Contents/x86_64-win/midi8.vst3"
!error "The x64 plug-in binary is missing."
!endif

Name "midi8 ${PRODUCT_VERSION} — VST3 x64"
OutFile "${OUTPUT_FILE}"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
ShowInstDetails show
VIProductVersion "${PRODUCT_VERSION}.0"
VIAddVersionKey "FileDescription" "Установка midi8 VST3 для Windows x64"
VIAddVersionKey "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey "ProductName" "midi8"
VIAddVersionKey "LegalCopyright" "Giraffka"

!define MUI_WELCOMEPAGE_TITLE "Установка midi8"
!define MUI_WELCOMEPAGE_TEXT "Сохраните проект и закройте Cubase или LUNA. Установщик добавит midi8 в общую папку инструментов VST3 для 64-битной Windows."
!define MUI_FINISHPAGE_TITLE "midi8 установлен"
!define MUI_FINISHPAGE_TEXT "Откройте Cubase, добавьте инструментальную дорожку и выберите midi8 от Giraffka. В Cubase 16 список инструментов доступен в Edit → Settings → Plug-ins → Instruments."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "Russian"

Var stage
Var incoming
Var identical
Var expectedFile
Var existingFile
Var savedPrevious
Var errorText
Var mutex

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP|MB_OK "Для midi8 нужна 64-битная Windows." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\Giraffka.midi8.VST3.Setup") p.r0 ?e'
  Pop $1
  StrCpy $mutex $0
  ${If} $0 == 0
  ${OrIf} $1 == 183
    MessageBox MB_ICONSTOP|MB_OK "Не удалось начать установку. Если другой установщик midi8 открыт, закройте его." /SD IDOK
    SetErrorLevel 3
    Quit
  ${EndIf}
  StrCpy $INSTDIR "$COMMONFILES64\VST3\midi8.vst3"
FunctionEnd

; Locate supplies $R9, an absolute file name from the new payload. Skip
; replacement when every file already matches, including manual ZIP installs.
Function CompareFile
  StrLen $0 $incoming
  StrCpy $1 $R9 "" $0
  StrCpy $expectedFile $R9
  StrCpy $existingFile "$INSTDIR$1"
  Call CompareBytes
  ${If} $identical == 0
    Push "StopLocate"
  ${Else}
    Push ""
  ${EndIf}
FunctionEnd

Function CompareBytes
  StrCpy $0 $expectedFile
  StrCpy $1 $existingFile
  System::Call 'msvcrt::_wfopen(w r0, w "rb") p.r0'
  System::Call 'msvcrt::_wfopen(w r1, w "rb") p.r1'
  ${If} $0 == 0
  ${OrIf} $1 == 0
    StrCpy $identical 0
  ${Else}
    System::Alloc 32768
    Pop $2
    System::Alloc 32768
    Pop $3
    ${If} $2 == 0
    ${OrIf} $3 == 0
      StrCpy $identical 0
    ${Else}
      compare:
      System::Call 'msvcrt::fread(p r2, p 1, p 32768, p r0) p.r4'
      System::Call 'msvcrt::fread(p r3, p 1, p 32768, p r1) p.r5'
      ${If} $4 == $5
        ${If} $4 == 0
          System::Call 'msvcrt::feof(p r0) i.r4'
          System::Call 'msvcrt::feof(p r1) i.r5'
          ${If} $4 != 0
          ${AndIf} $5 != 0
            Goto compared
          ${EndIf}
        ${Else}
          System::Call 'msvcrt::memcmp(p r2, p r3, p r4) i.r5'
          ${If} $5 == 0
            Goto compare
          ${EndIf}
        ${EndIf}
      ${EndIf}
      StrCpy $identical 0
    ${EndIf}
    compared:
    System::Free $2
    System::Free $3
  ${EndIf}
  ${If} $0 != 0
    System::Call 'msvcrt::fclose(p r0)'
  ${EndIf}
  ${If} $1 != 0
    System::Call 'msvcrt::fclose(p r1)'
  ${EndIf}
FunctionEnd

Section "midi8"
  StrCpy $errorText "Не удалось подготовить файлы midi8. Проверьте свободное место и доступ к общей папке VST3."
  ClearErrors
  CreateDirectory "$COMMONFILES64\VST3"
  CreateDirectory "$COMMONFILES64\Giraffka\midi8"
  IfErrors fail
  ; Staging and backups are on the destination volume, outside the DAW scan path.
  GetTempFileName $stage "$COMMONFILES64\Giraffka\midi8"
  IfErrors fail
  Delete "$stage"
  IfErrors fail
  CreateDirectory "$stage\incoming"
  IfErrors fail
  StrCpy $incoming "$stage\incoming"
  SetOutPath "$incoming"
  File /r "${PLUGIN_DIR}/*"
  IfErrors fail
  SetOutPath "$COMMONFILES64\Giraffka\midi8"
  IfFileExists "$INSTDIR\*.*" existing 0
  IfFileExists "$INSTDIR" bareModule commit
  existing:
  IfFileExists "$INSTDIR\Contents\Resources\moduleinfo.json" normal 0
  StrCpy $existingFile "$INSTDIR\midi8.vst3\Contents\x86_64-win\midi8.vst3"
  Goto verifyMisplacedModule
  bareModule:
  StrCpy $existingFile "$INSTDIR"
  verifyMisplacedModule:
  StrCpy $expectedFile "$incoming\Contents\x86_64-win\midi8.vst3"
  StrCpy $identical 1
  Call CompareBytes
  ${If} $identical == 0
    Goto unexpected
  ${EndIf}
  Goto backup
  normal:
  StrCpy $identical 1
  ${Locate} "$incoming" "/L=F /G=1" "CompareFile"
  IfErrors fail
  ${If} $identical == 1
    RMDir /r "$incoming"
    RMDir "$stage"
    Goto done
  ${EndIf}
  backup:
  StrCpy $errorText "Закройте музыкальную программу и запустите установщик ещё раз. Прежняя версия находится в $INSTDIR."
  ClearErrors
  Rename "$INSTDIR" "$stage\previous"
  IfErrors fail
  StrCpy $savedPrevious 1
  commit:
  ClearErrors
  Rename "$incoming" "$INSTDIR"
  IfErrors rollback
  StrCmp $savedPrevious 1 0 cleanup
  DetailPrint "Резервная копия предыдущей установки: $stage\previous"
  Goto done
  cleanup:
  RMDir "$stage"
  Goto done
  unexpected:
  StrCpy $errorText "По адресу $INSTDIR уже есть файл или папка с неизвестным содержимым. Переместите её вручную и повторите установку."
  Goto fail
  rollback:
  StrCpy $errorText "Не удалось поместить midi8 в $INSTDIR. Закройте музыкальную программу и повторите установку."
  StrCmp $savedPrevious 1 0 fail
  ClearErrors
  Rename "$stage\previous" "$INSTDIR"
  IfErrors 0 fail
  StrCpy $errorText "Не удалось восстановить прежнее расположение плагина. Копия сохранена в $stage\previous."
  fail:
  ; Only the new, installer-created payload is ever removed.
  ${If} $incoming != ""
    SetOutPath "$COMMONFILES64\Giraffka\midi8"
    RMDir /r "$incoming"
    RMDir "$stage"
  ${EndIf}
  DetailPrint "$errorText"
  MessageBox MB_ICONSTOP|MB_OK "$errorText" /SD IDOK
  SetErrorLevel 4
  Abort
  done:
  DetailPrint "midi8 установлен в $INSTDIR."
  SetErrorLevel 0
SectionEnd
