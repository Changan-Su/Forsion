/** Actual OS mouse input. Dedicated GitHub runner only; never mocks cursor or resize IPC. */
const assert=require('node:assert/strict'), fs=require('node:fs'), os=require('node:os'), path=require('node:path')
const {execFile}=require('node:child_process'), {promisify}=require('node:util')
const electron=require('./lib/launch-electron.cjs')
const {startStubEngine}=require('./lib/stub-engine.cjs')
const {skipOnboarding}=require('./lib/skip-onboarding.cjs')
const run=promisify(execFile), pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const ROOT=path.resolve(__dirname,'..'), output=path.join(ROOT,'outputs/mini-native-windows')
async function main() {
  if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||
    process.env.GITHUB_WORKFLOW!=='probe-windows-mini-native'||process.env.GITHUB_JOB!=='native-mini'||
    !process.env.RUNNER_TEMP) throw new Error('Requires the dedicated GitHub-hosted Windows Mini job')
  fs.mkdirSync(output,{recursive:true})
  const captures=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'forsion-mini-native-frames-'))
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'forsion-mini-native-')), userData=path.join(home,'userdata')
  const stub=await startStubEngine(), checks=[]
  const check=(name,ok,details,continueOnFailure=false)=>{
    checks.push({name,ok:!!ok,details})
    console.log((ok?'PASS ':'FAIL ')+name)
    if(!continueOnFailure) assert.ok(ok,name+': '+JSON.stringify(details))
  }
  const native=async(action,args=[])=>run('powershell.exe',['-NoProfile','-NonInteractive','-STA','-File',path.join(__dirname,'lib/mini-native-input.ps1'),'-Action',action,...args],{windowsHide:true,timeout:30000})
  for(const dir of [userData,userData+'-dev']) {
    fs.mkdirSync(dir,{recursive:true})
    fs.writeFileSync(path.join(dir,'tangu-desktop-config.json'),JSON.stringify({mode:'external',backendUrl:stub.url,token:'mini-native',cloudUrl:'http://127.0.0.1:9',browserEnabled:false,unitHostEnabled:false}))
  }
  let app,mini,fixture
  try {
    app=await electron.launch({args:['--user-data-dir='+userData,'--lang=en-US',ROOT],cwd:ROOT,
      env:{...process.env,TANGU_HOME:home,TANGU_BACKEND_URL:stub.url,FORSION_TEST_DESKTOP:'',TANGU_HARNESS_QUIET:'0'}})
    const win=await app.firstWindow()
    check('real application exits onboarding',await skipOnboarding(win))
    if (process.env.FORSION_MINI_STATIONARY_ONLY==='1') {
      await win.evaluate(()=>localStorage.setItem('forsion_theme_pref','light'))
      await app.evaluate(({ BrowserWindow, ipcMain })=>{
        const records=globalThis.__startupMiniTrace=[]
        for (const channel of ['window:miniReady','window:miniFreeResizePainted']) {
          ipcMain.prependListener(channel,(event,id)=>{
            const window=BrowserWindow.fromWebContents(event.sender)
            if(!window?.webContents.getURL().includes('window=mini')) return
            records.push({channel,id,time:Date.now(),bounds:window.getContentBounds(),visible:window.isVisible()})
          })
        }
      })
    }
    const openCalendar=()=>win.evaluate(()=>window.tangu.openMini({spaceId:'calendar'}))
    const waitForMini=async()=>{
      for(let i=0;i<200;i++){
        const opened=app.windows().find(w=>!w.isClosed()&&w.url().includes('window=mini'))
        if(opened) return opened
        await pause(50)
      }
    }
    await openCalendar()
    mini=await waitForMini()
    assert.ok(mini,'Real Mini window exists')
    await mini.locator('.mini-todo .amx-todo').waitFor({timeout:30000})
    if (process.env.FORSION_MINI_STATIONARY_ONLY==='1') {
      await mini.waitForFunction(()=>document.documentElement.dataset.mode==='light')
      await verifyInitialBacking(app,mini,native,captures,check,async ()=>{
        await openCalendar()
        return waitForMini()
      })
      console.log(checks.filter(result=>result.ok).length+'/'+checks.length+' checks passed')
      if(checks.some(result=>!result.ok)) process.exitCode=1
      return
    }
    await mini.evaluate(()=>localStorage.setItem('forsion_theme_pref','light'))
    await mini.reload()
    await mini.locator('.mini-todo .amx-todo').waitFor({timeout:30000})
    await mini.waitForFunction(()=>document.documentElement.dataset.mode==='light')
    const receipt=await app.evaluate(({screen,app,BrowserWindow})=>{
      const main=BrowserWindow.getAllWindows().find(w=>!w.webContents.getURL().includes('window=mini'))
      const primary=screen.getPrimaryDisplay(),area=primary.workArea
      main.setBounds({x:area.x,y:area.y,width:area.width,height:area.height});main.show()
      return {windows:process.getSystemVersion(),electron:process.versions.electron,version:app.getVersion(),displays:screen.getAllDisplays(),main:main.getNativeWindowHandle().readBigUInt64LE().toString(),area,displayBounds:primary.bounds,displayScale:primary.scaleFactor}
    })
    fs.writeFileSync(path.join(output,'runtime.json'),JSON.stringify({commit:process.env.GITHUB_SHA,...receipt},null,2))
    fixture=JSON.parse((await native('fixture')).stdout.trim())
    fs.writeFileSync(path.join(output,'foreground-fixture.json'),JSON.stringify(fixture,null,2))
    const geometry=async()=>{
      const nativeState=await app.evaluate(({BrowserWindow})=>{
        const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('window=mini'))
        return {client:w.getContentBounds(),hwnd:w.getNativeWindowHandle().readBigUInt64LE().toString(),zoom:w.webContents.getZoomFactor(),focused:w.isFocused(),visible:w.isVisible()}
      })
      const {client,zoom}=nativeState
      const card=await mini.locator('.mini-card-shell').boundingBox()
      assert.ok(card,'The painted Mini must have an observable logical rectangle')
      return {...nativeState,bounds:{x:client.x+Math.round(card.x*zoom),y:client.y+Math.round(card.y*zoom),
        width:Math.round(card.width*zoom),height:Math.round(card.height*zoom)}}
    }
    const place=async(width=340,height=340)=>{
      await app.evaluate(({BrowserWindow},b)=>{
        const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('window=mini'))
        w.hide()
        w.setContentBounds(b)
        // The fixture bypasses the product layout setter. Its new compact
        // viewport must not inherit the preceding test's smaller region.
        w.setShape([])
        w.showInactive()
      },{x:receipt.area.x+200,y:receipt.area.y+100,width,height})
      await pause(350)
    }
    await mini.evaluate(()=>{
      window.__nativeEdges=[]
      for(const type of ['pointerdown','pointermove','pointerup']) document.addEventListener(type,e=>{
        if(type==='pointermove'&&!e.buttons)return
        window.__nativeEdges.push({type,trusted:e.isTrusted,edge:e.target.closest('.mini-card-edge')?.dataset.edge,x:e.screenX,y:e.screenY,buttons:e.buttons})
      },true)
    })
    const drag=async(edge,move,name,visualFixture,verifyHandoff=false,quickResize=false)=>{
      if(visualFixture) {
        await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).focus(),visualFixture.id)
        check(name+' owns the foreground before mouse down',
          (await native('foreground',['-Window',visualFixture.hwnd])).stdout.trim()==='True')
      } else await native('activate',['-Window',fixture.hwnd])
      const before=await geometry()
      check(name+' starts with Mini inactive',!before.focused,before)
      const target=mini.locator('.mini-card-edge[data-edge="'+edge+'"]'), box=await target.boundingBox()
      const point=edge.length===1?{x:box.x+box.width/2,y:box.y+box.height/2}:
        {x:edge.includes('w')?box.x+box.width-2:box.x+2,y:edge.includes('n')?box.y+box.height-2:box.y+2}
      check(name+' shows the correct resize cursor',await target.evaluate(el=>getComputedStyle(el).cursor)===(edge.length===1?(edge==='s'||edge==='n'?'ns-resize':'ew-resize'):(edge==='ne'||edge==='sw'?'nesw-resize':'nwse-resize')))
      const x=Math.round(point.x*before.zoom),y=Math.round(point.y*before.zoom)
      const {dx,dy}=typeof move==='function'?move(before.bounds,x+before.client.x-before.bounds.x,y+before.client.y-before.bounds.y):move
      const start=await mini.evaluate(()=>window.__nativeEdges.length)
      const frameDir=path.join(captures,name)
      if(verifyHandoff) await app.evaluate(({BrowserWindow},hwnd)=>{
        const owner=BrowserWindow.getAllWindows().find(w=>w.getNativeWindowHandle().readBigUInt64LE().toString()===hwnd)
        if(!owner) throw Error('Missing owner for native geometry tracing')
        const rows=[], restore=[]
        for(const name of ['setContentBounds','setShape']) {
          const original=owner[name]
          owner[name]=function(value) {
            const beginNs=Number(process.hrtime.bigint())
            try { return original.call(this,value) }
            finally { rows.push({name,beginNs,endNs:Number(process.hrtime.bigint()),value}) }
          }
          restore.push(()=>{delete owner[name]})
        }
        globalThis.__miniNativeGeometry={rows,dispose:()=>restore.forEach(fn=>fn())}
      },before.hwnd)
      let frames,geometryTrace
      try {
        const trace=await native('drag',['-Window',before.hwnd,'-X',String(x),'-Y',String(y),'-Dx',String(dx),'-Dy',String(dy),
          ...(visualFixture?['-FrameDir',frameDir,'-BackdropWindow',visualFixture.hwnd,'-VisibleRegion']:[]),
          ...(verifyHandoff?['-VerifyHandoff']:[]),...(quickResize?['-QuickResize']:[])])
        if(visualFixture) frames=JSON.parse(trace.stdout.trim())
      } finally {
        if(visualFixture&&fs.existsSync(frameDir)) fs.cpSync(frameDir,path.join(output,name),{recursive:true})
        if(verifyHandoff) geometryTrace=await app.evaluate(()=>{
          const trace=globalThis.__miniNativeGeometry
          trace.dispose()
          delete globalThis.__miniNativeGeometry
          return trace.rows
        })
      }
      await pause(450)
      const after=await geometry(), events=await mini.evaluate(start=>window.__nativeEdges.slice(start),start)
      check(name+' receives trusted down, held moves and up on the first gesture',
        events.some(e=>e.type==='pointerdown'&&e.trusted&&e.edge===edge)&&events.filter(e=>e.type==='pointermove'&&e.trusted&&e.buttons===1).length>=2&&events.some(e=>e.type==='pointerup'&&e.trusted),events)
      if(visualFixture) {
        const held=events.findLast(e=>e.type==='pointermove'&&e.trusted&&e.buttons===1)
        const end=frames.find(frame=>frame.phase==='released')
        check(name+' still delivers native held movement at the end of the gesture',
          held&&end&&closeEnough(held.x*receipt.displayScale,end.cursorX)&&closeEnough(held.y*receipt.displayScale,end.cursorY),
          {held,end},true)
      }
      fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify({before,after,events,frames,geometryTrace},null,2))
      return {before:before.bounds,after:after.bounds,frames,hwnd:Number(before.hwnd)}
    }
    const closeEnough=(a,b)=>Math.abs(a-b)<=2
    for(const edge of ['s','n','e','w','se','sw','ne','nw']) {
      await place()
      const dx=edge.includes('e')?50:edge.includes('w')?-50:0,dy=edge.includes('s')?40:edge.includes('n')?-40:0
      const {before:b,after:a}=await drag(edge,{dx,dy},'edge-'+edge)
      const expected={x:b.x+(edge.includes('w')?dx:0),y:b.y+(edge.includes('n')?dy:0),width:b.width+(edge.includes('w')?-dx:dx),height:b.height+(edge.includes('n')?-dy:dy)}
      check('native '+edge+' resize anchors the opposite edge and follows the pointer',Object.keys(expected).every(k=>closeEnough(a[k],expected[k])),{before:b,after:a,expected})
      const kept=await geometry();await pause(300)
      check('native '+edge+' release keeps the chosen bounds',JSON.stringify(kept.bounds)===JSON.stringify((await geometry()).bounds))
    }
    await place()
    const small=await drag('se',{dx:-200,dy:-220},'minimum')
    check('actual inward gesture clamps at 260 by 160',small.after.width===260&&small.after.height===160,small)
    await place()
    const large=await drag('se',{dx:450,dy:500},'maximum')
    check('actual outward gesture reaches maximum width and work area bottom',large.after.width===640&&closeEnough(large.after.y+large.after.height,receipt.area.y+receipt.area.height)&&large.after.x===large.before.x&&large.after.y===large.before.y,large)
    // One dark, owned native window covers the capture area behind the Mini on
    // the exclusive runner. Screenshot each sample from the Windows desktop,
    // because the renderer cannot see stale or clipped compositor frames.
    const visualFixture=await app.evaluate(async ({BrowserWindow},area)=>{
      const w=new BrowserWindow({...area,frame:false,show:false,backgroundColor:'#161820'})
      await w.loadURL('data:text/html,<body style="margin:0;background:%23161820">')
      w.show()
      return { id:w.id,hwnd:w.getNativeWindowHandle().readBigUInt64LE().toString() }
    },receipt.area)
    const visuallyWhole=frame=>frame.clearBackdrop&&frame.roundedCorners===4&&frame.filledSides===4&&frame.lightInterior>=23
    const headerAligned=frame=>frame.leftHeaderInk>=30&&frame.rightHeaderInk>=30
    const handoffFrames=({before,after,frames})=>{
      const isBacking=(width,height)=>width>Math.round(Math.max(before.width,after.width)*receipt.displayScale)&&
        height>Math.round(Math.max(before.height,after.height)*receipt.displayScale)
      // Preserve the sample straddling the transition and also require the
      // first independent copy already in the new native viewport.
      const crossing=(samples,match)=>samples.find(frame=>match(frame.clientWidth,frame.clientHeight)||
        match(frame.nextClientWidth,frame.nextClientHeight))
      const inViewport=(samples,match)=>samples.find(frame=>match(frame.clientWidth,frame.clientHeight)&&
        match(frame.nextClientWidth,frame.nextClientHeight))
      const firstBacking=crossing(frames,isBacking)
      const backed=inViewport(frames,isBacking)
      return {firstBacking,backed}
    }
    const coveredHandoffs=frames=>Object.values(frames).every(frame=>frame?.coverMatchesCard&&visuallyWhole(frame)&&headerAligned(frame))
    const checkCoveredInput=(name,{frames,hwnd})=>{
      // A capture can cross bounds or region changes while the passive cover
      // stays visible. Its screen-space center is still a valid point to hit-test.
      const samples=frames.filter(frame=>frame.phase!=='before'&&frame.coverCenterReadNs)
      check(`${name} keeps the visible cover center on the Mini during viewport handoffs`,
        samples.length>0&&samples.every(frame=>frame.coverCenterHit===hwnd),
        {owner:hwnd,samples:samples.length,wrongOwner:samples.filter(frame=>frame.coverCenterHit!==hwnd)},true)
    }
    const backingDuringDrag=stable=>{
      const active=stable.filter(frame=>frame.phase==='drag'||frame.phase==='clamped')
      const start=active.findIndex(frame=>frame.width<frame.clientWidth&&frame.height<frame.clientHeight)
      const reserved=start<0?[]:active.slice(start)
      const widths=new Set(reserved.filter(frame=>frame.phase==='drag').map(frame=>frame.width)).size
      const clients=[...new Set(reserved.map(frame=>[frame.clientX,frame.clientY,frame.clientWidth,frame.clientHeight].join(',')))]
      return { samples:reserved.length,widths,clients }
    }
    try {
      for(const direction of ['minimum','maximum']) {
        const inward=direction==='minimum'
        await (inward ? place(500,460) : place(290,300))
        const toLimit=(bounds,x,y)=>{
          const rightLimit=inward?bounds.x+260:bounds.x+640
          const bottomLimit=inward?bounds.y+160:Math.min(bounds.y+900,receipt.area.y+receipt.area.height)
          const screenRight=receipt.displayBounds.x+receipt.displayBounds.width
          const screenBottom=receipt.displayBounds.y+receipt.displayBounds.height
          const endX=inward?rightLimit-36:Math.min(rightLimit+36,screenRight-10)
          const endY=inward?bottomLimit-36:Math.min(bottomLimit+26,screenBottom-10)
          assert.ok(inward||(endX-rightLimit>=16&&endY-bottomLimit>=16),'Actual display has to permit pointer travel beyond both clamps')
          return {dx:endX-(bounds.x+x),dy:endY-(bounds.y+y)}
        }
        const {before,after,frames}=await drag('se',toLimit,direction+'-compositor',visualFixture)
        const stable=frames.filter(frame=>frame.stableGeometry)
        const first=stable.find(frame=>frame.phase==='before'),last=stable.findLast(frame=>frame.phase==='released')
        const held=frames.filter(frame=>frame.phase==='clamped')
        const moving=stable.filter(frame=>frame.phase==='drag')
        const active=frames.filter(frame=>frame.phase==='drag'||frame.phase==='clamped')
        const backing=backingDuringDrag(stable)
        // GDI may spend longer on its first capture before any mouse movement.
        const intervals=active.slice(1).map((frame,i)=>({gap:frame.timeMs-active[i].timeMs, sampleDuration:active[i].durationMs}))
        const slowest=intervals.sort((a,b)=>b.gap-a.gap)[0]
        const gap=slowest?.gap??0
        const physicalWidth=Math.round((inward?260:640)*receipt.displayScale)
        const physicalHeight=Math.round((inward?160:Math.min(900,receipt.area.y+receipt.area.height-before.y))*receipt.displayScale)
        check(direction+' compositor has a bright rounded Mini surrounded by a dark fixture before resizing',first&&visuallyWhole(first),first,true)
        check(direction+' reaches the expected resize limit',
          inward ? after.width===260&&after.height===160 : after.width===640&&closeEnough(after.y+after.height,receipt.area.y+receipt.area.height),after)
        check(direction+' stays at its final size and position while the pointer moves beyond both axes',
          last&&closeEnough(last.width,physicalWidth)&&closeEnough(last.height,physicalHeight)&&held.length>=12&&
          new Set(held.map(frame=>frame.cursorX)).size>1&&new Set(held.map(frame=>frame.cursorY)).size>1&&held.every(frame=>
            frame.width===last.width&&frame.height===last.height&&frame.x===last.x&&frame.y===last.y&&
              (inward ? frame.cursorX<frame.x+frame.width-8&&frame.cursorY<frame.y+frame.height-8 :
                frame.cursorX>frame.x+frame.width+8&&frame.cursorY>frame.y+frame.height+8)),held)
        check(direction+' timestamped independent compositor samples observe the moving native card',
          frames.length>=40&&moving.length>=12&&new Set(moving.map(frame=>frame.width)).size>=5&&gap<=65,
          {samples:frames.length,moving:moving.length,gap,slowest},true)
        check(direction+' active gesture keeps one native backing size around the changing visible region',
          backing.widths>=5&&backing.clients.length===1,backing,true)
        check(direction+' stable-geometry compositor samples show filled sides and rounded corner contours',
          last&&stable.length>=frames.length*.75&&stable.every(visuallyWhole),stable.filter(frame=>!visuallyWhole(frame)),true)
        check(direction+' keeps both ToDo header capsules inside each stable compositor frame',
          stable.length>0&&stable.every(headerAligned),stable.filter(frame=>!headerAligned(frame)),true)
      }
      await place()
      const northwest=await drag('nw',{dx:-120,dy:-60},'northwest-compositor',visualFixture,true)
      const {before,after,frames,hwnd}=northwest
      const firstRelease=frames.find(frame=>frame.phase==='released')
      const originalWindow=frames.filter(frame=>frame.phase!=='released'||(firstRelease&&frame.timeMs-firstRelease.timeMs<200))
      const stable=originalWindow.filter(frame=>frame.stableGeometry)
      const backing=backingDuringDrag(stable)
      check('northwest compositor follows the pointer while both opposite edges stay anchored',
        closeEnough(after.x,before.x-120)&&closeEnough(after.y,before.y-60)&&
        closeEnough(after.x+after.width,before.x+before.width)&&closeEnough(after.y+after.height,before.y+before.height),
        {before,after},true)
      check('northwest keeps moving painted edges within one fixed backing with the correct visible position',
        backing.widths>=5&&backing.clients.length===1&&stable.length>=originalWindow.length*.75&&stable.every(visuallyWhole),
        {samples:frames.length,backing,bad:stable.filter(frame=>!visuallyWhole(frame))},true)
      check('northwest keeps both ToDo header capsules in place through the native viewport handoffs',
        stable.length>0&&stable.every(headerAligned),stable.filter(frame=>!headerAligned(frame)),true)
      const handoffs=handoffFrames(northwest)
      const active=frames.filter(frame=>frame.stableGeometry&&frame.coverHwnd)
      const lastCovered=frames.findLastIndex(frame=>frame.coverHwnd)
      const settled=lastCovered<0?[]:frames.slice(lastCovered+1).filter(frame=>frame.phase==='released'&&frame.stableGeometry)
      check('the production cover protects the first two opening handoff samples',coveredHandoffs(handoffs),handoffs,true)
      check('production covers do not focus or intercept Windows input',
        active.length>=2&&active.every(frame=>frame.hitOwner===hwnd)&&
          active.every(frame=>frames.every(sample=>sample.foreground!==frame.coverHwnd)),
        {active:active.map(frame=>({phase:frame.phase,cover:frame.coverHwnd,focus:frame.foreground,hit:frame.hitOwner}))},true)
      checkCoveredInput('northwest drag',northwest)
      check('production cover is cleared while the released card retains its painted backing',
        settled.length>=2&&settled.every(frame=>!frame.coverHwnd&&visuallyWhole(frame)&&headerAligned(frame))&&
          frames[lastCovered].timeMs-firstRelease.timeMs<=350&&settled.every(frame=>frame.clientX===handoffs.backed?.clientX&&
            frame.clientY===handoffs.backed?.clientY&&frame.clientWidth===handoffs.backed?.clientWidth&&frame.clientHeight===handoffs.backed?.clientHeight),
        {firstRelease,lastCover:frames[lastCovered],settled},true)
      await place()
      const quickHandle=(await geometry()).hwnd
      await app.evaluate(({BrowserWindow,ipcMain},hwnd)=>{
        const owner=BrowserWindow.getAllWindows().find(w=>w.getNativeWindowHandle().readBigUInt64LE().toString()===hwnd)
        if(!owner) throw Error('Missing owner for quick release observation')
        const channel='window:miniResize'
        const trace=globalThis.__quickMiniRelease={
          bounds:null,
          dispose:()=>ipcMain.removeListener(channel,observe),
        }
        function observe(event,edge) {
          if(event.sender!==owner.webContents||edge!==null) return
          trace.bounds=owner.getContentBounds()
          trace.dispose()
        }
        ipcMain.prependListener(channel,observe)
      },quickHandle)
      let quick,releaseBounds
      try {
        quick=await drag('nw',{dx:-72,dy:-48},'northwest-quick-release',visualFixture,true,true)
      } finally {
        releaseBounds=await app.evaluate(()=>{
          const trace=globalThis.__quickMiniRelease
          trace.dispose()
          delete globalThis.__quickMiniRelease
          return trace.bounds
        })
      }
      const quickHandoffs=handoffFrames(quick)
      const quickWindow=quick.frames.filter(frame=>frame.stableGeometry)
      const quickCovered=quickWindow.filter(frame=>frame.coverHwnd)
      const quickSettled=quickWindow.at(-1)
      // A capture can start with the button held and finish in the backing
      // viewport after release. The release IPC independently observes the old bounds.
      check('quick northwest release keeps the new painted viewport and clears its cover',
        releaseBounds&&Object.keys(quick.before).every(key=>releaseBounds[key]===quick.before[key])&&
        quickHandoffs.firstBacking?.phaseAfter==='released'&&quickHandoffs.backed?.phase==='released'&&
        coveredHandoffs(quickHandoffs)&&quickCovered.every(frame=>frame.hitOwner===quick.hwnd)&&
        quickWindow.every(frame=>visuallyWhole(frame)&&headerAligned(frame))&&quickSettled&&!quickSettled.coverHwnd&&
        closeEnough(quick.after.x,quick.before.x-72)&&closeEnough(quick.after.y,quick.before.y-48)&&
        closeEnough(quick.after.x+quick.after.width,quick.before.x+quick.before.width)&&
        closeEnough(quick.after.y+quick.after.height,quick.before.y+quick.before.height),
        {handoffs:quickHandoffs,before:quick.before,releaseBounds,after:quick.after,
          bad:quickWindow.filter(frame=>!visuallyWhole(frame)||!headerAligned(frame)),
          wrongOwner:quickCovered.filter(frame=>frame.hitOwner!==quick.hwnd),quickSettled},true)
      checkCoveredInput('quick northwest release',quick)
    } finally {
      await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id)?.destroy(),visualFixture.id)
    }
    await place()
    const inward=await drag('s',{dx:0,dy:-80},'bottom-inward')
    check('actual upward bottom-edge drag shortens only the height',inward.after.x===inward.before.x&&inward.after.y===inward.before.y&&inward.after.width===inward.before.width&&closeEnough(inward.after.height,inward.before.height-80),inward)
    await pause(300)
    check('upward bottom-edge release keeps the chosen size',JSON.stringify(inward.after)===JSON.stringify((await geometry()).bounds))
    await place()
    await mini.evaluate(()=>localStorage.setItem('forsion_ui_zoom','1.1'));await mini.reload()
    await mini.locator('.mini-todo .amx-todo').waitFor()
    // Reload resets the passive observer, so reinstall it for the independent zoom case.
    await mini.evaluate(()=>{window.__nativeEdges=[];for(const type of ['pointerdown','pointermove','pointerup'])document.addEventListener(type,e=>{if(type!=='pointermove'||e.buttons)window.__nativeEdges.push({type,trusted:e.isTrusted,edge:e.target.closest('.mini-card-edge')?.dataset.edge,buttons:e.buttons,x:e.screenX,y:e.screenY})},true)})
    check('110 percent uses the actual stored UI zoom',await mini.evaluate(()=>Math.abs(parseFloat(getComputedStyle(document.body).zoom)-1.1)<0.001))
    const zoomed=await drag('s',{dx:0,dy:60},'zoom-110')
    check('110 percent native bottom drag tracks screen coordinates',closeEnough(zoomed.after.height,zoomed.before.height+60)&&zoomed.after.y===zoomed.before.y,zoomed)
    await mini.screenshot({path:path.join(output,'zoom-110.png')})
    await mini.evaluate(()=>{window.__miniControlClicks=[];document.addEventListener('click',e=>window.__miniControlClicks.push({trusted:e.isTrusted,label:e.target.closest('button')?.getAttribute('aria-label')}),true)})
    const nativeClick=async locator=>{
      const geo=await geometry(),box=await locator.boundingBox()
      assert.ok(box,'Native control must have actual bounds')
      await native('click',['-Window',geo.hwnd,'-X',String(Math.round((box.x+box.width/2)*geo.zoom)),'-Y',String(Math.round((box.y+box.height/2)*geo.zoom))])
    }
    const showMain=mini.getByRole('button',{name:'Show in main panel',exact:true})
    const showLabel=await showMain.getAttribute('aria-label')
    await nativeClick(showMain)
    await win.waitForFunction(()=>!!document.querySelector('.amx-todo'))
    check('native main-panel button receives a trusted click',await mini.evaluate(label=>window.__miniControlClicks.some(e=>e.trusted&&e.label===label),showLabel))
    const mainForeground=(await native('foreground',['-Window',receipt.main])).stdout.trim()==='True'
    check('native main-panel button focuses the visible exact ToDo surface',mainForeground&&await win.locator('.amx-todo').first().isVisible())
    const kept=(await geometry()).bounds
    const closeMini=async()=>{
      await nativeClick(mini.locator('.mini-card-close'))
      for(let i=0;i<60&&!mini.isClosed();i++) await pause(50)
      return mini.isClosed()
    }
    check('native close button closes Mini without resize interception',await closeMini())
    await openCalendar()
    mini=await waitForMini()
    assert.ok(mini,'Opening the same calendar should recreate Mini')
    await mini.locator('.mini-todo .amx-todo').waitFor()
    const reopened=(await geometry()).bounds
    check('native close and reopening the same calendar retain the exact resized dimensions',
      kept.width===reopened.width&&kept.height===reopened.height,{kept,reopened},true)
    fs.writeFileSync(path.join(output,'native-reopen.json'),JSON.stringify({target:{spaceId:'calendar'},kept,reopened},null,2))
    await mini.screenshot({path:path.join(output,'native-reopened.png')})
    assert.ok(await closeMini(),'No targeted Mini should be open before testing the global shortcut')
    // The global shortcut can create the default entity. Minimize the main
    // surface whose activation was verified so it cannot cover Notepad.
    await app.evaluate(({BrowserWindow},handle)=>BrowserWindow.getAllWindows().find(w=>w.getNativeWindowHandle().readBigUInt64LE().toString()===handle).minimize(),receipt.main)
    await pause(300)
    await native('hotkey',['-Window',fixture.hwnd])
    mini=await waitForMini()
    assert.ok(mini,'Native global shortcut reopens Mini')
    await mini.locator('.mini-todo .amx-todo').waitFor()
    const shortcut=await geometry()
    check('native Ctrl Shift M visibly reopens the real Mini from another app',!mini.isClosed()&&shortcut.visible,shortcut)
    await mini.screenshot({path:path.join(output,'native-shortcut.png')})
    await native('capture',['-Path',path.join(output,'desktop-final.png')])
    console.log(checks.filter(result=>result.ok).length+'/'+checks.length+' checks passed')
    if(checks.some(result=>!result.ok)) process.exitCode=1
  } catch(error) {
    await native('capture',['-Path',path.join(output,'failure-desktop.png')]).catch(()=>{})
    throw error
  } finally {
    fs.writeFileSync(path.join(output,'results.json'),JSON.stringify({checks},null,2))
    if(fixture)await run('taskkill.exe',['/PID',String(fixture.pid),'/T','/F'],{windowsHide:true,timeout:10000}).catch(()=>{})
    if(app) {
      const child=app.process()
      await Promise.race([app.close().catch(()=>{}),pause(8000)])
      if(child.exitCode===null)await run('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:10000}).catch(()=>{})
    }
    await stub.close()
  }
}

async function verifyInitialBacking(app,mini,native,captures,check,reopen) {
  const card=mini.locator('.mini-card-shell')
  const geometry=()=>app.evaluate(({BrowserWindow,screen})=>{
    const window=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('window=mini'))
    const client=window.getContentBounds()
    const hwnd=window.getNativeWindowHandle().readBigUInt64LE().toString()
    const display=screen.getDisplayMatching(client)
    return {client,hwnd,zoom:window.webContents.getZoomFactor(),scale:display.scaleFactor,area:display.workArea,visible:window.isVisible()}
  })
  let startupGeometry=await geometry()
  const readyAt=Date.now()+3000
  while (!startupGeometry.visible&&Date.now()<readyAt) {
    await pause(50)
    startupGeometry=await geometry()
  }
  const bootTrace=await app.evaluate(()=>globalThis.__startupMiniTrace)
  const startup={...startupGeometry,bootTrace,renderer:await mini.evaluate(()=>({
    innerWidth,innerHeight,visibility:document.visibilityState,zoom:devicePixelRatio,style:document.querySelector('.mini-card-shell')?.getAttribute('style'),
  }))}
  fs.writeFileSync(path.join(output,'startup.json'),JSON.stringify(startup,null,2))
  check('real Mini shows its initial layout inside the prepared backing',
    startup.visible&&!!startup.renderer.style&&bootTrace.some(item=>item.channel==='window:miniFreeResizePainted'&&!item.visible),startup)
  const backdrop=await app.evaluate(async ({BrowserWindow,screen})=>{
    const window=new BrowserWindow({...screen.getPrimaryDisplay().workArea,frame:false,show:false,backgroundColor:'#161820'})
    await window.loadURL('data:text/html,<body style="margin:0;background:%23161820">')
    window.show()
    return {id:window.id,hwnd:window.getNativeWindowHandle().readBigUInt64LE().toString()}
  })
  await mini.evaluate(()=>{
    window.__fixedNativeInputs=[]
    for(const event of ['pointerdown','pointermove','pointerup','click']) document.addEventListener(event,e=>{
      if(event==='pointermove'&&!e.buttons)return
      window.__fixedNativeInputs.push({event,trusted:e.isTrusted,edge:e.target.closest('.mini-card-edge')?.dataset.edge})
    },true)
  })
  try {
    const scenario=async (name,fast)=>{
      await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id).focus(),backdrop.id)
      check(name+' starts with the dark control in the foreground',
        (await native('foreground',['-Window',backdrop.hwnd])).stdout.trim()==='True')
      const before=await geometry(), initial=await card.boundingBox()
      const edge=await mini.locator('.mini-card-edge[data-edge="nw"]').boundingBox()
      const x=Math.round((edge.x+edge.width-2)*before.zoom),y=Math.round((edge.y+edge.height-2)*before.zoom)
      await mini.evaluate(()=>{window.__fixedNativeInputs.length=0})
      const dir=path.join(captures,name)
      const delta=fast?[-42,-13]:[-58,-16]
      const trace=await native('drag',['-Window',before.hwnd,'-X',String(x),'-Y',String(y),'-Dx',String(delta[0]),'-Dy',String(delta[1]),
        '-FrameDir',dir,'-BackdropWindow',backdrop.hwnd,'-VisibleRegion','-VerifyHandoff',...(fast?['-QuickResize']:[])])
      fs.cpSync(dir,path.join(output,name),{recursive:true})
      const frames=JSON.parse(trace.stdout.trim())
      await pause(450)
      const after=await geometry(), final=await card.boundingBox()
      const active=frames.filter(frame=>frame.phase!=='before')
      const stable=active.filter(frame=>frame.stableGeometry)
      const last=stable.findLast(frame=>frame.phase==='released')
      const first=frames.find(frame=>frame.phase==='before'&&frame.stableGeometry)
      const events=await mini.evaluate(()=>window.__fixedNativeInputs)
      fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify({before,after,initial,final,frames,events},null,2))
      check(name+' preserves the native window before, during, and after the first real drag',
        before.visible&&after.visible&&JSON.stringify(before.client)===JSON.stringify(after.client)&&
        active.length>0&&frames.every(frame=>frame.clientX===frames[0].clientX&&frame.clientY===frames[0].clientY&&
          frame.clientWidth===frames[0].clientWidth&&frame.clientHeight===frames[0].clientHeight&&
          frame.nextClientWidth===frame.clientWidth&&frame.nextClientHeight===frame.clientHeight),
        {before,after})
      check(name+' receives trusted down, held motion and release',
        events.some(e=>e.event==='pointerdown'&&e.trusted&&e.edge==='nw')&&
        events.filter(e=>e.event==='pointermove'&&e.trusted).length>=2&&events.some(e=>e.event==='pointerup'&&e.trusted),events)
      check(name+' stays rounded, painted and clickable without a covering window',
        first&&Math.abs(first.width-initial.width*before.zoom*before.scale)<=2&&
        Math.abs(first.height-initial.height*before.zoom*before.scale)<=2&&
        last&&active.every(frame=>frame.hitOwner===Number(before.hwnd)&&!frame.coverHwnd)&&
        stable.every(frame=>frame.roundedCorners===4&&frame.filledSides===4),
        {misses:active.filter(frame=>frame.hitOwner!==Number(before.hwnd)),last})
      check(name+' keeps the opposite corner anchored and expands the actual card',
        final.width>initial.width+10&&final.height>initial.height+4&&
        Math.abs(final.x+final.width-initial.x-initial.width)<=2&&Math.abs(final.y+final.height-initial.y-initial.height)<=2,
        {initial,final})
      await native('click',['-Window',after.hwnd,'-X',String(Math.round((final.x+final.width/2)*after.zoom)),
        '-Y',String(Math.round((final.y+final.height/2)*after.zoom))])
      check(name+' receives a trusted real click after the gesture',
        await mini.evaluate(()=>window.__fixedNativeInputs.some(e=>e.event==='click'&&e.trusted)))
    }
    await scenario('startup-northwest-slow',false)
    await scenario('same-backing-northwest-quick',true)
    if (process.env.GITHUB_REF_NAME==='codex/qa-23-title-rebase-candidate') {
      await verifyTitleMoveThenResize(mini,geometry,backdrop,native,captures,check)
      return
    }
    await mini.keyboard.press('Control+p')
    const search=mini.locator('.amx-qf')
    await search.waitFor({timeout:5000})
    const logical=await card.boundingBox(), popover=await search.boundingBox()
    check('Quick Find remains inside the logical card after native resizing',
      popover.x>=logical.x&&popover.x+popover.width<=logical.x+logical.width+1&&
        popover.y>=logical.y&&popover.y+popover.height<=logical.y+logical.height+1,
      {logical,popover})
    await mini.keyboard.press('Escape')
    await search.waitFor({state:'hidden'})
    const dragTitle=async(dx,dy)=>{
      const state=await geometry(),bar=await mini.locator('.mini-card-chrome').boundingBox()
      await native('drag',['-Window',state.hwnd,'-X',String(Math.round((bar.x+bar.width*.55)*state.zoom)),
        '-Y',String(Math.round((bar.y+bar.height/2)*state.zoom)),'-Dx',String(dx),'-Dy',String(dy)])
    }
    const startDock=await geometry()
    const toRight=startDock.area.x+startDock.area.width-(startDock.client.x+Math.round((logical.x+logical.width)*startDock.zoom))-4
    await dragTitle(toRight,80)
    await mini.waitForFunction(()=>{
      const mini=document.querySelector('.mini-card-shell')
      const transform=getComputedStyle(mini).transform
      return transform!=='none'&&new DOMMatrix(transform).m41>mini.getBoundingClientRect().width-20
    },undefined,{timeout:4500})
    const docked=await geometry()
    await native('capture',['-Path',path.join(output,'stationary-dock-collapsed.png')])
    await native('hover',['-Window',docked.hwnd,'-X',String(docked.client.width-6),'-Y',String(Math.round(docked.client.height/2))])
    await mini.waitForFunction(()=>{
      const transform=getComputedStyle(document.querySelector('.mini-card-shell')).transform
      return transform==='none'||Math.abs(new DOMMatrix(transform).m41)<2
    },undefined,{timeout:4500})
    await dragTitle(-70,0)
    await pause(550)
    const undocked=await geometry(),afterDock=await card.boundingBox()
    check('the native dock can collapse, open from the handle, and release the card when dragged away',
      undocked.hwnd===docked.hwnd&&undocked.client.x<docked.client.x-50&&
      Math.abs(afterDock.width-logical.width)<=2&&Math.abs(afterDock.height-logical.height)<=2,
      {startDock,docked,undocked,logical,afterDock})
    await native('capture',['-Path',path.join(output,'stationary-dock-released.png')])
    const nativeBeforeClose=await geometry(),close=await mini.locator('.mini-card-close').boundingBox()
    await native('click',['-Window',nativeBeforeClose.hwnd,'-X',String(Math.round((close.x+close.width/2)*nativeBeforeClose.zoom)),
      '-Y',String(Math.round((close.y+close.height/2)*nativeBeforeClose.zoom))])
    for(let i=0;i<60&&!mini.isClosed();i++) await pause(50)
    check('the close button works in the retained card',mini.isClosed())
    const opened=await reopen()
    const reopenedCard=opened.locator('.mini-card-shell')
    await reopenedCard.waitFor({timeout:30000})
    await opened.waitForFunction(()=>document.querySelector('.mini-card-shell')?.style.width)
    const actual=await reopenedCard.boundingBox()
    check('the same Mini reopens at the saved logical dimensions',
      Math.abs(actual.width-logical.width)<=1&&Math.abs(actual.height-logical.height)<=1,{logical,actual})

    // A narrower card leaves more room to grow on its other side. Replay the
    // westward gesture that crossed the old viewport after an east-edge drag.
    const dragReopenedSide=async(edge,dx,frameDir)=>{
      const state=await geometry()
      const grip=await opened.locator('.mini-card-edge[data-edge="'+edge+'"]').boundingBox()
      const args=['-Window',state.hwnd,'-X',String(Math.round((grip.x+grip.width/2)*state.zoom)),
        '-Y',String(Math.round((grip.y+grip.height/2)*state.zoom)),'-Dx',String(dx),'-Dy','0']
      if(frameDir) args.push('-FrameDir',frameDir,'-BackdropWindow',backdrop.hwnd,'-VisibleRegion','-VerifyHandoff')
      const result=await native('drag',args)
      return frameDir?JSON.parse(result.stdout.trim()):[]
    }
    await dragReopenedSide('e',-100)
    await pause(450)
    const beforeOverflow=await geometry(),narrow=await reopenedCard.boundingBox()
    check('the first resize fits within the original backing and changes logical width',
      narrow.width<=actual.width-90, {actual,narrow,beforeOverflow})
    const oldLeft=Math.max(beforeOverflow.area.x,
      beforeOverflow.client.x+Math.round((narrow.x+actual.width)*beforeOverflow.zoom)-640)
    const delta=oldLeft-beforeOverflow.client.x-Math.round(narrow.x*beforeOverflow.zoom)-40
    const overflowFrames=path.join(captures,'resize-beyond-original-viewport')
    let frames
    try {
      frames=await dragReopenedSide('w',delta,overflowFrames)
    } finally {
      if(fs.existsSync(overflowFrames)) fs.cpSync(overflowFrames,path.join(output,'resize-beyond-original-viewport'),{recursive:true})
    }
    await pause(450)
    const afterOverflow=await geometry(),wide=await reopenedCard.boundingBox()
    const newLeft=afterOverflow.client.x+Math.round(wide.x*afterOverflow.zoom)
    const active=frames.filter(frame=>frame.phase!=='before')
    const initialFrame=frames.find(frame=>frame.phase==='before'&&frame.stableGeometry)
    const owner=Number(beforeOverflow.hwnd)
    const missed=active.filter(frame=>frame.hitOwner!==owner||frame.coverHwnd)
    fs.writeFileSync(path.join(output,'resize-beyond-original-viewport.json'),
      JSON.stringify({beforeOverflow,afterOverflow,narrow,wide,newLeft,oldLeft,delta,backdrop,frames},null,2))
    check('westward resize crosses the former viewport boundary while the native viewport stays fixed',
      newLeft<oldLeft-20&&afterOverflow.hwnd===beforeOverflow.hwnd&&wide.width>=narrow.width+35&&
      JSON.stringify(beforeOverflow.client)===JSON.stringify(afterOverflow.client)&&
      initialFrame&&active.every(frame=>frame.clientX===initialFrame.clientX&&frame.clientY===initialFrame.clientY&&
        frame.clientWidth===initialFrame.clientWidth&&frame.clientHeight===initialFrame.clientHeight&&
        frame.nextClientWidth===frame.clientWidth&&frame.nextClientHeight===frame.clientHeight),
      {beforeOverflow,afterOverflow,narrow,wide,newLeft,oldLeft,delta})
    check('every sampled center remains owned by the Mini through the reverse drag',
      active.length>0&&missed.length===0, {owner:beforeOverflow.hwnd,samples:active.length,missed})
    const stable=active.filter(frame=>frame.stableGeometry)
    check('the reverse drag keeps the rounded, painted card across stable samples',
      stable.length>0&&stable.every(frame=>frame.roundedCorners===4&&frame.filledSides===4), stable)
  } finally {
    await app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id)?.destroy(),backdrop.id)
  }
}

async function verifyTitleMoveThenResize(mini,geometry,backdrop,native,captures,check) {
  const name='title-move-then-east-resize'
  const card=mini.locator('.mini-card-shell')
  const before=await geometry()
  const initial=await card.boundingBox()
  const grip=await mini.locator('.mini-card-edge[data-edge="e"]').boundingBox()
  const title=await mini.locator('.mini-card-chrome').evaluate(bar=>{
    const r=bar.getBoundingClientRect()
    for (const fraction of [.55,.5,.6,.45,.65]) {
      const x=r.x+r.width*fraction,y=r.y+r.height/2
      const hit=document.elementFromPoint(x,y)
      if (hit===bar||hit&&bar.contains(hit)&&
        ['app-region','-webkit-app-region'].some(property=>getComputedStyle(hit).getPropertyValue(property)==='drag')) return {x,y}
    }
  })
  check('title move fixture has a real draggable title area and east grip',
    initial&&grip&&title&&before.scale===1&&before.zoom===1,{before,initial,grip,title})

  const titleDx=-Math.min(140,Math.floor(before.client.x+initial.x-before.area.x-36))
  // The two warm-up grips can place the card at the top docking threshold.
  // Move into the interior before the next resize; top docking compacts it.
  const titleDy=Math.min(70,Math.floor(before.area.y+before.area.height-before.client.y-initial.y-initial.height-36))
  const expectedLeft=before.client.x+initial.x+titleDx
  const targetWidth=Math.min(620,Math.floor(before.area.x+before.area.width-expectedLeft-24))
  const edgeDx=Math.round(targetWidth-initial.width)
  const expectedBackingRight=before.client.x+before.client.width+titleDx
  check('ordinary same-display move makes the legal widening cross the translated backing',
    titleDx<=-80&&titleDy>=32&&edgeDx>=80&&expectedLeft+targetWidth>expectedBackingRight+20,
    {before,initial,titleDx,titleDy,edgeDx,expectedLeft,expectedBackingRight,targetWidth})
  const arg=(name,value)=>['-'+name,String(Math.round(value))]
  const args=['-Window',before.hwnd,...arg('TitleX',title.x),...arg('TitleY',title.y),...arg('TitleDx',titleDx),
    ...arg('TitleDy',titleDy),
    ...arg('X',grip.x+grip.width/2),...arg('Y',grip.y+grip.height/2),...arg('AreaRight',before.area.x+before.area.width),
    ...arg('AnchorX',initial.x+initial.width/2),...arg('AnchorY',initial.y+initial.height/2)]
  const dir=path.join(captures,name)
  await mini.evaluate(()=>{window.__fixedNativeInputs.length=0})
  const rendererTimeline=[]
  let nativeDone=false
  const collectRenderer=(async()=>{
    while(!nativeDone&&rendererTimeline.length<240) {
      const started=Date.now()
      try {
        const state=await geometry(), box=await card.boundingBox()
        if(box) rendererTimeline.push({started,ended:Date.now(),state,box,absolute:{
          x:state.client.x+box.x,y:state.client.y+box.y,width:box.width,height:box.height,
        }})
      } catch(error) {
        rendererTimeline.push({started,ended:Date.now(),error:error.message})
      }
      await pause(30)
    }
  })()
  let trace
  try {
    const result=await native('move-resize',[...args,'-FrameDir',dir,'-BackdropWindow',backdrop.hwnd,'-VisibleRegion','-VerifyHandoff'])
    trace=JSON.parse(result.stdout.trim())
  } finally {
    nativeDone=true
    await collectRenderer
    fs.writeFileSync(path.join(output,name+'-renderer.json'),JSON.stringify(rendererTimeline,null,2))
    if(fs.existsSync(dir)) fs.cpSync(dir,path.join(output,name),{recursive:true})
    if(fs.existsSync(dir+'.title-settled.png')) fs.copyFileSync(dir+'.title-settled.png',path.join(output,name+'-title-settled.png'))
  }
  const after=await geometry(),final=await card.boundingBox()
  const events=await mini.evaluate(()=>window.__fixedNativeInputs)
  const gapMs=(trace.edgeDownNs-trace.titleReleasedNs)/1e6
  const settledMs=(trace.titleSettledNs-trace.titleReleasedNs)/1e6
  const actualBackingRight=trace.backingRight
  const oldRight=trace.translatedBackingRight
  const measuredLeft=trace.titleAfter.cardX
  const titleDxActual=trace.titleAfter.cardX-trace.titleBefore.cardX
  const titleDyActual=trace.titleAfter.cardY-trace.titleBefore.cardY
  const settledDom=rendererTimeline.filter(sample=>
    sample.started>=trace.titleSettledUtcMs&&sample.ended<trace.edgeDownUtcMs&&sample.state?.hwnd===before.hwnd&&
    Math.abs(sample.absolute.x-measuredLeft)<=2&&Math.abs(sample.absolute.y-trace.titleAfter.cardY)<=2&&
    Math.abs(sample.absolute.width-trace.titleAfter.cardWidth)<=2&&Math.abs(sample.absolute.height-trace.titleAfter.cardHeight)<=2)
  const active=trace.frames.filter(frame=>frame.beforeCapture?.clientReadNs>=trace.edgeDownNs)
  const first=trace.frames.findLast(frame=>frame.phase==='before'&&frame.stableGeometry&&
    frame.beforeCapture.clientReadNs<trace.edgeDownNs)
  const current=Number(before.hwnd)
  const beforeEast=trace.frames.filter(frame=>frame.beforeCapture?.clientReadNs<trace.edgeDownNs)
  const resizeFrames=active.filter(frame=>!first||frame.clientX!==first.clientX||frame.clientY!==first.clientY||
    frame.clientWidth!==first.clientWidth||frame.clientHeight!==first.clientHeight||
    frame.nextClientWidth!==frame.clientWidth||frame.nextClientHeight!==frame.clientHeight)
  const hitMisses=active.filter(frame=>frame.hitOwner!==current||frame.hitOwnerAgain!==current)
  const stable=active.filter(frame=>frame.stableGeometry)
  const badPaint=stable.filter(frame=>frame.roundedCorners!==4||frame.filledSides!==4||frame.lightInterior<23)
  const unstable=active.filter(frame=>!frame.stableGeometry)
  const unstablePaint=unstable.filter(frame=>frame.roundedCorners!==4||frame.filledSides!==4||frame.lightInterior<23)
  fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify({
    product:'3aa8e040113b8157f8b8904de9cf514eec56f30a',
    before,initial,after,final,expectedLeft,measuredLeft,oldRight,actualBackingRight,titleDx,titleDy,titleDxActual,titleDyActual,
    edgeDx:trace.eastDx,backdrop,events,gapMs,settledMs,trace,settledDom,
    first,beforeEast,resizeFrames,hitMisses,badPaint,unstable,unstablePaint,
  },null,2))

  const finalLeft=after.client.x+final.x,finalRight=finalLeft+final.width
  check('the moved logical card agrees with the native region and owned center hit before the east drag',
    settledDom.length>0&&trace.anchorOwner===Number(before.hwnd),
    {settledDom: settledDom.length,anchorOwner:trace.anchorOwner,titleBefore:trace.titleBefore,titleAfter:trace.titleAfter},true)
  check('the native title move and immediately following trusted east resize reach beyond the old viewport',
    titleDxActual < -75&&titleDyActual >=32&&settledMs>=0&&gapMs>settledMs&&gapMs<550&&
    trace.eastEndX>oldRight+20&&after.hwnd===before.hwnd&&
    JSON.stringify(after.area)===JSON.stringify(before.area)&&Math.abs(finalLeft-measuredLeft)<=6&&
    Math.abs(final.width-trace.targetWidth)<=8&&finalRight>oldRight+12&&
    events.some(event=>event.event==='pointerdown'&&event.trusted&&event.edge==='e')&&
    events.some(event=>event.event==='pointerup'&&event.trusted),
    {gapMs,settledMs,final,finalLeft,finalRight,oldRight,actualBackingRight,eastEndX:trace.eastEndX,events},true)
  check('the same Mini is back on its working-area viewport before pressing the east grip',
    first&&first.clientX===before.client.x&&first.clientY===before.client.y&&
    first.clientWidth===before.client.width&&first.clientHeight===before.client.height,
    {before:before.client,first,anchorX:trace.anchorX,anchorY:trace.anchorY},true)
  check('pre-press capture keeps the moved card hit owned during the title handoff',
    beforeEast.length>0&&beforeEast.every(frame=>frame.hitOwner===current&&frame.hitOwnerAgain===current),
    {owner:current,samples:beforeEast.length,misses:beforeEast.filter(frame=>frame.hitOwner!==current||frame.hitOwnerAgain!==current).length},true)
  check('the same native viewport stays stationary during the east resize after a title move',
    first&&active.length>0&&resizeFrames.length===0,
    {first,active:active.length,resizeFrames:resizeFrames.length},true)
  check('both native center hit queries still return the Mini through the title-move handoff',
    active.length>0&&hitMisses.length===0,
    {owner:current,backdrop:backdrop.hwnd,samples:active.length,missed:hitMisses.length},true)
  check('stable desktop samples remain filled and rounded through the title-move handoff',
    stable.length>0&&badPaint.length===0,
    {samples:stable.length,badPaint:badPaint.length,unstable:unstable.length,unstablePaint:unstablePaint.length},true)
}

main().catch(error=>{console.error(error);process.exitCode=1})
