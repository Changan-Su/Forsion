/**
 * electron-builder beforeBuild 钩子:打包前按目标 (platform, arch) 拉取内置 Python / Node / git / LibreOffice 到 build/。
 * beforeBuild 早于 pack(extraResources 拷贝)执行,故此处下好后 extraResources 的 build/python 才有内容。
 * CI 每个 matrix 行只构建单一 arch(--mac --arm64 / --win / --linux),context.arch 即目标 arch。
 *
 * ⚠️ 必须 `return true`:electron-builder 语义是「beforeBuild 返回 falsy = node_modules 由外部处理」
 * (packager.js: _nodeModulesHandledExternally = !返回值),undefined 会让 asar 里一个 node_modules
 * 都不打 → 安装版启动即 ERR_MODULE_NOT_FOUND(v2.3.3~v2.6.0 三平台全部中招)。
 */
const { fetchPython } = require('./fetch-python.cjs');
const { fetchNode } = require('./fetch-node.cjs');
const { fetchOffice } = require('./fetch-office.cjs');
const { fetchGit } = require('./fetch-git.cjs');
const { buildImageWorker } = require('./fetch-image-worker.cjs');

exports.default = async function beforeBuild(context) {
  const platformName = context.platform.nodeName; // 'darwin' | 'win32' | 'linux'
  // Vite has already copied the build host's public assets. Select fonts by
  // package target, including desktop variants without an agent backend.
  const { join } = require('node:path');
  require('node:child_process').execFileSync(process.execPath, [
    join(__dirname, 'gen-fonts.cjs'), '--desktop-target', platformName,
    '--out', join(__dirname, '..', 'out', 'renderer', 'fonts'),
  ], { stdio: 'inherit' });
  const productId = process.env.FORSION_PRODUCT || 'forsion';
  const product = JSON.parse(require('fs').readFileSync(join(__dirname, '..', 'products', `${productId}.json`), 'utf8'));
  if (!product.agentBackend) return true; // 本变体不捆后端 → 不拉内置运行时;true=保留默认依赖处理
  const archName = context.arch;                   // 'x64' | 'arm64' | 'armv7l'
  // The worker is a release input, not an optional local optimization. Build it
  // on the destination runner so the packaged executable matches its ABI.
  buildImageWorker({ platformName, archName });
  // Single-file engine (tangu-agent/scripts/bundle-engine.mjs), made here so every way of packaging includes one that
  // matches the dist being copied. The engine still runs without it, only slower to start: release-content.check requires it.
  require('node:child_process').execFileSync(process.execPath, [join(__dirname, '..', '..', 'tangu-agent', 'scripts', 'bundle-engine.mjs')], { stdio: 'inherit' });
  if (platformName === 'darwin' && archName === 'arm64' && process.env.GITHUB_RUN_ID &&
      process.env.GITHUB_RUN_ATTEMPT && process.env.FORSION_PREPARED_MAC_RUNTIMES ===
      `${process.env.GITHUB_RUN_ID}/${process.env.GITHUB_RUN_ATTEMPT}`) {
    return true; // This job already finished all four fetchers; afterPack checks the actual delivery.
  }
  await fetchPython({ platformName, archName });
  await fetchNode({ platformName, archName });
  await fetchGit({ platformName, archName });
  fetchOffice({ platformName, archName });
  return true; // 保留 electron-builder 默认依赖安装/打包(见文件头警告)
};
