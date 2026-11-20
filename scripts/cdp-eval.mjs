// CDP 求值工具：在音匣渲染层执行表达式并打印结果
// 用法：node scripts/cdp-eval.mjs [port] "表达式"
import { writeFileSync } from 'node:fs'

const port = process.argv[2] || '9223'
const expr = process.argv[3] || '1+1'
const urlFilter = process.argv[4] || ''

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pages = list.filter((t) => t.type === 'page' && (!urlFilter || t.url.includes(urlFilter)))
const page = urlFilter ? pages[0] : list.find((t) => t.type === 'page' && !t.url.includes('#lyric-window') && !t.url.includes('#mini-window')) || pages[0]
if (!page) {
  console.error('未找到页面目标:', JSON.stringify(list.map((t) => ({ type: t.type, url: t.url }))))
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

await send('Runtime.enable')
const r = await send('Runtime.evaluate', {
  expression: expr,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true
})
if (r.exceptionDetails) {
  console.error('CDP 异常:', JSON.stringify(r.exceptionDetails, null, 2).slice(0, 1500))
}
console.log(JSON.stringify(r.result?.value ?? r.result, null, 2))
ws.close()
process.exit(0)
