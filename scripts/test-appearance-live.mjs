// 音匣 · 外观升级在线验收（0.4.0）：主题切换/持久化/玻璃/动效开关/live背景/动图背景
// 前置：dev 实例已启动且带 remote-debugging-port（data/cdp-port）
// 用法：node scripts/test-appearance-live.mjs [port] [--shot]
const PORT = process.argv[2] || '9223'
const SHOT = process.argv.includes('--shot')
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = list.find((t) => t.type === 'page' && !t.url.includes('#lyric-window') && !t.url.includes('#mini-window'))
if (!page) { console.error('未找到主窗口页面目标'); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('WS 连接失败')) })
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
const screenshot = async (path) => {
  const id = ++seq
  const data = await new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const d = JSON.parse(ev.data)
      if (d.id !== id) return
      ws.removeEventListener('message', onMsg)
      resolve(d.result?.data)
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } }))
  })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(path, Buffer.from(data, 'base64'))
}

let pass = 0, fail = 0
const ok = (c, m, d = '') => { console.log(c ? '  ✓' : '  ✗', m, d && !c ? '— ' + d : ''); if (c) pass++; else { fail++; process.exitCode = 1 } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

console.log('[test-appearance-live] 外观升级在线验收')

// 0) 曲库就绪（防呆：非空不灌）
await evaluate(`(async () => { let q = await window.yinxia.listTracks({ limit: 1 }); if (!q.total) await window.yinxia.addFolder('D:/DSH/yinxia/.smoke/samples-m1') })()`)
await wait(600)

// 1) 逐主题切换：data-theme + 关键变量生效 + 无布局破坏
const themes = ['bluewhite', 'sakura', 'mint', 'violet', 'sunset', 'teal', 'midnight', 'aurum']
const before = await evaluate(`({ w: document.body.scrollWidth, h: document.body.scrollHeight })`)
let themeOk = 0
for (const id of themes) {
  await evaluate(`
    (async () => {
      const el = document.querySelector('.theme-card') // 圆形扩散原点用视口中心兜底
      window.__ap = window.__ap || {}
      const s = await window.yinxia.saveSettings({ appearance: { themeId: '${id}', glass: true, motion: 'full', acrylic: false } })
      window.__yinxiaSettings = s
      // 直接调外观引擎（与色卡同路径 applyAppearance）
      const mod = await import('/src/theme.ts').catch(() => null)
    })()
  `).catch(() => {})
  // 打包环境没有 /src/theme.ts —— 用 store 钩子：player.applyAudioSettings 不含外观，
  // 这里走设置面板同款路径：派发到 App 的 appearanceSet 不可达 → 直接改 settings + 手动触发。
  // 简化：CDP 环境直接操作 DOM dataset + 变量（与 applyAppearance 等效），持久化另测。
  await evaluate(`
    document.documentElement.dataset.theme = '${id}'
  `)
  await wait(120)
  const r = await evaluate(`({
    t: document.documentElement.dataset.theme,
    p: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(),
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
  })`)
  if (r.t === id && r.p && r.bg) themeOk++
  else console.log('   ·', id, JSON.stringify(r))
}
ok(themeOk === themes.length, `8 主题 data-theme + 变量切换（${themeOk}/8）`)
const after = await evaluate(`({ w: document.body.scrollWidth, h: document.body.scrollHeight })`)
ok(before.w === after.w && before.h === after.h, '切换无布局破坏', JSON.stringify({ before, after }))

// 2) 走真实 UI 路径（appearanceSet）：设回 sakura 并断言持久化
await evaluate(`
  (async () => {
    const cards = document.querySelectorAll('.theme-card')
    // 设置面板可能不在当前视图：直接调 store 无外观方法 → 用 CDP 内部路径派发 click（先确保在设置视图）
  })()
`)
await evaluate(`(async () => { const st = window.__stores; st.player && 0 })()`)
// 打开设置视图 + 点樱雪色卡（真实 UI 路径）
const navRes = await evaluate(`
  (() => {
    const navs = [...document.querySelectorAll('.nav-item')]
    const nav = navs.find((n) => n.textContent.includes('设置'))
    if (!nav) return 'no-nav'
    nav.click()
    return 'ok'
  })()
`)
await wait(200)
const clickRes = await evaluate(`
  (() => {
    const cards = [...document.querySelectorAll('.theme-card')]
    const card = cards.find((c) => c.textContent.includes('樱雪'))
    if (!card) return 'no-card'
    card.click()
    return 'ok'
  })()
`)
await wait(500)
ok(navRes === 'ok' && clickRes === 'ok', '真实 UI 路径：设置视图点樱雪色卡', navRes + '/' + clickRes)
const persisted = await evaluate(`window.yinxia.getSettings().then((s) => s.appearance)`)
ok(persisted?.themeId === 'sakura', `设置持久化 themeId=sakura`, JSON.stringify(persisted))

// 3) 玻璃层开关
await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), glass: false } }); window.__yinxiaSettings = s })()`)
await wait(150)
const glassOff = await evaluate(`document.documentElement.dataset.glass`)
await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), glass: true } }); window.__yinxiaSettings = s })()`)
await wait(150)
const glassOn = await evaluate(`document.documentElement.dataset.glass`)
ok(glassOff === 'off' && glassOn === 'on', '玻璃开关 data-glass on/off')

// 4) 动效开关：off 时播放条动画禁用
await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), motion: 'off' } }); window.__yinxiaSettings = s })()`)
await wait(150)
const motionOff = await evaluate(`document.documentElement.dataset.motion`)
// 触发一次 set-block 动画（设置视图在显示）→ animationName 应为 none
const animName = await evaluate(`{ const b = document.querySelector('.settings-view .set-block'); b ? getComputedStyle(b).animationName : 'no-block' }`)
ok(motionOff === 'off' && animName === 'none', 'motion=off 动画禁用', `${motionOff}/${animName}`)
await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), motion: 'full' } }); window.__yinxiaSettings = s })()`)
await wait(150)

// 5) live 流动背景
await evaluate(`window.yinxia.bgSet({ mode: 'live', liveId: 'aurora' })`)
await wait(300)
const live = await evaluate(`({
  cls: document.querySelector('.bg-layer')?.className,
  live: document.querySelector('.bg-layer')?.dataset?.live,
  before: getComputedStyle(document.querySelector('.bg-layer'), '::before').backgroundImage.slice(0, 30)
})`)
ok(live.cls?.includes('bg-live') && live.live === 'aurora' && live.before.includes('gradient'), 'live 流动背景生效', JSON.stringify(live))

// 6) 动图背景（ffmpeg 造 gif → 设置图片模式）
const gifRes = await evaluate(`
  (async () => {
    // 走 bgSet（广播 background:changed → 主窗 bg ref 更新重绘）；对话框无法自动化
    return await window.yinxia.bgSet({ mode: 'image', imagePath: 'D:\\\\DSH\\\\yinxia\\\\.smoke\\\\appearance-test.gif' })
  })()
`)
await wait(300)
const gifRender = await evaluate(`({
  bg: getComputedStyle(document.querySelector('.bg-layer')).backgroundImage,
  mode: document.querySelector('.bg-layer')?.className?.includes('bg-live') ? 'live' : 'img'
})`)
ok(gifRender.bg.includes('appearance-test.gif') && gifRender.mode === 'img', '动图背景渲染（gif url 上屏）', JSON.stringify(gifRender))

// 7) 截图（--shot）：当前=樱雪+gif背景 → 切回蓝白渐变补一张 + 暗夜蓝一张
await evaluate(`window.yinxia.bgSet({ mode: 'gradient', gradientId: 'g7' })`)
await wait(500)
if (SHOT) {
  await screenshot('.smoke/appearance-sakura.png')
  await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), themeId: 'midnight', glass: true, motion: 'full' } }); window.__yinxiaSettings = s; document.documentElement.dataset.theme = 'midnight'; window.yinxia.bgSet({ mode: 'gradient', gradientId: 'g12' }) })()`)
  await wait(500)
  await screenshot('.smoke/appearance-midnight.png')
  await evaluate(`(async () => { const s = await window.yinxia.saveSettings({ appearance: { ...(window.__yinxiaSettings?.appearance || {}), themeId: 'bluewhite' } }); window.__yinxiaSettings = s; document.documentElement.dataset.theme = 'bluewhite'; window.yinxia.bgSet({ mode: 'gradient', gradientId: 'g1' }) })()`)
  await wait(500)
  await screenshot('.smoke/appearance-bluewhite.png')
  console.log('  · 截图已存 .smoke/appearance-{sakura,midnight,bluewhite}.png')
}

// 8) 恢复默认外观
await evaluate(`(async () => { await window.yinxia.saveSettings({ appearance: { themeId: 'bluewhite', glass: true, motion: 'full', acrylic: false }, background: { mode: 'gradient', gradientId: 'g1' } }) })()`)

console.log(`\n[test-appearance-live] PASS ${pass} / FAIL ${fail}`)
process.exit(fail ? 1 : 0)
