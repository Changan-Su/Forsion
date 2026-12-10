const test = require('node:test')
const assert = require('node:assert/strict')
const {prepareWritableImage, takePendingImage} = require('../build/notarize-update-zip.cjs')

function packager(resourceList = []) {
  return {resourceList, buildResourcesDir: '/assets', debugLogger: {add() {}}, getResource: async name => '/assets/' + name}
}
test('writable staging is consumed once and restores the original target configuration', async () => {
  const options = {format: 'ULFO', shrink: true, contents: [{type: 'link', path: '/Applications'}]}
  const target = {options}
  const finish = async () => {}
  assert.equal(await prepareWritableImage(target, packager(), finish), true)
  assert.deepEqual(target.options, {...options, format: 'UDRW', shrink: false})
  assert.equal(takePendingImage(target), finish)
  assert.equal(target.options, options)
  assert.equal(takePendingImage(target), null)
})
test('signed, licensed, and other image formats stay with the stock target', async () => {
  for (const [options, files] of [
    [{format: 'ULFO', sign: true}, []],
    [{format: 'ULFO', license: 'terms.rtf'}, []],
    [{format: 'ULFO'}, ['eula_en.txt']],
    [{format: 'UDRW'}, []],
    [{format: 'UDZO'}, []],
  ]) {
    const target = {options}
    assert.equal(await prepareWritableImage(target, packager(files), () => {}), false)
    assert.equal(target.options, options)
    assert.equal(takePendingImage(target), null)
  }
  assert.equal(await prepareWritableImage(undefined, packager(), () => {}), false)
})
