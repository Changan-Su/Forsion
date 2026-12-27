/**
 * 官方捆绑包的签名公钥,按捆绑包 manifest.json 的 id 钉死在引擎里(见 ./official.ts)。
 * 内置包与 desktop/electron/builtinBundles.json 里同一项的 `desktop.signingKey` 是**同一把**:改一边必须改另一边。
 * 可选健康包的对应公钥在 extensions/health-public.pem。创作包(forsion-media)单独一个仓,从商店装。
 * Extend 的钥匙永不轮换(Forsion-Extend 仓 scripts/sign.mjs 头注释):换了,所有已装机器上的官方插件都不再被认作官方。
 */
export const OFFICIAL_BUNDLE_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'forsion-health': "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAD/PpmoFRiTaTNHAVZMoAUzzMNHu35Ei5WryLcREq0Yc=\n-----END PUBLIC KEY-----\n",
  'forsion-media': '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAKe4VB1lUg/7yANcVIIn3EIX7XarGh4G6DK+0p8eu4bE=\n-----END PUBLIC KEY-----\n',
  'forsion-extend': '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAR7HV1LAPMME+MiPnSmpl7GxTiTA1K/DT6xvwIzLdlSI=\n-----END PUBLIC KEY-----\n',
});
