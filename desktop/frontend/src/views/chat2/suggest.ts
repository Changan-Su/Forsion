// 聊天围栏(forsion-suggest / task / approval / creation)的解析搬进了契约目录:引擎收尾检查「回复里有没有桌面认得的
// 作品卡」用的是同一份(tangu-agent/src/contracts/chatFences.ts),这里转出,界面这边的 import 不动。
export * from '../../../../../tangu-agent/src/contracts/chatFences'
