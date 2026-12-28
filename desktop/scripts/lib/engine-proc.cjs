/**
 * 台架从 Node 这一侧找这次夹具起的引擎子进程:进程号、端口、本机令牌。addon-engine-half / addon-engine-store 共用。
 * macOS 读 `ps -E`,按 TANGU_HOME 认,重启过渡期取进程号最大的那个。
 * Windows 没有 ps -E:桌面主进程里预加载的 engine-spawn-observer.cjs 在拉起引擎时记下这三样(只记 TANGU_HOME 等于这次夹具的),
 * 这里取最后拉起、还没退出的那个(Windows 的进程号不递增,不能按大小比)。
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const WINDOWS = process.platform === 'win32'
const SUPPORTED = WINDOWS || process.platform === 'darwin'
const observeDir = (home) => path.join(path.dirname(path.dirname(home)), 'engine-observations')

/** 启动桌面时要多带的参数和环境变量(只有 Windows 有)。 */
function engineObserver(home) {
  if (!WINDOWS) return { args: [], env: {} }
  const dir = observeDir(home)
  fs.mkdirSync(dir, { recursive: true })
  return { args: ['-r', path.join(__dirname, 'engine-spawn-observer.cjs')], env: { FORSION_ENGINE_OBSERVATIONS: dir, FORSION_ENGINE_OBSERVE_HOME: home } }
}

function engineProc(home) {
  if (WINDOWS) return fromObserver(observeDir(home))
  if (!SUPPORTED) throw new Error('this check reads the engine child via `ps -E` (macOS) or the spawn observer (Windows)')
  const out = execFileSync('ps', ['-E', '-ww', '-axo', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 })
  // 桌面把 TANGU_HOME 解析成真实路径再交给引擎(macOS 的临时目录 /var → /private/var):两种写法都认
  const homes = [...new Set([home, fs.realpathSync(home)])]
  let best = null
  for (const line of out.split('\n')) {
    if (!line.includes('dist/standalone/main.js') || !homes.some((h) => ` ${line} `.includes(` TANGU_HOME=${h} `))) continue
    const pid = Number(line.trim().split(/\s+/)[0])
    const port = Number(/ --port[= ](\d+)/.exec(line)?.[1])
    const token = / TANGU_LOCAL_TOKEN=(\S+)/.exec(line)?.[1]
    if (pid && port && token && (!best || pid > best.pid)) best = { pid, port, token }
  }
  return best
}

function fromObserver(dir) {
  if (!fs.existsSync(dir)) return null
  let best = null
  for (const f of fs.readdirSync(dir)) {
    if (!/^engine-\d+\.json$/.test(f)) continue
    let r
    try { r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) } catch { continue }
    if (r.exited) continue
    try { process.kill(r.pid, 0) } catch { continue }
    if (!best || r.at > best.at || (r.at === best.at && r.seq > best.seq)) best = r
  }
  return best && { pid: best.pid, port: best.port, token: best.token }
}

module.exports = { engineProc, engineObserver, SUPPORTED }
