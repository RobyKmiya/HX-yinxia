// 音匣 · 播放引擎在线验收（真跑真听不见，但能量到位置/延迟）
// 前置：应用已启动且带 remote-debugging-port（data/cdp-port 里有端口）
// 用法：node scripts/test-player-live.mjs [port]
import { writeFileSync } from 'node:fs'

const PORT = process.argv[2] || '9223'
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && !t.url.includes('#lyric-window') && !t.url.includes('#mini-window'))
if (!page) {
  console.error('未找到主窗口页面目标')
  process.exit(1)
}
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.onopen = res
  ws.onerror = () => rej(new Error('WebSocket 连接失败'))
})
let seq = 0
const evaluate = (expression) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    const onMsg = (ev) => {
      const d = JSON.parse(ev.data)
      if (d.id !== id) return
      ws.removeEventListener('message', onMsg)
      if (d.error) return reject(new Error(d.error.message))
      if (d.result?.exceptionDetails) return reject(new Error(d.result.exceptionDetails.text + ' ' + (d.result.exceptionDetails.exception?.description || '')))
      resolve(d.result?.result?.value)
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
  })

const ok = (c, m) => {
  console.log(c ? 'PASS' : 'FAIL', m)
  if (!c) process.exitCode = 1
}

// 打包后的页面拿不到 __stores 时给出明确提示
const ready = await evaluate('!!(window.__stores && window.__stores.engine)')
if (!ready) {
  console.error('页面还没有 __stores/engine 钩子（旧版本构建？）')
  process.exit(1)
}

// ---------------- 1. 引擎A 连续三首：位置必须一直推进（旧版第 3 首会卡死） ----------------
const aRun = await evaluate(`
(async () => {
  const st = window.__stores, p = st.player
  const rows = [...st.library.rows].filter(r => ['mp3','wav','flac','m4a'].includes((r.format||'').toLowerCase()))
  const picks = rows.slice(0, 3)
  const log = []
  p.playTracks(picks, 0)
  for (let i = 0; i < 3; i++) {
    // 等这一首真的在走
    let moved = false, base = -1
    for (let k = 0; k < 40; k++) {
      await new Promise(r => setTimeout(r, 100))
      const pos = p.position
      if (base < 0) base = pos
      else if (pos > base + 0.15) { moved = true; break }
    }
    log.push({ n: i + 1, title: p.current?.title, moved, engine: window.__yx.diag().engine })
    if (i < 2) { await p.next(); await new Promise(r => setTimeout(r, 600)) }
  }
  return log
})()
`)
for (const r of aRun) ok(r.moved, `引擎A 第 ${r.n} 首（${r.title}）位置正常推进`)

// ---------------- 2. tick 频率（5Hz → 60fps 的回归锁） ----------------
const tick = await evaluate(`
(async () => {
  const eng = window.__stores.engine
  let n = 0
  const orig = eng.onTick
  eng.onTick = (p, d) => { n++; orig(p, d) }
  await new Promise(r => setTimeout(r, 2000))
  eng.onTick = orig
  return Math.round(n / 2)
})()
`)
ok(tick >= 30, `位置刷新 ${tick}/s（≥30，旧版是 5）`)

// ---------------- 3. 引擎A seek：UI 反映要快 ----------------
const aSeek = await evaluate(`
(async () => {
  const st = window.__stores, p = st.player, eng = st.engine
  const target = (p.duration || 5) * 0.5
  const t0 = performance.now()
  eng.seek(target)
  for (let i = 0; i < 100; i++) {
    await new Promise(r => setTimeout(r, 10))
    if (!p.seeking && Math.abs(p.position - target) < 0.3) return Math.round(performance.now() - t0)
  }
  return -1
})()
`)
ok(aSeek >= 0 && aSeek < 300, `引擎A seek 反映 ${aSeek}ms（<300）`)

// ---------------- 4. 引擎B（DSD）：seek 时 UI 必须亮「跳转中」，且最终真到位 ----------------
const bRun = await evaluate(`
(async () => {
  const st = window.__stores, p = st.player, eng = st.engine
  const dsd = [...st.library.rows].find(r => (r.format||'').toLowerCase() === 'dsf')
  if (!dsd) return { skip: true }
  p.playTracks([dsd], 0)
  for (let i = 0; i < 60; i++) { await new Promise(r => setTimeout(r, 100)); if (window.__yx.diag().opLatencyMs > 0) break }
  const firstSound = window.__yx.diag().opLatencyMs
  await new Promise(r => setTimeout(r, 1200))
  const target = window.__yx.diag().duration * 0.5
  const baseFrames = Math.round(target * window.__yx.diag().sampleRate)
  const t0 = performance.now()
  eng.seek(target)
  let sawSeeking = false, arrive = -1
  for (let i = 0; i < 200; i++) {
    await new Promise(r => setTimeout(r, 25))
    if (p.seeking) sawSeeking = true
    if (window.__yx.diag().bSamples > baseFrames + 4800) { arrive = Math.round(performance.now() - t0); break }
  }
  return { firstSound, sawSeeking, arrive, pos: Math.round(window.__yx.diag().position), target: Math.round(target) }
})()
`)
if (bRun.skip) {
  console.log('SKIP 引擎B（库里没有 DSD）')
} else {
  ok(bRun.firstSound > 0 && bRun.firstSound < 1500, `DSD 首声 ${bRun.firstSound}ms（<1500）`)
  ok(bRun.sawSeeking, 'DSD seek 期间 UI 亮「跳转中」（不再假装已到位）')
  ok(bRun.arrive > 0 && Math.abs(bRun.pos - bRun.target) < 5, `DSD seek 真实到位 ${bRun.arrive}ms，位置 ${bRun.pos}/${bRun.target}`)
}

// ---------------- 5. 暂停时 seek 不能自己开播 ----------------
const pausedSeek = await evaluate(`
(async () => {
  const st = window.__stores, p = st.player
  if (p.playing) p.toggle()
  await new Promise(r => setTimeout(r, 300))
  const wasPaused = !window.__yx.diag().playing
  st.engine.seek(5)
  await new Promise(r => setTimeout(r, 1500))
  return { wasPaused, stillPaused: !window.__yx.diag().playing }
})()
`)
ok(pausedSeek.wasPaused && pausedSeek.stillPaused, '暂停状态下 seek 不会自动开播')

ws.close()
console.log(process.exitCode ? 'PLAYER LIVE FAIL' : 'PLAYER LIVE PASS')
