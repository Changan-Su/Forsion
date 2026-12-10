const { readFileSync, writeFileSync, mkdtempSync } = require('node:fs');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');

// Keep upstream extraction, retries, uninstallation and rollback intact. Only
// promote an already extracted tree when the destination is empty and belongs
// to the current user's Programs directory. Never move Temp ACLs into Program
// Files or a custom/shared destination. Rename cannot cross volumes; on any
// failure the original copy path remains available with its source intact.
const promotion = String.raw`
  @{if} $installMode == "CurrentUser"
    @{GetParent} "$R0" $R2
    @{if} $R2 == "$LOCALAPPDATA\Programs"
      SetOutPath "$PLUGINSDIR"
      ClearErrors
      RMDir "$R0"
      IfErrors forsion_copy_payload
      ClearErrors
      Rename "$PLUGINSDIR\7z-out" "$R0"
      IfErrors forsion_copy_payload
      SetOutPath "$R0"
      Goto DoneExtract7za
    @{endif}
  @{endif}
  forsion_copy_payload:
  SetOutPath "$R0"
  ClearErrors
`.replaceAll('@{', '${');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`Unsupported NSIS template: ${before}`);
  return source.replace(before, after);
}

function createWindowsInstallerIncludes() {
  const templates = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates/nsis');
  const output = mkdtempSync(join(tmpdir(), 'forsion-nsis-'));
  const read = file => readFileSync(join(templates, file), 'utf8').replace(/\r\n/g, '\n');
  const extractor = replaceOnce(read('include/extractAppPackage.nsh'), '  # Retry counter', promotion + '\n  # Retry counter');
  if (process.platform === 'win32' && process.arch === 'x64' && !process.env.ELECTRON_BUILDER_7ZIP_PATH) {
    const { nsisEscapeString } = require('app-builder-lib/out/targets/nsis/nsisScriptGenerator.js');
    const quote = file => '"' + nsisEscapeString(file) + '"';
    const helper = join(output, 'payload-update.exe');
    const index = join(output, 'payload-index.txt');
    const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
    const setup = [
      '!ifdef APP_64 & COMPRESS',
      '!ifndef APP_32 & APP_ARM64 & APP_BUILD_DIR & APP_PACKAGE_URL & ZIP_COMPRESSION & UNINSTALLER_ICON',
      '!ifmacrondef customFiles_x64',
      '!define FORSION_DELTA_HELPER ' + quote(helper),
      '!define FORSION_DELTA_INDEX ' + quote(index),
      '!define FORSION_DELTA_TOOLS ' + quote(output),
      "!system '" + quote(compiler) + ' /nologo /optimize+ /platform:x64 /out:' + quote(helper) + ' ' + quote(join(__dirname, '../native/WindowsPayloadUpdate.cs')) + "' = 0",
      "!system '" + quote(process.execPath) + ' ' + quote(join(__dirname, 'windows-payload-index.cjs')) + ' "${APP_64}" ' + quote(index) + "' = 0",
      'Var /GLOBAL forsionPayloadApplied',
      '!include ' + quote(join(__dirname, 'windows-payload-update.nsh')),
      '!endif', '!endif', '!endif', '',
    ].join('\n');
    let section = setup + read('installSection.nsh');
    section = section.replaceAll('!insertmacro CHECK_APP_RUNNING', [
      '!ifdef FORSION_DELTA_HELPER', '!insertmacro checkWindowsUpdateProcesses',
      '!else', '!insertmacro CHECK_APP_RUNNING', '!endif',
    ].join('\n'));
    section = replaceOnce(section, '!insertmacro uninstallOldVersion SHELL_CONTEXT', [
      '!ifdef FORSION_DELTA_HELPER', '!insertmacro tryWindowsPayloadUpdate', '!endif',
      '!insertmacro uninstallOldVersion SHELL_CONTEXT',
    ].join('\n'));
    section = replaceOnce(section, 'SetOutPath $INSTDIR', [
      '!ifdef FORSION_DELTA_HELPER', 'forsion_install_metadata:', '!endif', 'SetOutPath $INSTDIR',
    ].join('\n'));
    section = replaceOnce(section, '!insertmacro registryAddInstallInfo', [
      '!insertmacro registryAddInstallInfo', '!ifdef FORSION_DELTA_HELPER',
      'WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" ForsionPayloadLayout "1"', '!endif',
    ].join('\n'));
    writeFileSync(join(output, 'installSection.nsh'), section);
    // Preserve builder's differential-download cache and all registration work.
    // The transaction already installed the signed uninstaller and payload.
    let installer = read('include/installer.nsh');
    for (const [instruction, done] of [
      ['!insertmacro extractEmbeddedAppPackage', 'forsion_payload_done'],
      ['File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"', 'forsion_uninstaller_done'],
    ]) {
      installer = replaceOnce(installer, instruction, [
        '!ifdef FORSION_DELTA_HELPER', '  StrCmp $forsionPayloadApplied "1" ' + done, '!endif',
        instruction, '!ifdef FORSION_DELTA_HELPER', done + ':', '!endif',
      ].join('\n'));
    }
    writeFileSync(join(output, 'installer.nsh'), installer);
  }
  writeFileSync(join(output, 'extractAppPackage.nsh'), extractor);
  return output;
}

module.exports = { createWindowsInstallerIncludes, replaceOnce };
