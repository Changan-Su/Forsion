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

## 在另一台电脑上做

先判 `ctx.channelCapabilities?.remoteWorkspace`。入站的 `workspace` 不带 `root`,改带 `remote: true`(二选一,都带或都不带就当普通消息),`workspaceStillGranted` 收到的也是这样。驱动实现 `openRemoteWorkspace(accountId, peerId, { taskKey, ref })`,回 `RemoteWorkspace`:

- 它在收下消息、开工、续做、重启收尾时都会被调,所以只造对象,不连网;认不出这件活就抛错。
- `id` 相同的活共用文件,引擎让它们一次做一件;`root` 是那边的工作目录(posix 绝对路径)。
- `exec` 的 `id` 由引擎起,调用前已经落盘。断线后接着读同一条,**不能再跑一遍**;被取消时等那边确认停了才返回,确认不了就抛错。`stop(id)` 和 `closeNetwork()` 也是确认了才返回,没开始过的命令算已经停了。引擎会反复调到成功,成功之前这件活不报结束。
- 出错抛带 `reason` 的 Error(`no_room` / `hours_used_up` / `offline` / `outdated` / `network_unavailable` / `not_approved` / `too_large` / `not_found` / `removed` / `failed`),引擎按它写一句中英文说明;`message` 不会给任何人看,也不进日志。忙、断线、睡着这类过一会儿会好的,驱动自己等完再抛。
- 联网:引擎先发 `action: 'network'` 加 `minutes` 的卡(不带 `ownerOnly`,谁能批由通道定),批准后调 `openNetwork(approvalId)`,命令一结束就 `closeNetwork()`。
- `chatFiles`(可选):`list` 只列这个 Agent 在派活那个会话里看得到的文件,`get` / `post` 取用和发回。没有它,Agent 会如实说够不着群里的文件。
- 后台那次运行没有任何工具能打开引擎这台电脑的文件,技能也不给;提示词里没有本机路径。没有推送工具,交回补丁时结果末尾写明没有推送。
