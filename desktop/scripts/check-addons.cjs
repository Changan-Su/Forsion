/**
 * `npm run check:addons` —— 插件拓展的总检查，一条命令依次跑
 *   1. addon-smoke.electron.cjs     界面那一半(第 1–3 期,假引擎)
 *   2. addon-engine-half.electron.cjs 引擎那一半(工具和技能跟着拓展状态起停,真引擎;也可单跑 `npm run check:addon-engine`)
 *   3. addon-engine-store.electron.cjs 从商店装带工具的拓展(假商店 + 真引擎):装上后工具和技能登记进引擎、关掉撤下、卸载没了、开关关着拒
 *      (只查登记,不真调工具;Tangu 真调一次在电脑操作走查里做。也不验证「先重扫再点名」的先后)
 *   4. addon-p4-shots.electron.cjs 全关和全开各查一次稳定位置、命令接管与收回、深改换版与恢复。
 *      单跑 `node scripts/addon-p4-shots.electron.cjs --flags=all --look=light --lang=zh --out=<目录>`，全关换成 --flags=off。
 * 先构建两边:`(cd ../tangu-agent && npm run build) && npm run build`。2、3 读引擎子进程用 `ps -E`,只在 macOS 上跑;别的系统跳过并说一声。
 * 带了只给第 1 段的参数(--only / --nc / --baseline / --root / --keep)时只跑第 1 段,和以前的用法一样。
 * 任何一段红了,整条命令就红(后面的段照样跑完,好一次看全)。
 */
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const args = process.argv.slice(2)
const smokeOnly = args.some((a) => /^--(only|nc|baseline|root|keep)(=|$)/.test(a))
const run = (file, extra = []) => {
  console.log(`\n=== ${file} ===`)
  return spawnSync(process.execPath, [path.join(__dirname, file), ...extra], { stdio: 'inherit' }).status === 0
}
const results = [['addon-smoke', run('addon-smoke.electron.cjs', args)]]
if (!smokeOnly) {
  if (process.platform !== 'darwin') console.log('\nSKIP addon-engine-half / addon-engine-store: they read the engine child via `ps -E` (macOS only)')
  else {
    results.push(['addon-engine-half', run('addon-engine-half.electron.cjs')])
    results.push(['addon-engine-store', run('addon-engine-store.electron.cjs')])
  }
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-addon-p4-'))
  for (const mode of ['off', 'all']) {
    results.push(['addon-p4-' + mode, run('addon-p4-shots.electron.cjs', [
      '--flags=' + mode, '--look=light', '--lang=zh', '--out=' + path.join(shots, mode),
    ])])
  }
}
console.log(`\ncheck:addons  ${results.map(([n, ok]) => `${n} ${ok ? 'PASS' : 'FAIL'}`).join(' · ')}`)
process.exit(results.every(([, ok]) => ok) ? 0 : 1)
