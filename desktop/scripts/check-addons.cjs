/**
 * `npm run check:addons` —— 插件拓展的总检查，一条命令依次跑
 *   1. addon-smoke.electron.cjs 用本地引擎桩检查拓展装载、命令、视图、数据读取和换版体检。
 *   2. addon-engine-half.electron.cjs 用真实引擎检查启停拓展时工具和技能的登记与撤销。可单跑 `npm run check:addon-engine`。
 *   3. addon-engine-store.electron.cjs 从模拟商店安装拓展，检查版本限制、权限提示、工具与技能登记、停用和卸载。
 *      本段不调用工具，也不验证引擎重扫与宿主点名的先后顺序。Tangu 调用工具由真模型走查验证。
 *   4. addon-p4-shots.electron.cjs 检查稳定位置、命令接管与收回、深改换版与恢复。保留深改确认和接管选择，关闭四个开关并重启，验证原版计算和导出。
 *      单跑 `node scripts/addon-p4-shots.electron.cjs --flags=off-after-all --look=light --lang=zh --out=<目录>`。
 *      全新资料目录下的全关、全开检查分别用 --flags=off、--flags=all。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。2、3 要找引擎子进程(lib/engine-proc.cjs),只在 macOS 和 Windows 上跑;别的系统跳过并说一声。
 * 带了只给第 1 段的参数(--only / --nc / --baseline / --root / --keep)时只跑第 1 段。
 * 任何一段红了,整条命令就红(后面的段照样跑完,好一次看全)。
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { SUPPORTED } = require('./lib/engine-proc.cjs')

const args = process.argv.slice(2)
const smokeOnly = args.some((a) => /^--(only|nc|baseline|root|keep)(=|$)/.test(a))
const run = (file, extra = []) => {
  console.log(`\n=== ${file} ===`)
  return spawnSync(process.execPath, [path.join(__dirname, file), ...extra], { stdio: 'inherit' }).status === 0
}
const results = [['addon-smoke', run('addon-smoke.electron.cjs', args)]]
if (!smokeOnly) {
  if (!SUPPORTED) console.log('\nSKIP addon-engine-half / addon-engine-store: they can only find the engine child on macOS and Windows')
  else {
    results.push(['addon-engine-half', run('addon-engine-half.electron.cjs')])
    results.push(['addon-engine-store', run('addon-engine-store.electron.cjs')])
  }
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-p4-'))
  for (const mode of ['off', 'all', 'off-after-all']) {
    results.push(['addon-p4-' + mode, run('addon-p4-shots.electron.cjs', [
      '--flags=' + mode, '--look=light', '--lang=zh', '--out=' + path.join(shots, mode),
    ])])
  }
}
console.log(`\ncheck:addons  ${results.map(([n, ok]) => `${n} ${ok ? 'PASS' : 'FAIL'}`).join(' · ')}`)
process.exit(results.every(([, ok]) => ok) ? 0 : 1)
