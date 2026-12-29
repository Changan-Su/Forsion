// The add-on smoke test reuses one temporary profile across four Electron launches.
// Publish a step only after its desktop has closed, including the last uninstall.
async function runAdapterStep(name, start, ready, check, log = console.log, platform = process.platform) {
  const prefix = `[adapters] ${name}`
  const bounded = async (phase, ms, action) => {
    log(`${prefix} ${phase}`)
    let timer
    try {
      const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AdapterTimeout(`${prefix} ${phase} timed out after ${ms} ms`)), ms)
      })
      return await Promise.race([action(), limit])
    } catch (error) {
      if (error instanceof AdapterTimeout) throw error
      throw new Error(failedPhase(prefix, phase, error))
    } finally {
      clearTimeout(timer)
    }
  }

  // Playwright bounds electron.launch itself. Own the handle before waiting for the workspace.
  log(`${prefix} launch`)
  let app
  try {
    app = await start()
  } catch (error) {
    throw new AdapterStepFailure([failedPhase(prefix, 'launch', error)], false)
  }
  const failures = []
  let result
  try {
    const windows = await bounded('workspace', 300_000, () => ready(app))
    result = await bounded('checks', 600_000, () => check(windows))
  } catch (error) {
    failures.push(error.message)
  }

  let closing
  try {
    await bounded('close', 120_000, () => {
      closing = Promise.resolve().then(() => app.close())
      return closing
    })
  } catch (error) {
    // On Windows Playwright's child is the command shell. Its exit cannot confirm Electron has closed.
    const exited = platform === 'win32'
      ? error instanceof AdapterTimeout && await bounded('confirm close', 5_000, () => closing).then(() => true, () => false)
      : await confirmExit(app)
    failures.push(`${error.message}, process ${exited ? 'exited' : 'exit unconfirmed'}`)
    throw new AdapterStepFailure(failures, exited)
  }
  log(`${prefix} closed`)
  if (failures.length) throw new AdapterStepFailure(failures, true)
  return result
}

class AdapterTimeout extends Error {}

class AdapterStepFailure extends Error {
  constructor(failures, exitConfirmed) {
    super(failures.join('\n'))
    this.exitConfirmed = exitConfirmed
  }
}

function failedPhase(prefix, phase, error) {
  const code = error?.code
  const known = ['EPIPE', 'EBUSY', 'ECONNRESET', 'ETIMEDOUT', 'EACCES', 'EPERM', 'ENOENT'].includes(code)
  return `${prefix} ${phase} failed${known ? ' (' + code + ')' : ''}`
}

// A quit helper can hold a pipe after Electron has exited.
async function confirmExit(app) {
  let child
  try { child = app.process() } catch { return false }
  if (!child) return false
  if (child.exitCode != null || child.signalCode != null) return true
  return new Promise(resolve => {
    const finish = exited => {
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      resolve(exited)
    }
    const onExit = () => finish(true)
    const timer = setTimeout(() => finish(false), 5_000)
    child.once('exit', onExit)
    try { child.kill('SIGKILL') } catch { /* a pending exit can still arrive */ }
  })
}

module.exports = { runAdapterStep, AdapterStepFailure }
