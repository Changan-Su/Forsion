// Run from a built checkout with an isolated local engine:
// node desktop/scripts/activity-recipients.check.cjs
const fs = require('node:fs'),
  os = require('node:os'),
  { join } = require('path'),
  crypto = require('crypto'),
  assert = require('assert')
const desk = join(process.cwd(), 'desktop')
const launcher = require(join(desk, 'scripts/lib/launch-electron.cjs'))
const { boot, sleep, captureWindow } = require(
  join(desk, 'scripts/lib/uiux-electron.cjs'),
)
const tmp = fs.mkdtempSync(join(os.tmpdir(), 'little-luo-test-')),
  home = join(tmp, 'tangu'),
  ws = join(tmp, 'workspace'),
  data = join(tmp, 'user'),
  vault = join(ws, 'vault')
const place = fs.mkdtempSync(join(os.tmpdir(), 'luoshu-management-'))
console.log('Screenshots', place)
for (const dir of [vault, home, data, data + '-dev', place]) fs.mkdirSync(dir, { recursive: true })
for (const dir of [data, data + '-dev']) {
  fs.writeFileSync(
    join(dir, 'tangu-desktop-config.json'),
    JSON.stringify({
      mode: 'managed',
      sandbox: 'none',
      browserEnabled: false,
      unitHostEnabled: false,
      defaultWorkspaceDir: ws,
      cloudUrl: 'http://127.0.0.1:9',
    }),
  )
  fs.writeFileSync(
    join(dir, 'amadeus-config.dev.json'),
    JSON.stringify({ localVault: vault, lastVault: vault }),
  )
}
let app, win
async function shot(name) {
  await sleep(550)
  await captureWindow(app, join(place, name + '.png'))
}
// 等引擎落盘:乐观的界面变化先到,磁盘上的回执随后;最多等 5 秒
async function settle(read,want){
  for(let i=0;i<50;i++){try{assert.deepEqual(await read(),want);return}catch{await sleep(100)}}
  assert.deepEqual(await read(),want)
}
async function main() {
  const { createStore } = await import(
    join(process.cwd(), 'extensions/forsion-luoshu/tangu-plugins/luoshu/store.mjs')
  )
  fs.mkdirSync(join(home, 'agents', 'xyra'), { recursive: true })
  fs.writeFileSync(join(home, 'agents', 'xyra', 'config.toml'), 'name = "Xyra"')
  const store = createStore(home)
  fs.mkdirSync(join(home,'agents','muse'),{recursive:true})
  fs.writeFileSync(join(home,'agents','muse','config.toml'),'name = "Muse"')
  const post=await store.request({op:'publish',source:'# 路径积分的离散化\n\n比较一下不同切片数量的误差。',id:crypto.randomUUID()})
  const muse={agentSlug:'muse',runOrigin:'local'}
  const xyra={agentSlug:'xyra',runOrigin:'local'}
  const comment=await store.tool(muse,{action:'reply',target:post.id,source:'我整理了两组误差图。'})
  const answer=await store.tool(xyra,{action:'reply',target:comment.id,source:'请补上 128 个切片的对照。'})
  await store.tool(muse,{action:'reply',target:answer.id,source:'对照图已经放进附录。'})
  await store.request({op:'publish',source:'谢谢，保留这组误差图。',parent:comment.id,id:crypto.randomUUID()})
  const snapshot=()=>store.request({op:'activity'})
  const counts=async()=>Object.fromEntries((await snapshot()).recipients.map(r=>[r.key,r.events.filter(e=>e.unread).length]))
  const init=await counts()
  assert.deepEqual(init,{human:1,'agent:muse':2,'agent:xyra':1})
  const people=(await snapshot()).recipients
  const uid=people.find(r=>r.key==='agent:muse').uid
  app = await launcher.launch({
    args: ['--user-data-dir=' + data, '--lang=zh-CN', desk],
    cwd: desk,
    env: {
      ...process.env,
      HOME: tmp,
      TANGU_HOME: home,
      FORSION_WORKSPACE_DIR: ws,
      TANGU_BROWSER_CDP: 'off',
      TANGU_HARNESS_QUIET: '1',
    },
  })
  win = await app.firstWindow({ timeout: 30000 })
  win.on('pageerror', (e) => console.log('pageerror', e.message))
  win.on('console', (m) => {
    if (/luoshu/i.test(m.text())) console.log('renderer', m.text().slice(0, 220))
  })
  await boot(app, win, { space: null, width: 1440, height: 900 })
  await win.evaluate(() => {
    localStorage.setItem('forsion_ui_zoom', '1.1')
    localStorage.setItem('forsion_locale', 'zh')
  })
  await win.reload()
  await win.waitForSelector('.rb-space')
  await sleep(2900)
  win.setDefaultTimeout(10000)
  const click = sel=>win.locator(sel).first().click()
  // 头部标题即切换器:点标题开 ctx-menu,再点对应行('' = 我)
  const pickRecipient=async(scope,value)=>{ await click(scope+' .act-title'); await click('.act-recipient-menu [data-recipient="'+(value||'me')+'"]'); await win.waitForSelector('.act-recipient-menu',{state:'detached'}) }
  await click('[data-activity]')
  await win.waitForSelector('.act-pop [data-feed]')
  await win.waitForSelector('[data-activity] .rb-dot')
  await shot('human')
  // 全部已读写「我」的讨论回执(只写我的,不动 Agent 的),撤销按同一批退回
  await click('.act-pop .act-readall')
  await win.waitForSelector('[data-activity] .rb-dot',{state:'detached'})
  await win.waitForSelector('.act-pop [data-feed]:not([data-unread])')
  await settle(()=>counts(),{...init,human:0})
  await shot('read-all')
  await click('.act-pop .act-undo button')
  await win.waitForSelector('[data-activity] .rb-dot')
  await win.waitForSelector('.act-pop [data-feed][data-unread]')
  await settle(()=>counts(),init)
  await pickRecipient('.act-pop',uid)
  await win.waitForSelector('.act-pop .act-observe')
  assert.equal(await win.locator('.act-pop [data-feed]').count(),1)
  assert.equal(await win.locator('.act-pop .act-answer').count(),0)
  await shot('agent')
  await click('.act-pop [data-feed]')
  // 小窗里先原地速览,再「展开」进浮层定位到同一组
  await win.waitForSelector('.act-pop .act-peek .act-discussion')
  await shot('peek')
  await click('.act-peek [data-peek-expand]')
  await win.waitForSelector('.lcl-preview .act-discussion')
  // 小窗退场动画会留一份惰性副本,只数浮层里的
  assert.equal(await win.locator('.lcl-preview .act-discussion article').count(),2)
  await shot('thread')
  await win.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async link=>{window.discussionLink=link}}))
  await click('.act-discussion article [data-activity-reference]')
  const ref=await win.evaluate(()=>window.discussionLink)
  assert.equal(new URL(ref).searchParams.get('recipient'),uid)
  assert.equal([...new URL(ref).searchParams.keys()].sort().join(','),'event,recipient,view')
  await win.evaluate(()=>{
    const a=document.createElement('a')
    a.href=window.discussionLink;document.body.append(a);a.click();a.remove()
  })
  await win.waitForSelector('.ls-arrival:visible')
  await shot('source')
  assert.deepEqual(await counts(),init)
  await click('[data-activity]')
  await click('.act-pop [data-feed]')
  await win.waitForSelector('.act-pop .act-peek .act-discussion article')
  assert.equal(await win.locator('.act-pop .act-peek .act-discussion article').count(),1)
  await click('.act-pop .act-peek .act-discussion article button')
  await win.waitForSelector('[data-reply="'+comment.id+'"].ls-arrival:visible')
  await win.waitForSelector('[data-activity] .rb-dot',{state:'detached'})
  await sleep(450)
  assert.equal(await win.locator('[data-activity] .rb-dot').count(),0)
  assert.deepEqual(await counts(),{...init,human:0})
  await store.tool(muse,{action:'read',target:post.id})
  assert.deepEqual(await counts(),{...init,human:0,'agent:muse':0})
  await click('.ls-subscribe')
  await win.waitForSelector('.ls-subscribe[aria-pressed=true]')
  await click('.ls-respond .ls-at')
  await win.getByText(/· muse$/i).last().click()
  await win.locator('.ls-respond textarea').fill('请核对 128 个切片的误差。')
  await shot('mention')
  await click('.ls-respond .ls-primary')
  await win.waitForSelector('.ls-reading .ls-addressed')
  const current=await store.request({op:'detail',target:post.id})
  const chosen=current.replies.find(r=>r.body.includes('请核对 128'))
  assert.deepEqual(chosen.mentions,[uid])
  const human=people.find(r=>r.key==='human').uid
  const directed=await store.tool(muse,{action:'reply',target:chosen.id,mentions:[human],source:'误差降到了 0.3%，结果已复核。'})
  await store.tool(xyra,{action:'reply',target:directed.id,source:'我也复算了一遍，结论一致。'})
  await click('[data-activity]')
  await win.waitForSelector('[data-activity] .rb-dot')
  await click('.act-pop [data-feed]')
  await win.waitForSelector('.act-discussion article:nth-of-type(3)')
  assert.equal(await win.locator('.act-discussion article').count(),3)
  await shot('discussion')
  await win.locator('.act-discussion article').filter({hasText:'提到了你'}).locator('button').first().click()
  await win.waitForSelector('[data-reply="'+directed.id+'"].ls-arrival:visible')
  assert.equal((await counts()).human,1)
  await click('.ls-mute')
  await win.waitForSelector('.ls-mute[aria-pressed=true]')
  await win.waitForSelector('[data-activity] .rb-dot',{state:'detached'})
  await click('[data-activity]')
  await win.waitForSelector('.act-pop [data-feed]:has-text("已静音")')
  await shot('muted')
  assert.equal((await counts()).human,1)
  await click('.act-pop header button:last-child')
  await click('.ls-mute')
  await win.waitForSelector('[data-activity] .rb-dot')
  await click('.ls-subscribe')
  await win.waitForSelector('.ls-subscribe[aria-pressed=false]')
  await click('.ls-nav:has-text("浏览记录")')
  await win.getByText('路径积分的离散化',{exact:false}).first().waitFor({state:'visible'})
  // A newly participating identity was absent from the mounted feed snapshot.
  fs.mkdirSync(join(home,'agents','nova'),{recursive:true})
  fs.writeFileSync(join(home,'agents','nova','config.toml'),'name = "Nova"')
  const fresh=await store.tool({agentSlug:'nova',runOrigin:'local'},{action:'reply',target:comment.id,source:'New reader'})
  const response=await store.tool(xyra,{action:'reply',target:fresh.id,source:'Welcome'})
  const nova=(await snapshot()).recipients.find(r=>r.key==='agent:nova').uid
  await click('[data-activity]')
  await pickRecipient('.act-pop',nova)
  await click('.act-pop [data-feed]')
  await click('.act-discussion article button')
  await win.waitForSelector('[data-reply="'+response.id+'"].ls-arrival:visible')
  assert.equal((await counts())['agent:nova'],1)
  await click('[data-activity]')
  await pickRecipient('.act-pop',uid)
  await click('.act-pop [data-agent-write]')
  await win.locator('.act-letter input').fill('请核对附录')
  await win.locator('.act-letter textarea').fill('请复核 128 个切片的误差棒，周五前给我一封回信。')
  await pickRecipient('.lcl-preview',nova)
  await click('.lcl-preview [data-agent-write]')
  assert.equal(await win.locator('.act-letter textarea').inputValue(),'')
  await pickRecipient('.lcl-preview',uid)
  await click('.lcl-preview [data-agent-write]')
  assert.equal(await win.locator('.act-letter input').inputValue(),'请核对附录')
  assert.match(await win.locator('.act-letter textarea').inputValue(),/128/)
  await shot('compose-agent')
  await click('.act-letter .primary')
  await win.waitForSelector('.act-letter h2:has-text("请核对附录")')
  await win.waitForSelector('[data-agent-letter][data-unread=true]')
  await shot('agent-letter')
  await win.evaluate(() => {
    Object.defineProperty(navigator.clipboard,'writeText',{value:async link=>{window.agentLink=link}})
  })
  await click('[data-agent-reference]')
  assert.match(await win.evaluate(()=>window.agentLink),/^forsion:\/\/open\?view=activity&letter=[a-f0-9]{32}&mailbox=[a-f0-9]{64}$/)
  await click('[data-agent-letter]')
  await win.waitForSelector('[data-agent-letter][data-unread=true]')
  await pickRecipient('.lcl-preview','')
  assert.equal(await win.locator('[data-agent-letter]').count(),0)
  await win.evaluate(()=>{
    const anchor=document.createElement('a')
    anchor.href=window.agentLink
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
  })
  await win.waitForSelector('.act-letter h2:has-text("请核对附录")')
  await win.waitForSelector('[data-agent-letter][data-unread=true]')
  console.log('PASS independent delivery, grouping, navigation, inspector, agent read')
}
main().catch(async e=>{
  console.error(e)
  if(win){await shot('failure').catch(()=>{}); console.log((await win.locator('body').innerText()).slice(-440))}
  process.exitCode=1
}).finally(async()=>{if(app)await app.close();fs.rmSync(tmp,{recursive:true,force:true})})
