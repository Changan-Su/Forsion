/**
 * 拓展带给 Tangu 的工具和技能:「安装到我的 Forsion」的代价,集中写在这一处(插件二次拓展第 5 期第 5 步,12-19)。
 *
 * 读数据的口径:「本机做的」只认开发副本,装进插件文件夹的拓展不算 —— 它的界面那一半读不到原插件另存的数据(JSON、数据文件夹),
 * 要读得由它带的工具去读。这条口径以后可能改(要用户定),改的时候只改这里 + 技能 forsion-plugin 的 references/addons.md「Data」。
 *
 * 用到的地方(桌面的两张字典要能静态取值,只能照抄这里的原文;pluginSandbox.test.ts / sandboxAddonUi.test.ts 核对逐字一致,
 * 改了这里那两处测试会红,跟着改):
 * - 桌面主进程的安装确认框(desktop/electron/pluginSandbox.ts `main.pluginSandbox.installAddon`)
 * - 对话卡 / 右栏卡 / Coding Studio Sandbox 面板的说明(desktop/frontend/src/sandbox/sandboxInstall.ts `sandbox.addon.engineHint`)
 * - 沙箱窗口的安装回执卡(同上 `sandbox.rcpt.addonCost`)
 * - 给模型的 plugin_sandbox 状态那段话(tangu-agent/src/tools/builtin/pluginSandbox.ts)
 */

/** 给人看的(zh / en)。 */
export const ADDON_INSTALL_DATA_COST = {
  zh: '装好的拓展不算本机做的：它的界面那一半读不到原插件另存的数据，要读得由它带的工具去读。',
  en: 'An installed add-on does not count as made on this device: its UI half cannot read the saved data of the plugin it extends; reading that data is left to the tool it brings.',
} as const

/** 给模型的(英文)。 */
export const ADDON_INSTALL_DATA_COST_MODEL =
  'an installed add-on no longer counts as made on this device, so its UI half can no longer read the base plugin\'s saved data; reading that data is left to its tool';
