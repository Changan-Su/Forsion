// 探针宿主(拿 Electron.app 改名,不碰真 Forsion 数据):写只读快照到三条通道、调 widget-reload、记 open-url。
const { app } = require('electron')
const fs = require('fs'), path = require('path'), os = require('os'), { execFile } = require('child_process')
const cfg = require('./probe.json') // { extId, group, scheme }
const LOG = path.join(os.homedir(), 'Library/Logs/ForsionWidgetProbe.log')
const log = (...a) => fs.appendFileSync(LOG, `${new Date().toISOString()} [${cfg.arm}] ${a.join(' ')}\n`)
app.on('open-url', (e, url) => { e.preventDefault(); log('open-url', url) })
app.on('will-finish-launching', () => log('will-finish-launching'))
app.setAsDefaultProtocolClient(cfg.scheme)
app.whenReady().then(() => {
  if (app.dock) app.dock.hide()
  const snap = JSON.stringify({ lines: [`${cfg.arm}: 今日待办 3`, '下一项 14:00 评审', `pid ${process.pid}`], updatedAt: new Date().toLocaleTimeString('zh-CN') })
  const targets = {
    own: path.join(os.homedir(), 'Library/Containers', cfg.extId, 'Data'),
    group: path.join(os.homedir(), 'Library/Group Containers', cfg.group),
    home: path.join(os.homedir(), 'Library/Application Support/ForsionWidgetProbe'),
  }
  for (const [k, dir] of Object.entries(targets)) {
    try {
      if (k === 'home') fs.mkdirSync(dir, { recursive: true })
      else if (k === 'group') fs.mkdirSync(dir, { recursive: true })
      else if (!fs.existsSync(dir)) { log(k, 'skip: container not created yet', dir); continue }
      fs.writeFileSync(path.join(dir, 'widget-snapshot.json'), snap)
      log(k, 'write ok', dir)
    } catch (err) { log(k, 'write FAIL', dir, err.code || '', err.message) }
  }
  execFile(path.join(path.dirname(process.execPath), 'widget-reload'), [cfg.group, snap], (err, so, se) => log('widget-reload', err ? 'FAIL ' + err.message : 'ok', so.trim(), se.trim()))
})
