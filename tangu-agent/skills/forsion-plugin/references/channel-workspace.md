# 在主人的文件夹里替别人做活

通道驱动把「请 Agent 在主人的文件夹里干活」的消息交给引擎时读这一份。

- **入站带 `workspace`,驱动实现 `onTaskEvent`**(可选,先判 `ctx.channelCapabilities?.workspace`)。`onMessage({ …, workspace: { root, autonomy: 'ask' | 'workspace', requester: { id, name }, taskKey, maxMinutes? } })`:这条消息的 run 多一个开工工具,活在后台做,进度经 `onTaskEvent(accountId, peerId, { taskKey, taskId, title, state, seq, step?, result? })` 回来。
- ⚠️ 宿主认这个字段就放行:**这个人能不能用、用哪个文件夹,驱动自己先按主人在本机的设置核过**,核不过就别带;`autonomy: 'ask'` 表示驱动已经问过主人,宿主不再问。
- **实现 `workspaceStillGranted(accountId, peerId, grant)`**:活可能排队很久才开工,引擎开工前再问一次。重新读主人的设置,人、文件夹、自主档都没变才回 `true`;读不到、抛错、15 秒没回都算不许。`grant.ref` 放驱动自己核对要用的线索,引擎原样存着、重启后也交回来。没实现 = 按收下时的授权做。
- `taskKey` 用投递方稳定的 id,重复投递不会做第二遍。
- `maxMinutes` 缺省和上限都是 30(不算等主人的时间),只能调短。
- 一个人最多 5 件没做完,整台电脑 20 件;一份副本(含 `node_modules`)最多 5 GB,副本合计 20 GB,磁盘至少留 5 GB。超了不收,原因写在 `failed` 事件里。
- git 仓在引擎的副本里做(只含已提交的内容),其他文件夹就地做、一次一件。
- 推送(只推新分支)、删除、联网每次都经 `sendApproval` 问主人:这类卡带 `ownerOnly: true` 和 `taskKey`,推送的还带 `change`,**只让主人答,派活的人不行**,最多等 24 小时。
- 推送卡要把 `change.remote`(去掉凭据的地址)、`branch`、`commit`、`message` 都给主人看。批准后引擎重新核对,有一样变了就作废,换一张新卡再问;删文件夹时里面的内容变了也一样。
- `onTaskEvent` 抛错 = 稍后再送,永远送不到的(对方回 4xx)要正常返回。
- 停止在收尾阶段(提交、算改动)也有效。命令还没确认停下时活仍是 `running`,`step` 写「正在停下」,停干净了才报结束。已经发出去的推送等它有结果,`pushed` 照实报。
- 后台那次运行只看得到这件活的文件夹:没有 Agent 自己的文件夹、记忆、日程和主人的资料,技能只给正文、不给技能自带的文件。
- 活的会话只有主人在会话列表里看得到。聊天那边搜不到、读不到、也不会召回它,只知道发进群的结果;不要替它把会话 id 或全文带进消息。
- 测试按命令各记这一版文件上的最后一次,有一条没过就是 `failed`,后来跑一条范围小的过了也不算。跑过哪些命令、各自过没过,写在推送卡正文和 `result.text` 末尾;文件变了全部作废。
- 回给对方的文字都去掉本机路径;Agent 配了工作文件夹之后,普通回复也一样。
- 主人原来就放在文件夹里的硬链接,就地干活时读得到;不想给的别放进去。
- `ctx.channelWorkspace` 有 `inspect(folder)`(存设置前验文件夹)、`capabilities()`(没有沙箱的电脑只有文件工具)、`cancelTask(taskKey)`、`continueTask(taskKey)`(后两个回 `'unknown'` = 引擎没有这件活,不会再有事件,对方还等着下文就由驱动自己报)。
