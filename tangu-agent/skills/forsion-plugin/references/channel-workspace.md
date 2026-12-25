# 在主人的文件夹里替别人做活

通道驱动把「请 Agent 在主人的文件夹里干活」的消息交给引擎时读这一份。

- **入站带 `workspace`,驱动实现 `onTaskEvent`**(可选,先判 `ctx.channelCapabilities?.workspace`)。`onMessage({ …, workspace: { root, autonomy: 'ask' | 'workspace', requester: { id, name }, taskKey, maxMinutes? } })`:这条消息的 run 多一个开工工具,活在后台做,进度经 `onTaskEvent(accountId, peerId, { taskKey, taskId, title, state, seq, step?, result? })` 回来。
- ⚠️ 宿主认这个字段就放行:**这个人能不能用、用哪个文件夹,驱动自己先按主人在本机的设置核过**,核不过就别带;`autonomy: 'ask'` 表示驱动已经问过主人,宿主不再问。
- `taskKey` 用投递方稳定的 id,重复投递不会做第二遍。
- git 仓在引擎的副本里做(只含已提交的内容),其他文件夹就地做、一次一件。
- 推送(只推新分支)、删除、联网每次都经 `sendApproval` 问主人:这类卡带 `ownerOnly: true` 和 `taskKey`,推送的还带 `change`,**只让主人答,派活的人不行**,最多等 24 小时。
- `onTaskEvent` 抛错 = 稍后再送,永远送不到的(对方回 4xx)要正常返回。
- `ctx.channelWorkspace` 有 `inspect(folder)`(存设置前验文件夹)、`capabilities()`(没有沙箱的电脑只有文件工具)、`cancelTask(taskKey)`、`continueTask(taskKey)`(后两个回 `'unknown'` = 引擎没有这件活,不会再有事件,对方还等着下文就由驱动自己报)。
