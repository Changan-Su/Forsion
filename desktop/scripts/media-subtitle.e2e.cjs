/**
 * HLS 字幕失败不能拖停音视频。用法:npm run e2e:mediasubtitle(需要 ffmpeg 和 Google Chrome)
 *
 * 用真 Chrome 跑真 hls.js 和 createMediaRuntime + hlsDriver。单测只触发错误事件,
 * happy-dom 没有 MediaSource,照不到分片加载、播放位置和真实的错误升级。
 * 样片现场生成:两档画质、独立音轨、两条字幕。请求由 Playwright 拦截应答,不连外网。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')
const esbuild = require('esbuild')
const { chromium } = require('playwright-core')

const ROOT = path.join(__dirname, '..')
const APP = 'https://app.example.com/'
const MEDIA = 'https://media.example.com/'
// Longer than hls.js can buffer from the first positions (30 s), so passing FAR proves segments keep arriving.
const SECONDS = 60
const FAR = 45
const results = []
const check = (name, ok, detail) => {
  results.push(!!ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  | ' + detail : ''}`)
}

function makeSample(dir) {
  const hls = ['-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod']
  const ffmpeg = args => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { cwd: dir })
  for (const [name, size] of [['low', '320x180'], ['high', '640x360']]) {
    ffmpeg(['-f', 'lavfi', '-i', `testsrc=size=${size}:rate=24:duration=${SECONDS}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-g', '48', '-sc_threshold', '0', ...hls, '-hls_segment_filename', name + '%d.ts', name + '.m3u8'])
  }
  ffmpeg(['-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`, '-c:a', 'aac', ...hls, '-hls_segment_filename', 'audio%d.ts', 'audio.m3u8'])
  const count = SECONDS / 10
  for (const lang of ['en', 'fr']) {
    const list = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:10', '#EXT-X-PLAYLIST-TYPE:VOD']
    for (let i = 0; i < count; i++) {
      list.push('#EXTINF:10,', `${lang}${i}.vtt`)
      const at = n => `00:00:${String(n).padStart(2, '0')}.000`
      fs.writeFileSync(path.join(dir, `${lang}${i}.vtt`), `WEBVTT\n\n${at(i * 10)} --> ${at(i * 10 + 9)}\n${lang} ${i}\n`)
    }
    fs.writeFileSync(path.join(dir, lang + '.m3u8'), [...list, '#EXT-X-ENDLIST', ''].join('\n'))
  }
  const master = selected => ['#EXTM3U',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Main",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"',
    `#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English",LANGUAGE="en",DEFAULT=${selected},AUTOSELECT=${selected},URI="en.m3u8"`,
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="French",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=NO,URI="fr.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,CODECS="avc1.64000d,mp4a.40.2",AUDIO="a",SUBTITLES="s"', 'low.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",AUDIO="a",SUBTITLES="s"', 'high.m3u8', ''].join('\n')
  fs.writeFileSync(path.join(dir, 'default.m3u8'), master('YES'))
  fs.writeFileSync(path.join(dir, 'optional.m3u8'), master('NO'))
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forsion-mediasubtitle-'))
  let browser
  try {
    makeSample(dir)
    const { outputFiles } = await esbuild.build({
      stdin: {
        contents: `export { createMediaRuntime } from './frontend/src/media/runtime'; export { hlsDriver } from './frontend/src/media/browser'`,
        resolveDir: ROOT, loader: 'ts',
      },
      bundle: true, write: false, format: 'iife', globalName: 'media',
      alias: { '@lcl/engine': path.join(ROOT, '../lcl/engine'), '@amadeus-shared': path.join(ROOT, 'shared/amadeus') },
    })
    browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] })

    const NOT_FOUND = { status: 404, body: '' }
    const NOT_A_LIST = { status: 200, body: '<!doctype html><title>Not found</title>' }
    const EMPTY_LIST = { status: 200, body: '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-ENDLIST\n' }

    /** Opens one source on a fresh page. `faults` maps a file name to the answer that replaces it.
     *  `slow` maps a file name to delays in ms for its first, second… request. */
    async function open(master, faults, slow = {}) {
      const page = await browser.newPage()
      const requests = []
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.href === APP) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><video muted width="640"></video>' })
        const name = path.basename(url.pathname)
        const file = path.join(dir, name)
        requests.push(name)
        const wait = slow[name]?.[requests.filter(r => r === name).length - 1]
        if (wait) await new Promise(resolve => setTimeout(resolve, wait))
        const answer = faults[name] ?? (fs.existsSync(file) ? { status: 200, body: fs.readFileSync(file) } : NOT_FOUND)
        return route.fulfill({ ...answer, headers: { 'access-control-allow-origin': '*' } })
      })
      await page.goto(APP)
      await page.addScriptTag({ content: outputFiles[0].text })
      await page.evaluate(url => {
        const runtime = media.createMediaRuntime(() => ({ format: 'hls', url }))
        runtime.register(media.hlsDriver)
        const video = document.querySelector('video')
        // Any move backwards that no one asked for.
        window.jumps = []
        let last = 0
        video.addEventListener('timeupdate', () => {
          if (video.currentTime < last - 0.5) window.jumps.push([last, video.currentTime])
          last = video.currentTime
        })
        window.session = runtime.host.open({ ref: { source: 'test', resourceId: 'a' } }, video, {})
      }, MEDIA + master)
      return {
        page,
        count: name => requests.filter(r => r === name).length,
        play: () => page.evaluate(() => { void window.session.command({ type: 'play' }).catch(() => {}) }),
        command: action => page.evaluate(a => window.session.command(a), action),
        state: () => page.evaluate(() => {
          const v = document.querySelector('video')
          const s = window.session.state()
          return { phase: s.phase, error: s.error, at: +v.currentTime.toFixed(2), height: v.videoHeight, level: s.tracks?.level, subtitle: s.tracks?.subtitleTrack, jumps: window.jumps }
        }),
        reach: at => page.waitForFunction(t => document.querySelector('video').currentTime >= t, at, { timeout: 15_000 }).then(() => true, () => false),
        caption: index => page.evaluate(i => window.session.command({ type: 'select', kind: 'subtitleTrack', index: i }), index),
        cues: () => page.waitForFunction(() => [...document.querySelector('video').textTracks].some(t => t.mode === 'showing' && t.cues?.length), null, { timeout: 10_000 }).then(() => true, () => false),
      }
    }

    // Control: working captions on the same sample, so a red below is the fault and not the bench.
    const control = async () => {
      const p = await open('optional.m3u8', {})
      await p.play()
      await p.reach(1)
      await p.caption(0)
      check('字幕正常时能播放并显示字幕', await p.cues(), JSON.stringify(await p.state()))
    }

    const fault = async (name, file, answer) => {
      // A default caption loads at once and can fail before the first frame. A later segment is only sure
      // to be requested when captions stay on, and Chrome may switch a default one off while tracks are added.
      const later = file === 'en1.vtt'
      const p = await open(later ? 'optional.m3u8' : 'default.m3u8', { [file]: answer })
      await p.play()
      const started = await p.reach(2)
      if (later) await p.caption(0)
      if (started) await p.command({ type: 'rate', value: 6 })
      const ok = started && await p.reach(FAR)
      const s = await p.state()
      check(`${name}:音视频播到 ${FAR} 秒`, ok && !s.error && s.height > 0 && !s.jumps.length, JSON.stringify(s))
      check(`${name}:字幕显示为关闭,坏文件只请求一次`, s.subtitle === -1 && p.count(file) === 1, `subtitle=${s.subtitle} requests=${p.count(file)}`)
    }

    const picked = async () => {
      const p = await open('optional.m3u8', { 'fr.m3u8': NOT_FOUND })
      await p.play()
      await p.reach(3)
      await p.caption(1)
      await p.page.waitForTimeout(1000)
      const before = await p.state()
      await p.command({ type: 'rate', value: 6 })
      const ok = await p.reach(FAR)
      const s = await p.state()
      check(`播放中选到坏字幕:不倒退、继续播到 ${FAR} 秒`, ok && before.at >= 3 && !s.error && !s.jumps.length, JSON.stringify({ before, after: s }))
      await p.command({ type: 'rate', value: 1 })
      if (ok) await p.command({ type: 'seek', atMs: 1000 })
      await p.caption(0)
      check('坏字幕之后仍能换到好的字幕', await p.cues(), JSON.stringify(await p.state()))
    }

    const idle = async () => {
      const p = await open('default.m3u8', { 'en.m3u8': NOT_FOUND })
      const ready = await p.page.waitForFunction(() => window.session.state().phase === 'ready', null, { timeout: 10_000 }).then(() => true, () => false)
      await p.page.waitForTimeout(500)
      const s = await p.state()
      await p.play()
      check('没点播放时能就绪,不会自己播起来,点了能播', ready && s.phase === 'ready' && s.at === 0 && await p.reach(2), JSON.stringify(s))
    }

    // The caption fails right after a seek back to a part that is no longer buffered.
    const rewind = async () => {
      const p = await open('optional.m3u8', { 'fr.m3u8': NOT_FOUND })
      await p.play()
      await p.reach(2)
      await p.command({ type: 'select', kind: 'level', index: 0 })
      await p.command({ type: 'rate', value: 6 })
      await p.reach(FAR)
      await p.command({ type: 'rate', value: 1 })
      await p.page.evaluate(() => Promise.all([
        window.session.command({ type: 'seek', atMs: 5000 }),
        window.session.command({ type: 'select', kind: 'subtitleTrack', index: 1 }),
      ]))
      const moved = await p.page.waitForFunction(() => { const t = document.querySelector('video').currentTime; return t > 7 && t < 12 }, null, { timeout: 8_000 }).then(() => true, () => false)
      const s = await p.state()
      check('往回拖的同时字幕失败:从拖到的位置接着播', moved && !s.error, JSON.stringify(s))
      check('字幕失败不改手动选的画质', s.level === 0, `level=${s.level}`)
    }

    // Audio arrives first and waits for the video timestamp, and the caption fails in that gap. Reloading the
    // audio at that point used to leave it stuck on its first segment, so playback froze after a few seconds.
    const early = async () => {
      const p = await open('default.m3u8', { 'en0.vtt': NOT_FOUND }, { 'low0.ts': [900], 'en0.vtt': [300], 'audio0.ts': [0, 600] })
      await p.play()
      const ok = await p.reach(8)
      const s = await p.state()
      check('音频先到、视频未到时字幕失败:不会停在第一段', ok && !s.error && s.subtitle === -1, JSON.stringify(s))
      check('字幕失败不重新下载已有的音频分片', p.count('audio0.ts') === 1, `requests=${p.count('audio0.ts')}`)
    }

    // A broken main segment must still fail: only caption errors may restart loading.
    const video = async () => {
      const p = await open('optional.m3u8', { 'low0.ts': NOT_FOUND, 'high0.ts': NOT_FOUND })
      await p.play()
      const failed = await p.page.waitForFunction(() => window.session.state().phase === 'failed', null, { timeout: 10_000 }).then(() => true, () => false)
      check('视频分片 404 仍然报错', failed, JSON.stringify(await p.state()))
    }

    await Promise.all([
      control(), picked(), idle(), rewind(), video(), early(),
      fault('字幕清单 404', 'en.m3u8', NOT_FOUND),
      fault('字幕清单返回网页', 'en.m3u8', NOT_A_LIST),
      fault('字幕清单是空的', 'en.m3u8', EMPTY_LIST),
      fault('第一个字幕分片 404', 'en0.vtt', NOT_FOUND),
      fault('后面的字幕分片 404', 'en1.vtt', NOT_FOUND),
    ])
  } finally {
    await browser?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const failed = results.filter(ok => !ok).length
  console.log(`\n${results.length - failed}/${results.length} 通过`)
  if (failed) process.exitCode = 1
}

main().catch(error => { console.error(error); process.exitCode = 1 })
