// Native desktop, isolated temporary vault and scripted engine. No external delivery.
const {launch, boot, sleep, shotDir} = require('./lib/uiux-electron.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const dir = shotDir('activity')
const letter = { id:'letter-1', sender_kind:'agent', sender_id:'muse', title:'本周研究进展', body:'**64 个切片已收敛，端点保留半权。**\n\n### 组会准备\n\n我重新对照了三组计算。时间区间不变，切片从 32 个增加到 64 个后，误差明显下降。\n\n- 将 128 个切片的结果放入附录。\n- 请复核误差棒，再把图表补进组会记录。', created_at:'2026-12-14 13:50:00', archived_at:null,read_at:null }
const cfg = { soloAgentSlug:'qin',agentSlug:'qin',execMode:'host',cwd:null }
const session = {id:'dm-qin', title:'秦澈',agent_config:cfg,archived:false,model_id:'m1',projectless:true,updated_at:'2026-12-14 14:36:00',created_at:'2026-12-14 13:50:00'}
const fixtures={agents:[{name:'秦澈',slug:'qin',createdBy:'user'},{name:'Muse',slug:'muse',createdBy:'system'}],sessions:[session,{...session,id:'dm-muse',title:'Muse',agent_config:{...cfg,soloAgentSlug:'muse',agentSlug:'muse'}}]}
const combined = !!process.env.CHECK_ACTIVITY_DATABASE
const failedTask = {...session,id:'task-failed',title:'导出误差图',agent_config:{},last_failure:{kind:'network',error:'Network error',run_id:'export-run',at:Date.now()-60000}}
const askedTask = {...session,id:'task-asked',title:'整理附录',agent_config:{},awaiting_user:true,last_question:{id:'appendix-question',text:'附录里也放入对照组的结果吗？',at:Date.now()-120000}}
if(!combined) fixtures.sessions.push(failedTask,askedTask)
const boxKey = 'a'.repeat(64)
const observerLetter = { id:'b'.repeat(32),sender:'human',read_at:null,sent_at:'2026-12-14T15:30:00Z',title:'核对路径积分的边界条件' }
let discoverMuse = false
let tempVault, agedOut = false
let reads=0, rejectNext=false, attempts=0, expansions=0
function stubOverride({path:p,method,url,body}){
  if(combined && p==='/agent/approvals/pending')return {rev:'one',sessions:[{sessionId:'dm-muse',approvals:1},{sessionId:'older',inquiries:2}]}
  if(combined && p==='/agent/activity/mail')return body().then(body=>{
    if(body.op==='directory')return [{slug:'qin',key:boxKey,unread:1},
      ...(discoverMuse?[{slug:'muse',key:'c'.repeat(64),unread:0}]:[])]
    if(body.recipient!==boxKey)throw Error('wrong recipient')
    if(body.op==='list')return [observerLetter]
    if(body.op==='read')return {...observerLetter,body:'请核对边界条件。'}
    throw Error('observer changed receipts')
  })
  if(p==='/agent/commands')return {custom:[{name:'reviewdraft',description:'Review draft'}]}
  if(p==='/agent/commands/reviewdraft/expand'){expansions++;return {__code:500,body:{detail:'offline'}}}
  if(p==='/agent/runs' && method==='POST'){
    attempts++
    if(rejectNext){
      rejectNext=false
      return sleep(400).then(()=>({__code:500,body:{detail:'rejected'}}))
    }
  }
  if(p==='/agent/inbox'){
    if(url.searchParams.get('filter')==='archived')return {messages:[]}
    if(!agedOut)return {messages:[letter]}
    if(url.searchParams.get('offset')==='200')return {messages:[letter]}
    const messages=Array.from({length:200},(_,i)=>({...letter,id:'recent-'+i,title:'Recent '+i,body:''}))
    if(url.searchParams.get('include')===letter.id)messages.push(letter)
    return {messages}
  }
  if(p==='/agent/inbox/unread-count')return {count:letter.read_at?0:1,latestId:letter.id}
  if(p==='/agent/inbox/letter-1'&&method==='PATCH'){reads++;letter.read_at='2026-12-14 15:00:00';return {ok:true}}
  if(p==='/agent/sessions/task-failed/messages')return {
    messages:[{id:'export-request',role:'user',content:'请导出误差图。',timestamp:failedTask.last_failure.at-1000}],
    failed_runs:[{assistant_message_id:'export-error',user_message_id:'export-request',error:failedTask.last_failure.error,timestamp:failedTask.last_failure.at}]}
  if(p==='/agent/sessions/dm-muse/config')return {agent_config:fixtures.sessions[1].agent_config}
  if(p==='/agent/sessions/dm-muse/messages')return {messages:[]}
  if(p==='/agent/sessions/dm-qin/config')return {agent_config:cfg}
  if(p==='/agent/sessions/dm-qin/messages')return {messages:[{id:'u1',role:'user',content:'再算一组 128 个切片的结果吧。',timestamp:Date.now()-90000},{id:'m1',role:'model',timestamp:Date.now(),content:'误差图已经更新。附录里也放 128 个切片的结果吗？',origin:'proactive'}]}
}
;(async()=>{
  const ctx=await launch({tag:'activity',overrideHome:true,fixtures,stubOverride,beforeLaunch:({vault,projectDir})=>{
    tempVault=vault
    if(combined) fs.writeFileSync(path.join(vault,'课题组动态.db'),JSON.stringify({
      version:3,name:'课题组动态',columns:[{id:'title',name:'主题',type:'text'}],rows:[],
      views:[{id:'live',name:'动态',type:'combined',combined:{left:'list',linked:true,
        sources:['plugin:core-activity:mail','plugin:core-activity:chats','plugin:core-activity:requests','plugin:core-activity:agent-'+boxKey]}}],
    }))
    if (process.env.CHECK_LETTER_REFERENCE) fs.writeFileSync(path.join(vault,'研究项目.db'),JSON.stringify({
      version:1,name:'研究项目',columns:[{id:'title',name:'主题',type:'text'}],rows:[],
      views:[{id:'table',name:'表格',type:'table'}],
    }))
    fs.writeFileSync(path.join(vault,'路径积分的离散化.md'),'## 从连续路径到时间切片\n\n固定起点和终点，将时间区间分成 N 个等长的小段。')
    cfg.cwd=fixtures.agents[0].libraryDir=projectDir
  }})
  const {win,app}=ctx
  win.setDefaultTimeout(6000)
  const errors=[]
  win.on('pageerror',e=>errors.push(e.message))
  const shot=async name=>{await win.mouse.move(950,16);await sleep(420);await win.screenshot({path:path.join(dir,name+'.png')})}
  const click=selector=>win.locator(selector).first().click()
  try{
    await boot(app,win,{space:'amadeus',width:1512,height:950})
    await win.evaluate(id=>{
      localStorage.setItem('forsion_ui_zoom','1.1')
      if(id)localStorage.setItem('forsion_tangu_unread_sessions',JSON.stringify([id]))
    },combined?null:failedTask.id)
    const compact=combined && !!process.env.CHECK_ACTIVITY_NARROW
    if(compact){
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(920,660))
      await win.evaluate(()=>localStorage.setItem('forsion_theme_pref','dark'))
    }
    await win.reload()
    if(combined){
      win.setDefaultTimeout(15000)
      await win.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{value:async v=>{window.testLink=v}}))
      await win.locator('.t2s-srow:visible',{hasText:'课题组动态'}).first().click()
      const choose=async title=>win.locator('.cv-title',{hasText:title}).first().click()
      const filter=win.locator('.cv select[aria-label="动态筛选"]').first()
      await win.locator('.cv-title',{hasText:observerLetter.title}).first().waitFor()
      await win.locator('.cv-activity',{hasText:'待处理 · 1'}).first().waitFor()
      await win.locator('.cv-activity',{hasText:'待处理 · 2'}).first().waitFor()
      const sources=()=>click('.cv-manage')
      const chats=win.getByRole('checkbox',{name:'私聊',exact:true})
      const apply=win.getByRole('button',{name:'更新共享视图',exact:true})
      const top=async()=>Math.round((await win.locator('.cv-pane').first().boundingBox()).y)
      const before=await top()
      await sources()
      await chats.waitFor()
      await shot(compact?'sources-dark':'sources')
      assert.equal(await top(),before)
      const bounds=await apply.boundingBox()
      assert(bounds.y>=0 && bounds.x>=0 && bounds.y+bounds.height<=await win.evaluate(()=>innerHeight))
      const field=win.getByRole('searchbox',{name:'搜索数据源'})
      await field.focus()
      await win.keyboard.press('Shift+Tab')
      assert(await apply.evaluate(el=>document.activeElement===el))
      await win.keyboard.press('Escape')
      await apply.waitFor({state:'hidden'})
      await sources()
      const first=await win.locator('.cv-title').first().elementHandle()
      discoverMuse=true
      await win.evaluate(()=>window.dispatchEvent(new Event('activity-discover')))
      await win.getByRole('checkbox',{name:'Muse 的收件箱'}).waitFor()
      assert(await first.evaluate(el=>el.isConnected))
      assert.equal(await win.locator('.cv-title').count(),6)
      await field.fill('私聊')
      assert.equal(await win.getByRole('dialog',{name:'数据源',exact:true}).getByRole('checkbox').count(),1)
      await chats.click()
      await win.keyboard.press('Escape')
      await apply.waitFor({state:'hidden'})
      await sources()
      assert(await chats.isChecked())
      await chats.click()
      assert(!await chats.isChecked())
      await win.getByRole('dialog',{name:'数据源',exact:true}).getByRole('button',{name:'取消'}).click()
      await sources()
      assert(await chats.isChecked())
      await win.keyboard.press('Escape')
      await apply.waitFor({state:'hidden'})
      assert.equal(await top(),before)
      if(compact){
        await shot('combined-dark')
        assert.deepEqual(errors,[])
        console.log('PASS narrow desktop source menu and draft cancellation')
        return
      }
      await click('.cv-options')
      await win.getByLabel('左侧视图').waitFor()
      await click('.cv-options')
      await choose(letter.title)
      await shot('combined')
      assert.equal(reads,0)
      await click('.cv-message[data-selected=true] [data-copy-original]')
      assert.equal(await win.evaluate(()=>window.testLink),'forsion://open?view=activity&letter=letter-1')
      await filter.selectOption('reports')
      assert.equal(await win.locator('.cv-title').count(),1)
      await filter.selectOption('unread')
      await choose(observerLetter.title)
      await shot('agent-source')
      await click('.cv-message[data-selected=true] [data-open-original]')
      await win.locator('.act-letter h2',{hasText:observerLetter.title}).waitFor()
      assert.equal(reads,0)
      await win.keyboard.press('Escape')
      await choose(letter.title)
      await click('.cv-message[data-selected=true] [data-open-original]')
      await win.waitForSelector('.ibx-reader-title:visible')
      await win.keyboard.press('Escape')
      await win.locator('.cv-title',{hasText:letter.title}).waitFor({state:'hidden'})
      assert.equal(reads,1)
      await filter.selectOption('')
      await sources()
      assert(await chats.isChecked())
      await chats.click()
      await apply.click()
      await win.locator('.cv-title').getByText(session.title,{exact:true}).waitFor({state:'hidden'})
      await sleep(1200)
      const raw=fs.readFileSync(path.join(tempVault,'课题组动态.db'),'utf8')
      for(const value of [letter.title,observerLetter.title,letter.body,'forsion://',session.title])assert(!raw.includes(value))
      assert(!JSON.parse(raw).views[0].combined.sources.includes('plugin:core-activity:chats'))
      await sources()
      assert(!await chats.isChecked())
      await chats.click()
      await apply.click()
      await win.locator('.cv-title').getByText(session.title,{exact:true}).click()
      await click('.cv-message[data-selected=true] [data-open-original]')
      await win.waitForSelector('#tocmsg-m1')
      await win.locator('#tocmsg-m1').first().hover()
      await click('#tocmsg-m1 [data-activity-reference]')
      assert.equal(await win.evaluate(()=>window.testLink),'forsion://open?view=activity&session=dm-qin&message=m1')
      await win.evaluate(()=>{
        const a=document.createElement('a')
        a.href=window.testLink;document.body.append(a);a.click();a.remove()
      })
      await win.waitForSelector('#tocmsg-m1.t2-jump-flash')
      await shot('jump')
      assert.deepEqual(errors,[])
      console.log('PASS combined view, agent observer, live human receipt, exact chat reference, no snapshot persisted')
      return
    }
    await win.locator('.t2s-srow:visible',{hasText:'路径积分的离散化'}).first().click()
    await sleep(1300)
    await click('[data-activity]')
    await win.waitForSelector('.act-pop .act-item')
    await win.locator('.act-pop [data-task="failed"][data-unread]',{hasText:'失败 · 网络不通'}).waitFor()
    await win.locator('.act-pop [data-task="asked"][data-unread]',{hasText:askedTask.last_question.text}).waitFor()
    assert.equal(await win.locator('[data-activity] .rb-badge:not(.rb-dot)').count(),0)
    await shot('tasks-quick')
    await shot('quick')
    assert.equal(reads,0)
    assert.equal(await win.locator('.rb [data-space-id="inbox"]').count(),0)
    const draft='放进附录，正文保留 64 个切片的图。'
    const composer=win.locator('.act-chat .t2c-card textarea:visible').first()
    const cardComposer=win.locator('.lcl-preview .t2c-card textarea:visible').first()
    const noteTab=win.locator('.wb-tab:visible',{hasText:'路径积分的离散化'})
    const answer=name=>win.locator('.act-pop .act-session',{hasText:name}).locator('.act-answer').click()
    // 上一次收起的弹层还有退场残影时,按类名会同时命中两份
    const bell=async()=>{await win.waitForFunction(()=>!document.querySelector('[data-lcl-exit] .act-pop, .act-pop[data-lcl-exit]'));await click('[data-activity]');await win.waitForSelector('.act-pop .act-session')}
    const closeCard=async()=>{await win.keyboard.press('Escape');await win.waitForSelector('.lcl-preview',{state:'detached'})}
    // 回复弹出链接预览卡:原来那页不动,铃铛收起,卡里就是这段会话
    await answer(session.title)
    await win.locator('.lcl-preview .t2-stream',{hasText:'误差图已经更新'}).waitFor()
    assert.match(await win.locator('.lcl-preview-source').textContent(),/动态/)
    await win.locator('.act-pop').waitFor({state:'detached'})
    assert.equal(await noteTab.count(),1)
    await cardComposer.fill('/reviewdraft appendix')
    await click('.lcl-preview .t2c-send:enabled')
    for(let i=0;i<50 && !expansions;i++)await sleep(100)
    assert.equal(expansions,1)
    await sleep(300)
    assert.equal(await cardComposer.inputValue(),'/reviewdraft appendix')
    await cardComposer.fill(draft)
    await shot('card')
    assert.equal(await win.locator('.lcl-preview .t2c-refrow').count(),0)
    // 关掉再开:草稿按会话各存各的
    await closeCard()
    await bell()
    await answer('Muse')
    await cardComposer.waitFor()
    assert.equal(await cardComposer.inputValue(),'')
    await closeCard()
    await bell()
    await answer(session.title)
    await cardComposer.waitFor()
    assert.equal(await cardComposer.inputValue(),draft)
    await closeCard()
    assert.equal(reads,0)
    // 完整动态页仍从铃铛右上角展开
    await bell()
    await click('.act-pop button[title="展开动态"]')
    await win.waitForSelector('.lcl-preview .act-item')
    await shot('preview')
    const list=win.locator('.lcl-preview .act-list')
    const failed=list.locator('[data-sel-id="session:task-failed"]')
    const order=()=>list.locator('.act-item').evaluateAll(rows=>rows.map(row=>row.dataset.selId))
    await failed.locator('.act-dot').waitFor()
    const before=await order()
    await failed.click()
    await win.locator('.lcl-preview .act-reader .t2-chat-view[data-session-id="task-failed"]').waitFor()
    await win.locator('.lcl-preview .act-reader .t2-chat-view[data-session-id="task-failed"]',{hasText:'请导出误差图'}).waitFor()
    await list.locator('[data-sel-id="session:task-failed"]:not([data-unread])').waitFor()
    assert.deepEqual(await win.evaluate(()=>JSON.parse(localStorage.getItem('forsion_tangu_unread_sessions'))),[])
    assert.deepEqual(await order(),before)
    await shot('tasks-open')
    const filter=name=>list.locator('.act-filters').getByText(name,{exact:true}).click()
    await filter('私聊')
    await failed.waitFor({state:'detached'})
    await filter('全部')
    await list.locator('[data-task="asked"]').waitFor()
    assert.equal(await failed.count(),0)
    assert.equal(reads,0)
    assert.equal(await win.locator('.lcl-preview [data-mode=split]').count(),1)
    await win.locator('.lcl-preview .act-item',{hasText:letter.title}).click()
    await win.waitForSelector('.lcl-preview .ibx-reader-title')
    if (process.env.CHECK_LETTER_REFERENCE) {
      const menu = '.lcl-preview [aria-label="引用与保存"]'
      await click(menu)
      await shot('save-menu')
      const db = () => JSON.parse(fs.readFileSync(path.join(tempVault,'研究项目.db'),'utf8'))
      await win.getByText('加入多维表 · 研究项目.db',{exact:true}).click()
      await sleep(1000)
      assert.equal(db().rows.length,1)
      assert.equal(db().rows[0].cells.title,letter.title)
      assert(db().rows[0].body.includes('forsion://open?view=activity&letter=letter-1'))
      assert(!db().rows[0].body.includes('64 个切片'))
      await click(menu)
      await win.getByText('加入多维表 · 研究项目.db',{exact:true}).click()
      await sleep(600)
      assert.equal(db().rows.length,1)
      await click(menu)
      await win.getByText('另存为笔记',{exact:true}).click()
      await sleep(1400)
      const copy=fs.readFileSync(path.join(tempVault,letter.title+'.md'),'utf8')
      assert(copy.includes(letter.body) && copy.includes('letter=letter-1'))
      await shot('saved-note')
      agedOut = true
      await win.getByText('查看原信',{exact:true}).first().click({modifiers:['Meta']})
      await win.waitForSelector('.ibx-reader-title:visible')
      assert.equal(reads,1)
      console.log('PASS reference, database CAS, deduplication, note and backlink')
      return
    }
    await win.locator('.lcl-preview .act-session',{hasText:session.title}).locator('button').click()
    assert.equal(await composer.inputValue(),draft)
    await click('.lcl-preview [data-mode=newTab]')
    await win.waitForSelector('.act-side .act-item')
    await shot('tab')
    assert.equal(reads,1)
    await win.locator('.wb-tab:visible',{hasText:'路径积分的离散化'}).first().click()
    await win.waitForSelector('.t2s-srow:visible')
    assert.equal(await win.locator('.act-side:visible').count(),0)
    await win.locator('.wb-tab:visible',{hasText:'动态'}).first().click()
    await win.waitForSelector('.act-side')
    assert.equal(await composer.inputValue(),draft)
    const send='.act-chat .t2c-send:visible:enabled'
    await win.waitForSelector(send)
    await shot('reply')
    rejectNext=true
    await win.locator(send).evaluate(button=>{button.click();button.click()})
    for(let i=0;i<50 && rejectNext;i++)await sleep(100)
    assert.equal(rejectNext,false)
    await sleep(900)
    assert.equal(attempts,1)
    assert.equal(await composer.inputValue(),draft)
    assert.equal(ctx.stub.seen.runs.length,0)
    await click(send)
    await sleep(900)
    assert.equal(ctx.stub.seen.runs.length,1)
    assert.equal(ctx.stub.seen.runs[0].sessionId,session.id)
    assert.equal(reads,1)
    assert.equal(ctx.stub.seen.runs[0].message,draft)
    assert.equal(await composer.inputValue(),'')
    await shot('sent')
    // Tangu 里正开着另一段会话:卡上「当前页」切过去打开它
    await bell()
    await answer('Muse')
    await cardComposer.waitFor()
    await click('.lcl-preview [data-mode=current]')
    await win.waitForSelector('.lcl-preview',{state:'detached'})
    await win.waitForSelector('.t2c-card:visible')
    // 此时回复秦澈:弹卡,卡里能发送,底下那段会话原样留着
    await bell()
    await answer(session.title)
    await win.locator('.lcl-preview .t2-stream',{hasText:'误差图已经更新'}).waitFor()
    await cardComposer.fill('附录补一张对照图。')
    await click('.lcl-preview .t2c-send:enabled')
    for(let i=0;i<50 && ctx.stub.seen.runs.length<2;i++)await sleep(100)
    assert.equal(ctx.stub.seen.runs.length,2)
    assert.equal(ctx.stub.seen.runs[1].sessionId,session.id)
    assert.equal(ctx.stub.seen.runs[1].message,'附录补一张对照图。')
    await sleep(900)
    assert.equal(await cardComposer.inputValue(),'')
    await shot('over-chat')
    await closeCard()
    // 已经在看的会话:不弹卡,只收起铃铛
    await bell()
    await answer('Muse')
    await win.waitForSelector('.act-pop',{state:'detached'})
    await sleep(600)
    assert.equal(await win.locator('.lcl-preview').count(),0)
    // 那段会话压在后台标签页上(还挂在页面里):照样弹卡
    await bell()
    await click('.act-pop button[title="展开动态"]')
    await click('.lcl-preview [data-mode=newTab]')
    await win.waitForSelector('.lcl-preview',{state:'detached'})
    await win.waitForSelector('.act-side:visible')
    assert.equal(await win.evaluate(()=>[...document.querySelectorAll('.t2-chat-view[data-session-id="dm-muse"]')].some(el=>el.getClientRects().length===0)),true)
    await bell()
    await answer('Muse')
    await cardComposer.waitFor()
    await closeCard()
    assert.deepEqual(errors,[])
    console.log('PASS: reply card, preview, dock, restore, read once, targeted reply')
  }catch(e){await shot('failure'); console.error(errors);throw e}
  finally{await ctx.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
