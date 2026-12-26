#!/usr/bin/env node
/**
 * Tangu TUI 入口（`tangu` 命令）——成熟终端 agent（Ink）。
 *
 * 与 standalone-server / worker 同一套 Core，但**无 HTTP**：进程内跑 loop，
 * 用 Ink 渲染流式输出 + 工具卡片 + 状态栏 + 审批弹窗，从 stdin 读下一句。
 *   parseTuiConfig → (login 子命令) → setupHost(嵌入式 PGlite) → createTanguModule
 *   → printBanner → render(<App/>)（订阅事件总线渲染）。
 * 大脑（记忆/技能/LLM）走云端 brain-api（httpBrain），故需登录或 --cloud-url + --token。
 */
import '../core/socketTos.js'; // 排在最前,见该文件
import { render } from 'ink';
import { createRequire } from 'node:module';
import { createTanguModule } from '../index.js';
import { createNoopBilling } from '../adapters/standalone/noopBilling.js';
import { createTanguProfile } from '../profiles/index.js';
import { loadCreds } from '../standalone/credStore.js';
import { validate } from '../standalone/config.js';
import { resolveSandboxMode, setupHost, buildBrain, fixLegacyAppIds } from '../standalone/assemble.js';
import { loginFlow } from '../cli/login.js';
import { OAUTH_PROVIDERS, providerOAuthLogin, loadOAuthDirectProviders } from '../llm/providerOAuth.js';
import { createMcpManager } from '../mcp/manager.js';
import { bindPluginMcp } from '../mcp/pluginServers.js';
import { loadTanguEnv } from '../core/tanguHome.js';
import { parseTuiConfig, tuiHelp } from './config.js';
import { L } from './i18n.js';
import { printBanner } from './components/Banner.js';
import { App } from './app.js';
import { dispatchPluginCommand, listPlugins, activateAllPlugins } from '../plugins/bootstrap.js';
import { applySpecialAgentEnableMigration } from '../services/specialAgentsConfig.js';
import { activeRunCount, drainRunsForExit } from '../services/agentLoop.js';
import { amadeusWorkLifecycle } from '../services/amadeusWorkLifecycle.js';

/** CLI 版本 = 包 package.json(dist/tui/main.js 的 ../../;打包态即 resources/tangu-server/package.json)。 */
function pkgVersion(): string {
  try {
    return String(createRequire(import.meta.url)('../../package.json').version || '');
  } catch {
    return '';
  }
}

async function main(): Promise<void> {
  loadTanguEnv(); // ~/.tangu/.env → process.env(不覆盖真实环境);须先于 parseTuiConfig

  // 插件命令分发：置于 parseTuiConfig **之前**——worker 等子命令及其专属 flag 不应被 TUI 配置解析误判。
  // `tangu plugins` 列出已发现插件;`tangu <plugin-cmd> ...` 仅激活命中的那一个插件并运行。
  const sub = process.argv[2];
  if (sub === 'plugins') {
    const list = listPlugins();
    if (!list.length) {
      console.log('未发现插件（./plugins 为空或不存在）。');
    } else {
      console.log('已发现插件：');
      for (const p of list) {
        const cmds = p.commands.length ? `  命令: ${p.commands.map((c) => `tangu ${c}`).join(', ')}` : '';
        console.log(`  ${p.id}@${p.version}  ${p.name}${cmds}`);
      }
    }
    return;
  }
  // npm 式一条命令装/卸引擎插件。动态 import 保持廉价路由纪律(不给 tangu/login 增依赖负担)。
  if (sub === 'install' || sub === 'uninstall') {
    const m = await import('../cli/install.js');
    process.exit(await (sub === 'install' ? m.runInstallCommand : m.runUninstallCommand)(process.argv.slice(3)));
  }
  if (sub && !sub.startsWith('-') && sub !== 'login') {
    const handled = await dispatchPluginCommand(sub, process.argv.slice(3));
    // 插件已处理:返回码记为退出码,但不强退 —— 进程存活与否由其打开的句柄决定（如 worker 的 listening server）。
    // 以前直接 return,`tangu computer-use doctor` 失败也以 0 退出。
    if (handled !== null) {
      process.exitCode = handled;
      return;
    }
  }

  const cfg = parseTuiConfig(process.argv.slice(2));
  if (cfg.showHelp) {
    process.stdout.write(tuiHelp());
    return;
  }

  // `tangu login [provider]`：无 provider → Forsion 浏览器登录；有 provider → 该 provider 的 OAuth 登录当 LLM。
  if (process.argv[2] === 'login') {
    const which = process.argv[3] && !process.argv[3].startsWith('-') ? process.argv[3] : '';
    if (which) {
      const p = OAUTH_PROVIDERS[which];
      if (!p) {
        console.error(`  未知 provider: ${which}（可用: ${Object.keys(OAUTH_PROVIDERS).join(', ')}）`);
        process.exit(1);
      }
      try {
        await providerOAuthLogin(p);
        console.log(`\n  \x1b[32m✓ 已登录 ${which}\x1b[0m\x1b[2m，凭证存于 ~/.tangu/provider-auth.json\x1b[0m`);
        console.log(`\x1b[2m  现在可 \`tangu --model ${which}/<model>\`，用你的 ${which} 账号当 LLM。\x1b[0m\n`);
      } catch (e: any) {
        console.error(`\n  \x1b[31m✗ ${which} 登录失败: ${e?.message || e}\x1b[0m`);
        process.exit(1);
      }
      return;
    }
    const creds = loadCreds();
    await loginFlow(cfg.cloudUrl || creds.cloudUrl || '');
    return;
  }

  // 未显式给 token / cloud-url → 用 `tangu login` 存的凭证。
  const creds = loadCreds(cfg.cloudUrl);
  if (!cfg.token) cfg.token = creds.token || '';
  if (!cfg.cloudUrl) cfg.cloudUrl = creds.cloudUrl || '';
  if (!cfg.defaultModelId) cfg.defaultModelId = creds.model || ''; // 记住的模型；仍可空，进 TUI 后用 /model 选
  applySpecialAgentEnableMigration();
  try {
    // oauthProviders 在 loadProviders 合并时优先级最低(显式 providers.json/CLI 配置覆盖订阅登录)。
    cfg.oauthProviders = await loadOAuthDirectProviders();
  } catch {
    /* ignore */
  }

  // 模型不再必填：登录后可空手进 TUI，进去用 /model 选模型（会被记住）。这里只校验云端连接。
  const errs = validate(cfg);
  if (errs.length) {
    process.stderr.write(
      L('配置错误:', 'Configuration error:') +
        '\n  - ' +
        errs.join('\n  - ') +
        L(
          '\n\n  提示: 先 `tangu login --cloud-url <forsion 地址>` 登录，之后直接 `tangu` 即可（免 token，进去 /model 选模型）。\n\n',
          '\n\n  Tip: sign in first with `tangu login --cloud-url <forsion url>`, then just run `tangu` (no token needed; pick a model with /model).\n\n',
        ) +
        tuiHelp(),
    );
    process.exit(1);
  }

  if (!process.stdin.isTTY) {
    console.error('Tangu TUI 需要交互式终端 (TTY)。脚本化 / HTTP 用 `tangu-server`。');
    process.exit(1);
  }

  const sandboxMode = await resolveSandboxMode(cfg);
  const { host, runBaseSchema, storage } = await setupHost(cfg);
  await runBaseSchema();
  const { brain, providers } = buildBrain(cfg);

  // MCP(~/.tangu/mcp.json):启动连一次,进程级冻结;与 standalone server 同语义。
  const mcp = createMcpManager(undefined, { canReload: () => activeRunCount() === 0 });
  await mcp.start();
  bindPluginMcp(mcp); // 插件 manifest 声明的 MCP 要在激活插件之前就有地方挂

  // 与 standalone 同序:先装配真实 profile,再让插件注册/校验模型来源等宿主能力。
  const mod = createTanguModule({
    host,
    brain,
    billing: createNoopBilling(),
    profile: createTanguProfile({ sandboxMode, defaultModelId: cfg.defaultModelId || undefined }),
    mcp,
  });
  // 仅交互 TUI 激活插件;无 express,忽略路由挂载器。login/--help/worker 不付此开销。
  await activateAllPlugins();
  await mod.runMigration();
  await fixLegacyAppIds(); // 修正 runs.ts 硬编码时期误标 'ai-studio' 的本地会话(仅 standalone 本地库)
  // 终端单会话：关 run 自愈（别把上次残留 run 自动跑起来）+ historian；保留本机沙箱 janitor。
  mod.startBackgroundTasks({ recoverRuns: false, historian: false });

  printBanner({
    model: cfg.defaultModelId,
    cwd: cfg.cwd,
    execMode: cfg.execMode,
    approvalMode: cfg.approvalMode,
    storage,
    providers: providers.map((p) => p.providerId),
    version: pkgVersion(),
  });

  const app = render(<App boot={cfg} storage={storage} />, { exitOnCtrlC: false });
  await app.waitUntilExit();
  const drained = drainRunsForExit(1500); // 在飞 run 落完终态(部分回答 + aborted)再退,不然行停在 running(见 agentLoop)
  const work = amadeusWorkLifecycle()?.shutdown(drained, true);
  mod.dispose();
  await Promise.allSettled([drained, mcp.dispose(), work]);
  process.exit(0);
}

main().catch((e) => {
  console.error('[tangu] 启动失败:', e?.message || e);
  process.exit(1);
});
