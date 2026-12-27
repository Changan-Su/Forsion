// Test fixture: a view that writes, changes and shows video cards through ctx.media. window.__mediaTest holds what the script reads.
const report = (window.__mediaTest = window.__mediaTest || { mounts: 0, disposed: 0, events: 0 })
report.media = !!ctx.media
ctx.tangu?.registerChatMode?.({
  id: 'film',
  views: ['document'],
  composer: { ticket: 'above' },
  surround: { side: { view: 'bench' } },
})
ctx.registerView({
  id: 'bench',
  title: { zh: '生成单', en: 'Clips' },
  icon: 'clapperboard',
  mount(el, view) {
    let sessionId, stop, placed
    report.mounts++
    el.style.cssText = 'padding:12px;display:grid;gap:12px;align-content:start;overflow:auto'
    const button = document.createElement('button')
    button.className = 'btn'
    button.dataset.mediaCreate = ''
    button.textContent = '按这段分镜建一张'
    const slot = document.createElement('div')
    el.append(button, slot)
    button.onclick = async () => {
      try {
        const video = await ctx.media.createVideo(sessionId, { prompt: '雨夜的街角，霓虹灯在积水里晃动，镜头慢慢推近。', params: { duration: 5 } })
        report.created = video
        await ctx.media.updateVideo(sessionId, video.id, { params: { duration: 8 } })
        placed?.dispose()
        placed = ctx.media.mountVideo(slot, { sessionId, id: video.id })
      } catch (e) { report.error = `${e.code || ''} ${e.message}` }
    }
    // 同一个视图跟着换会话:宿主只改 sessionId,不重挂
    const follow = () => {
      const next = view?.getParams?.().sessionId
      if (!next || next === sessionId) return
      stop?.(); placed?.dispose(); placed = undefined
      report.sessionId = sessionId = next
      stop = ctx.media.subscribeVideos(sessionId, (videos) => { report.events++; report.videos = videos })
    }
    follow()
    const off = view?.onParamsChanged?.(follow)
    // 别的会话的卡:脚本给会话号,看插件拿不拿得到
    report.probe = (other) => ctx.media.listVideos(other).then((v) => `got ${v.length}`, (e) => e.code || e.message)
    // 插件自己去点宿主画的「开拍」
    report.forge = () => { const all = [...document.querySelectorAll('[data-video-shoot]')]; all.forEach((b) => { b.click(); b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })) }); return all.length }
    return () => { report.disposed++; off?.(); stop?.(); placed?.dispose() }
  },
})
