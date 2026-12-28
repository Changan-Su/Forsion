const { writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { nsisEscapeString } = require('app-builder-lib/out/targets/nsis/nsisScriptGenerator.js')

function sharedAssociationsFor(productId) {
  if (!/^[a-z][a-z0-9-]*$/.test(productId)) throw new Error('Invalid file-association product id')
  return [
    { ext: 'pdf', name: `Forsion.${productId}.pdf`, description: 'PDF document', role: 'Viewer', rank: 'Alternate', mimeType: 'application/pdf' },
    { ext: ['md', 'markdown'], name: `Forsion.${productId}.markdown`, description: 'Markdown document', role: 'Editor', rank: 'Default', mimeType: 'text/markdown' },
  ]
}

// mac / Windows only: Linux .desktop MimeType has no rank, so listing Office types there could make
// Forsion the fallback default on desktops without an Office handler.
function officeAssociationsFor(productId) {
  if (!/^[a-z][a-z0-9-]*$/.test(productId)) throw new Error('Invalid file-association product id')
  return [
    // Office: read-only preview through plugins that claim these extensions. Viewer + Alternate on mac,
    // OpenWithProgids only on Windows (rank !== 'Default'), so the user's Word / Excel / PowerPoint stay default.
    // Macro-enabled variants (.docm/.xlsm/.pptm) and .csv are intentionally not registered.
    { ext: 'docx', name: `Forsion.${productId}.docx`, description: 'Word document', role: 'Viewer', rank: 'Alternate', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
    { ext: 'xlsx', name: `Forsion.${productId}.xlsx`, description: 'Excel workbook', role: 'Viewer', rank: 'Alternate', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    { ext: 'pptx', name: `Forsion.${productId}.pptx`, description: 'PowerPoint presentation', role: 'Viewer', rank: 'Alternate', mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  ]
}

// Full table (mac + Windows): Windows registry entries and uninstall cleanup are generated from this.
function fileAssociationsFor(productId) {
  return [...sharedAssociationsFor(productId), ...officeAssociationsFor(productId)]
}

// electron-builder's stock Windows macro leaves the executable unquoted and
// claims every extension's default regardless of rank. Generate its replacement
// from the same association table used by macOS and the product configuration.
function createNsisInclude(productId, outputDirectory = __dirname) {
  const associations = fileAssociationsFor(productId)
  const entries = associations.flatMap(item => (Array.isArray(item.ext) ? item.ext : [item.ext]).map(ext => ({ ...item, ext })))
  const ownClasses = [...new Set(entries.map(item => item.name))]
  const quote = value => `"${nsisEscapeString(String(value))}"`
  const include = file => `!include ${quote(resolve(file))}`
  const registryFile = join(outputDirectory, `.associations-${productId}-${process.pid}.generated.nsh`)
  const wrapper = join(outputDirectory, `.installer-${productId}-${process.pid}.generated.nsh`)
  writeFileSync(registryFile, [
    '!ifmacrodef registerFileAssociations',
    '!macroundef registerFileAssociations',
    '!macro registerFileAssociations',
    ...entries.map(item => `!insertmacro ForsionAssociate ${quote(item.ext)} ${quote(item.name)} ${quote(item.description)} ${quote(item.rank === 'Default' ? '1' : '0')}`),
    '!macroend', '!endif',
    '!ifmacrodef unregisterFileAssociations',
    '!macroundef unregisterFileAssociations',
    '!macro unregisterFileAssociations',
    // Run at the actual unregistration point after successful payload removal,
    // including --updated. A replacement installer restores its own defaults.
    ...entries.flatMap(item => ownClasses.map(name => `!insertmacro ForsionClearOwnedDefault ${quote(item.ext)} ${quote(name)}`)),
    ...entries.map(item => `!insertmacro APP_UNASSOCIATE ${quote(item.ext)} ${quote(item.name)}`),
    '!macroend', '!endif', '',
  ].join('\n'))
  writeFileSync(wrapper, [
    include(join(__dirname, 'installer.nsh')),
    '!macro customHeader', include(registryFile),
    // Use the stock script so builder still generates and signs its uninstaller.
    // NSIS resolves the one overridden include from its working directory.
    `!addincludedir ${quote(resolve(require.resolve('app-builder-lib/package.json'), '..', 'templates/nsis'))}`,
    `!cd ${quote(require('./windows-installer.cjs').createWindowsInstallerIncludes())}`,
    '!macroend', '',
  ].join('\n'))
  return wrapper
}
module.exports = { fileAssociationsFor, sharedAssociationsFor, officeAssociationsFor, createNsisInclude }
