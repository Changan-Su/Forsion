// Disposable hosted-runner probe for issue #787 using the public release and synthetic loopback account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const run = promisify(execFile);
const asar = require('@electron/asar');
const electron = require('./lib/launch-electron.cjs');
const { skipOnboarding } = require('./lib/skip-onboarding.cjs');
assert.equal(process.platform, 'win32');
assert.equal(process.env.GITHUB_ACTIONS, 'true');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
assert.equal(process.env.GITHUB_REF, 'refs/heads/codex/qa-787-task-manager');
assert.ok(path.isAbsolute(process.env.RUNNER_TEMP ?? ''));
const output = path.resolve(__dirname, '..', 'outputs', 'app-refs-windows');
fs.mkdirSync(output, { recursive: true });
const qa = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, '787-'));
const appDir = path.join(qa, 'app');
const exe = path.join(appDir, 'Forsion.exe');
const resources = path.join(appDir, 'resources');
const archive = path.join(resources, 'app.asar');
const backup = path.join(resources, 'app.asar.telemetry-original');
const unpacked = path.join(resources, 'app');
const expectedAsarSha = 'ced4324b87367c45facb6e3ca6acae39ed7663c479cbb4b300187ed1ede62f3f';
const installerDigest = 'c7145e1e85dda9c19231480e15b083b2fec9bd1f1c3bb729bf03e4a999042fd0';
const installerUrl = 'https://github.com/Changan-Su/Forsion/releases/download/v2.14.7/Forsion-2.14.7-x64.exe';
const profile = fs.mkdtempSync(path.join(qa, 'taskmgr-profile-'));
const paths = Object.fromEntries(['home', 'data', 'roaming', 'local', 'vault', 'work'].map(dir => [dir, path.join(profile, dir)]));
const packedVersion = '2.14.7';
const identity = { id:'forsion-qa', userId:'forsion-qa', username:'forsion-qa', nickname:'Forsion QA', role:'USER', membershipTier:'free' };
const events = [];
let app, listenRoot;
const result = { version: packedVersion, runnerImage: process.env.ImageOS, installerUrl, installerDigest, checks: [], manualEndVerified:false };

function check(name, condition, detail) {
  result.checks.push({ name, ok:!!condition, detail });
  console.log(condition ? 'PASS' : 'FAIL', name, detail ?? '');
  assert.ok(condition, name);
}
async function until(probe, label, ms = 30000) {
  const stopAt = Date.now() + ms;
  while (Date.now() < stopAt) {
    const answer = await probe();
    if (answer) return answer;
    await new Promise(resolve => setTimeout(resolve, 180));
  }
  throw new Error('Timed out: ' + label);
}
const localServer = http.createServer(async (req, res) => {
  const route = new URL(req.url, 'http://127.0.0.1').pathname;
  const reply = (status, payload) => { res.writeHead(status, {'content-type':'application/json'}); res.end(JSON.stringify(payload)); };
  if (route.includes('whoami') || route.endsWith('/me')) return reply(200, { ok:true, user:identity, ...identity });
  if (route === '/api/telemetry/batch' && req.method === 'POST') {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (Array.isArray(body.events)) events.push(...body.events.map(event => ({...event, observedAt:Date.now()})));
      return reply(200, {ok:true});
    } catch { return reply(400, {ok:false}); }
  }
  return reply(404, {error:'no matching local test route'});
});

function writeJson(file, value) { fs.writeFileSync(file, JSON.stringify(value)); }
async function launch() {
  const env = {...process.env, USERPROFILE:paths.home, APPDATA:paths.roaming, LOCALAPPDATA:paths.local, TANGU_HOME:paths.home, FORSION_CLIP_ENTRANCE:'0'};
  for (const variable of Object.keys(env)) {
    if (/^(ACTIONS_|GITHUB_)|^(ELECTRON_RUN_AS_NODE|TANGU_BACKEND_URL|FORSION_TEST_DESKTOP|FORSION_TEST_DESKTOP_NAME)$/i.test(variable)) delete env[variable];
  }
  app = await electron.launch({executablePath:exe,args:['--user-data-dir=' + paths.data, '--lang=en-US'], cwd:appDir,env,timeout:45000});
  for (const stream of [app.process().stdout,app.process().stderr]) {
    stream?.on('data', data => fs.appendFileSync(path.join(profile, 'packaged-process.log'), data));
  }
  const info = await app.evaluate(({app}) => ({ main:process.pid, version:app.getVersion(), packaged:app.isPackaged, home:app.getPath('home'), userData:app.getPath('userData') }));
  check('actual official app uses the isolated telemetry profile', info.packaged && info.version === packedVersion && info.home === paths.home && info.userData === paths.data, info);
  const win = await until(() => app.windows().find(page => page.url().includes('/index.html') && !page.url().includes('window=')), 'main renderer');
  await win.waitForSelector('#root');
  await skipOnboarding(win);
  await until(() => win.evaluate(async () => (await window.tangu.backendStatus())?.state === 'ready').catch(() => false), 'managed engine ready', 45000);
  return {win, info};
}
function killedSignatures(since) {
  return events.filter(event => event.observedAt >= since && event.event === 'crash' &&
    event.props?.reason === 'killed' && event.props.process === 'renderer');
}
async function stagePublicInstaller() {
  const nsis = path.join(qa, 'forsion.exe');
  await run('curl.exe', ['--fail', '--location', '--retry', '2', '--max-time', '195', '--silent', '--show-error', '--output', nsis, installerUrl], { windowsHide: true, timeout: 220_000 });
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(nsis)) hash.update(chunk);
  check('official Windows installer SHA-256 matches the release asset', hash.digest('hex') === installerDigest);
  const sevenZip = path.join(process.env.ProgramFiles, '7-Zip', '7z.exe');
  try {
    await run(sevenZip, ['x', '-t7z', '-y', '-bso0', '-bsp0', '-o' + appDir, nsis], { windowsHide: true, timeout: 160_000 });
  } catch (error) {
    if (error.code !== 1 || !fs.existsSync(archive)) throw error;
  }
  check('official NSIS payload extracted with no installer execution', fs.existsSync(exe) && fs.existsSync(archive));
}
async function main() {
  await stagePublicInstaller();
  check('isolated archived binary payload matches the verified installation', createHash('sha256').update(fs.readFileSync(archive)).digest('hex') === expectedAsarSha);
  check('no existing backup in this isolated copy', !fs.existsSync(backup));
  for (const directory of Object.values(paths)) fs.mkdirSync(directory, {recursive:true});
  localServer.listen(0, '127.0.0.1');
  await once(localServer, 'listening');
  listenRoot = 'http://127.0.0.1:' + localServer.address().port;
  const now = Math.floor(Date.now() / 1000);
  const localClaims = Buffer.from(JSON.stringify({ userId:identity.id,username:identity.username,iat:now,exp:now+3600 })).toString('base64url');
  writeJson(path.join(paths.home,'auth.json'), { cloudUrl:listenRoot,token:'eyJhbGciOiJIUzI1NiJ9.' + localClaims + '.qa-fixture' });
  writeJson(path.join(paths.home,'extend-telemetry.json'), {enabled:true,noticeSeen:true});
  writeJson(path.join(paths.home,'config.json'), {cloudUrl:listenRoot,workspace:paths.work,browser:{enabled:false}});
  writeJson(path.join(paths.data,'tangu-desktop-config.json'), {mode:'managed',cloudUrl:listenRoot,unitHostEnabled:false,computerHistoryEnabled:false,activeWindowEnabled:false,disabledBundles:['tangu-computer-use']});
  writeJson(path.join(paths.data,'amadeus-config.json'), {lastVault:paths.vault,localVault:paths.vault});
  fs.writeFileSync(path.join(paths.data,'core-prefetch-version'), packedVersion);
  assert.ok(!fs.existsSync(unpacked), 'disposable package must start with its official archive');
  asar.extractAll(archive, unpacked);
  const pkg = JSON.parse(fs.readFileSync(path.join(unpacked,'package.json'), 'utf8'));
  const entry = path.resolve(unpacked,pkg.main);
  assert.ok(entry.startsWith(unpacked + path.sep));
  const src = fs.readFileSync(entry, 'utf8');
  const cli = 'if (PRODUCT.agentBackend && MACHINE_OWNER) void ensureCliInstalled({';
  assert.equal(src.split(cli).length, 2);
  const nativeEvidence = path.join(profile, 'native-renderer.jsonl');
  const readNative = () => fs.existsSync(nativeEvidence) ? fs.readFileSync(nativeEvidence,'utf8').trim().split('\n').filter(Boolean).flatMap(line => {try {return [JSON.parse(line)]} catch {return []}}) : [];
  const bootstrap = pkg.type === 'module'
    ? "import { app as fixtureApp, net as fixtureNet, BrowserWindow as FixtureWindow } from 'electron';"
    : "const { app: fixtureApp, net: fixtureNet, BrowserWindow: FixtureWindow } = require('electron');";
  fs.writeFileSync(entry, [
    bootstrap,
    pkg.type === 'module' ? "import { appendFileSync as writeFixtureNative } from 'node:fs';" : "const { appendFileSync: writeFixtureNative } = require('node:fs');",
    'fixtureApp.setPath("home",' + JSON.stringify(paths.home) + ');',
    'fixtureApp.setPath("appData",' + JSON.stringify(paths.roaming) + ');',
    'fixtureApp.setPath("userData",' + JSON.stringify(paths.data) + ');',
    'fixtureApp.setAsDefaultProtocolClient = () => false;',
    'const nativeSet = fixtureApp.setAppUserModelId.bind(fixtureApp); fixtureApp.setAppUserModelId = () => nativeSet("Forsion.QA.787.Telemetry");',
    'const nativeFetch = fixtureNet.fetch.bind(fixtureNet); fixtureNet.fetch = (resource, options) => { const url = new URL(String(resource?.url ?? resource)); if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") return Promise.reject(Error("QA local HTTP only")); return nativeFetch(resource, options); };',
    'const writeNativeFixtureRow = row => writeFixtureNative(' + JSON.stringify(nativeEvidence) + ', JSON.stringify(row) + "\\n"); fixtureApp.on("web-contents-created", (_, wc) => { wc.on("did-finish-load", () => { const url=wc.getURL(); if (url.includes("/index.html") && !url.includes("window=")) writeNativeFixtureRow({kind:"ready",renderer:wc.getOSProcessId(),webContentsId:wc.id,owner:process.pid}); }); wc.on("render-process-gone", (_, details) => writeNativeFixtureRow({kind:"gone",webContentsId:wc.id,...details})); });',
    src.replace(cli,'if (false) void ensureCliInstalled({')
  ].join('\n'));
  fs.renameSync(archive,backup);
  try {
    const launchResult = await launch();
    const baseline = await until(() => events.length, 'positive opted-in loopback delivery', 75000);
    check('telemetry already delivers to the isolated account endpoint', baseline > 0, baseline);
    const target = await until(() => readNative().find(event => event.kind === 'ready' && event.owner === launchResult.info.main && event.renderer > 0), 'native main renderer identity');
    result.target = target;
    check('main renderer is a separate child of the isolated packaging launch', target.owner === launchResult.info.main && target.renderer !== target.owner, target);
    const boundary = Date.now();
    const pictures = path.join(output, 'taskmgr-screens');
    fs.mkdirSync(pictures, { recursive: true });
    try {
      const gui = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File',
        path.join(__dirname, 'task-manager-end-renderer.qa.ps1'), '-RendererId', String(target.renderer), '-OwnerId',
        String(target.owner), '-AppExe', exe, '-VerifyVisualEnd', '-PictureDir', pictures], { timeout: 95_000, windowsHide: true });
      result.taskManager = gui.stdout.trim();
      console.log(result.taskManager);
    } catch (error) {
      result.taskManager = {stdout:error.stdout,stderr:error.stderr,code:error.code};
      throw error;
    }
    check('a visually proven owned row was ended through Task Manager', result.taskManager.includes('SELECTED visual exact Forsion.exe') &&
      result.taskManager.includes('PASS renderer exited after the exact Task Manager Details action'));
    result.manualEndVerified = true;
    const gone = await until(() => readNative().find(event => event.kind === 'gone' && event.webContentsId === target.webContentsId),
      'Electron native render-process-gone', 30000);
    check('the exact ended renderer emits a killed event', gone.reason === 'killed', gone);
    result.nativeRendererGone = gone;
    if (!killedSignatures(boundary).length) {
      await app.close();
      app = null;
      await launch();
    }
    const received = await until(() => killedSignatures(boundary)[0], 'loopback account receives the killed telemetry', 90000);
    check('telemetry receives killed for the isolated renderer', !!received, received);
    result.receivedRendererKilled = received;
  } finally {
    if (app) await app.close().catch(() => {});
    fs.renameSync(backup,archive);
  }
}
main().catch(err => {
  console.error(err);
  if (result.taskManager) console.error(result.taskManager);
  result.error = err.message;
  process.exitCode = 1;
}).finally(() => {
  result.receivedCount = events.length;
  fs.writeFileSync(path.join(output, 'taskmgr-report.json'), JSON.stringify(result, null, 2));
  localServer.closeAllConnections?.();
  localServer.close();
  console.log('Report:', path.join(output, 'taskmgr-report.json'));
});
