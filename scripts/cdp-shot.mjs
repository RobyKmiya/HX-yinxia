// 通过 CDP 对运行中的音匣主窗口截图（node 22+ 内置 WebSocket）
// 用法：node scripts/cdp-shot.mjs [port] [输出.png]
import { writeFileSync } from 'node:fs'

const port = process.argv[2] || '9223'
const out = process.argv[3] || '.smoke/window.png'
const urlFilter = process.argv[4] || ''

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pages = list.filter((t) => t.type === 'page' && (!urlFilter || t.url.includes(urlFilter)))
const page = urlFilter ? pages[0] : list.find((t) => t.type === 'page' && !t.url.includes('#lyric-window') && !t.url.includes('#mini-window')) || pages[0]
if (!page) {
  console.error('未找到页面目标，CDP 列表：', JSON.stringify(list.map((t) => ({ type: t.type, url: t.url }))))
  process.exit(1)
}

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.onopen = res
  ws.onerror = () => rej(new Error('WebSocket 连接失败'))
})

let seq = 0
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    const onMsg = (ev) => {
      const d = JSON.parse(ev.data)
      if (d.id === id) {
        ws.removeEventListener('message', onMsg)
        d.error ? reject(new Error(d.error.message)) : resolve(d.result)
      }
    }
    ws.addEventListener('message', onMsg)
    ws.send(JSON.stringify({ id, method, params }))
  })

await send('Page.enable')
await new Promise((r) => setTimeout(r, 600))
const { data } = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync(out, Buffer.from(data, 'base64'))
console.log('截图已保存:', out)
ws.close()
process.exit(0)
