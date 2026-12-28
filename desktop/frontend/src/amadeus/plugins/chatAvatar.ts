/** 聊天零件肯画的头像地址:插件自己的 blob、位图 data、https。别的(http、本机路径、SVG data……)当没有头像。 */
const SAFE = /^(?:https:\/\/|blob:|data:image\/(?:png|jpe?g|gif|webp|avif|bmp)[;,])/i
export const chatAvatar = (v: unknown): string | undefined => (typeof v === 'string' && SAFE.test(v) ? v : undefined)
