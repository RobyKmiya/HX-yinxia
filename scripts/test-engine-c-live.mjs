// 音匣 · 引擎C（WASAPI 独占）在线验收：真应用内设置→开播→徽标/位置/回退
// 前置：应用已启动且带 remote-debugging-port（data/cdp-port 里有端口）
// 用法：node scripts/test-engine-c-live.mjs [port]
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

let pass = 0, fail = 0
const ok = (c, m) => {
  console.log(c ? '  ✓' : '  ✗', m)
  if (c) pass++
  else { fail++; process.exitCode = 1 }
}

const ready = await evaluate('!!(window.__stores && window.__stores.engine)')
if (!ready) {
  console.error('页面还没有 __stores/engine 钩子')
  process.exit(1)
}

console.log('[test-engine-c-live] 引擎C 应用内验收')

// 0) 侧车可用性 + 设备枚举（主进程真实 IPC）
const st0 = await evaluate(`window.yinxia.cStatus()`)
ok(st0.available === true, 'cStatus.available = true（侧车随包/工程就位）')
const devs = await evaluate(`window.yinxia.cDevices()`)
ok(Array.isArray(devs) && devs.length >= 1, `cDevices 枚举 ${devs.length} 台输出设备`)

// 1) 曲库就绪（已有曲目直接用；空库才灌 M1 样本目录，避免污染正式库）
const addRes = await evaluate(`
(async () => {
  let q = await window.yinxia.listTracks({ limit: 200 })
  if (q.total === 0) {
    await window.yinxia.addFolder('D:/DSH/yinxia/.smoke/samples-m1')
    for (let k = 0; k < 50; k++) {
      await new Promise(r => setTimeout(r, 100))
      q = await window.yinxia.listTracks({ limit: 200 })
      if (q.total >= 10) break
    }
  }
  return { total: q.total }
})()
`)
ok(addRes.total >= 1, `曲库就绪（${addRes.total} 首）`, JSON.stringify(addRes))

// 2) 选设备：声明格式能覆盖曲库里某首 wav/flac 的采样率
const pickRes = await evaluate(`
(async () => {
  const q = await window.yinxia.listTracks({ limit: 200 })
  const rows = q.rows.filter(r => ['wav','flac'].includes((r.format||'').toLowerCase()))
  if (!rows.length) return { error: 'no-pcm-track' }
  const devs = await window.yinxia.cDevices()
  for (const t of rows) {
    for (const d of devs) {
      const f = await window.yinxia.cFormats(d.id)
      const rate = t.sampleRate || 44100
      if ((f.formats || []).some(([r]) => r === rate)) return { id: d.id, name: d.name, title: t.title, format: t.format, rate }
    }
  }
  return { error: 'no-device-matches' }
})()
`)
if (pickRes.error) {
  console.log('  !', pickRes.error, '—— 跳过实播部分')
  process.exit(pass && !fail ? 0 : 1)
}
console.log('  · 目标:', pickRes.name, '@', pickRes.rate, 'Hz ←', pickRes.title)

// 3) 打开引擎C 设置（选目标设备）并播放
await evaluate(`
(async () => {
  const st = window.__stores, p = st.player
  await window.yinxia.saveSettings({ output: { engine: 'C', device: ${JSON.stringify(pickRes.id)}, dop: true, softVolume: true } })
  const s = await window.yinxia.getSettings()
  window.__yinxiaSettings = s
  p.applyAudioSettings()
  await p.playTracks([{ ...window.__stores.library.rows.find(r => r.title === ${JSON.stringify(pickRes.title)}) }], 0)
})()
`)
ok(true, `选定曲目 ${pickRes.title}（${pickRes.format}）`)

// 3) 位置推进 + 引擎徽标 = C
let engineSeenC = false
let posMoved = false
for (let k = 0; k < 50; k++) {
  await new Promise((r) => setTimeout(r, 100))
  const d = await evaluate(`window.__yx.diag()`)
  if (d.engine === 'C') engineSeenC = true
  if (d.engine === 'C' && d.position > 0.05) { posMoved = true; break }
}
ok(engineSeenC, 'engine === C（独占开播成功）')
ok(posMoved, '位置流推进（position > 0.05s）')
const diag1 = await evaluate(`window.__yx.diag()`)
console.log('  · diag:', JSON.stringify({ engine: diag1.engine, position: diag1.position, cRate: diag1.cRate, cDop: diag1.cDop, cBase: diag1.cBase }))
ok(diag1.cRate > 0, `协商采样率 ${diag1.cRate}Hz`)

// 4) seek 跳转：位置应跳到目标附近
await evaluate(`window.__stores.player.seekTo(1.0)`)
await new Promise((r) => setTimeout(r, 800))
const diag2 = await evaluate(`window.__yx.diag()`)
ok(Math.abs(diag2.position - 1.0) < 0.6, `seek 后位置 ≈1.0s（实际 ${diag2.position.toFixed(2)}s）`)

// 5) 暂停/恢复
await evaluate(`window.__stores.player.toggle()`)
await new Promise((r) => setTimeout(r, 400))
const paused = await evaluate(`window.__stores.player.playing`)
ok(paused === false, '暂停生效')
await evaluate(`window.__stores.player.toggle()`)
await new Promise((r) => setTimeout(r, 400))
const resumed = await evaluate(`window.__stores.player.playing`)
ok(resumed === true, '恢复播放')

// 6) 回退路径：引擎C 关掉后恢复 A/B
await evaluate(`
(async () => {
  await window.yinxia.saveSettings({ output: { engine: 'auto' } })
  const s = await window.yinxia.getSettings()
  window.__yinxiaSettings = s
  window.__stores.player.applyAudioSettings()
})()
`)
const outOff = await evaluate(`window.__yx.diag().outEngine`)
ok(outOff === 'auto', '设置回 auto（引擎C 关闭）')

// 收尾：停播 + 恢复设置默认
await evaluate(`window.__stores.player.stopAll && window.__stores.player.stopAll()`)
await evaluate(`(async () => { await window.yinxia.saveSettings({ output: { engine: 'auto', device: 'default' } }); const s = await window.yinxia.getSettings(); window.__yinxiaSettings = s; window.__stores.player.applyAudioSettings() })()`)

console.log(`\n[test-engine-c-live] PASS ${pass} / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
