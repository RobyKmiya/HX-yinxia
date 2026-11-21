// 引擎C 侧车回归：协议帧 / 设备枚举 / 独占开播 / 位置流 / 暂停恢复 / flush / drained / 格式拒绝
// 用法: node scripts/test-sidecar.mjs
// 会短暂占用独占设备播放 1~2 秒正弦（音量 0.08），播完即还。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const exe = process.platform !== 'win32'
  ? null
  : existsSync(join(root, 'resources/bin/yinxia-wasapi.exe'))
    ? join(root, 'resources/bin/yinxia-wasapi.exe')
    : join(root, 'native/yinxia-wasapi/target/release/yinxia-wasapi.exe')
if (!exe || !existsSync(exe)) {
  console.error('[test-sidecar] 侧车 exe 不存在，先跑 node scripts/build-sidecar.mjs')
  process.exit(1)
}

let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

// 帧协议：[u8 type][u32 LE len][payload]
function frame(type, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  const h = Buffer.alloc(5)
  h[0] = type
  h.writeUInt32LE(b.length, 1)
  return Buffer.concat([h, b])
}

/** 生成 n 秒 s{store}le 立体声正弦（store = 16/24/32，24 为 3 字节紧凑） */
function sineFor(store, sec, rate, freq, amp = 0.5) {
  const frames = Math.round(sec * rate)
  const width = store / 8
  const buf = Buffer.alloc(frames * width * 2)
  const peak = Math.pow(2, store - 1) - 1
  for (let i = 0; i < frames; i++) {
    let v = Math.round(Math.sin(2 * Math.PI * freq * i / rate) * amp * peak)
    v = Math.max(-peak, Math.min(peak, v))
    if (store === 24) {
      // 3 字节小端有符号
      const b = Buffer.alloc(4)
      b.writeInt32LE(v, 0)
      buf[i * 6] = b[0]; buf[i * 6 + 1] = b[1]; buf[i * 6 + 2] = b[2]
      buf[i * 6 + 3] = b[0]; buf[i * 6 + 4] = b[1]; buf[i * 6 + 5] = b[2]
    } else if (store === 16) {
      buf.writeInt16LE(v, i * 4)
      buf.writeInt16LE(v, i * 4 + 2)
    } else {
      buf.writeInt32LE(v, i * 8)
      buf.writeInt32LE(v, i * 8 + 4)
    }
  }
  return buf
}

function startSidecar() {
  const p = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] })
  const events = []
  let acc = ''
  p.stdout.on('data', (d) => {
    acc += d.toString()
    let idx
    while ((idx = acc.indexOf('\n')) >= 0) {
      const line = acc.slice(0, idx).trim()
      acc = acc.slice(idx + 1)
      if (line) { try { events.push(JSON.parse(line)) } catch {} }
    }
  })
  let stderr = ''
  p.stderr.on('data', (d) => { stderr += d.toString() })
  return { p, events, stderrTail: () => stderr.slice(-400) }
}

function waitFor(events, pred, timeoutMs, label) {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const iv = setInterval(() => {
      const found = events.find(pred)
      if (found) { clearInterval(iv); resolve(found) }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); resolve(null) }
    }, 15)
    void label
  })
}

/** 游标版：只看 cursor 之后的事件，返回 [found, newCursor]，避免旧事件串扰 */
function waitForNext(events, cursor, pred, timeoutMs) {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const iv = setInterval(() => {
      for (let i = cursor; i < events.length; i++) {
        if (pred(events[i])) { clearInterval(iv); resolve([events[i], i + 1]); return }
      }
      if (Date.now() - t0 > timeoutMs) { clearInterval(iv); resolve([null, cursor]) }
    }, 15)
  })
}

async function main() {
  console.log(`[test-sidecar] ${exe}`)
  const { p, events, stderrTail } = startSidecar()
  const send = (obj) => p.stdin.write(frame(1, JSON.stringify(obj)))

  const ready = await waitFor(events, (e) => e.ev === 'ready', 5000)
  check('ready 事件', !!ready)

  // 1) ping
  send({ cmd: 'ping' })
  check('ping→pong', !!(await waitFor(events, (e) => e.ev === 'pong', 2000)))

  // 2) 设备枚举
  send({ cmd: 'list' })
  const devs = await waitFor(events, (e) => e.ev === 'devices', 5000)
  const deviceCount = devs?.devices?.length || 0
  check('设备枚举 ≥1', deviceCount >= 1, JSON.stringify(devs))
  const exclusiveDevices = []
  for (const d of devs?.devices || []) {
    send({ cmd: 'list-formats', deviceId: d.id })
    const f = await waitFor(events, (e) => e.ev === 'formats' && e.deviceId === d.id, 8000)
    if (f?.formats?.length) exclusiveDevices.push({ ...d, formats: f.formats })
  }
  console.log(`  · 独占可用设备 ${exclusiveDevices.length}/${deviceCount}：${exclusiveDevices.map((d) => d.name).join(' | ') || '无'}`)
  check('至少一台设备声明了独占格式', exclusiveDevices.length >= 1)

  // 3) 格式拒绝路径：channels=99 必须报 error 而不是崩溃
  send({ cmd: 'open', rate: 48000, bits: 16, channels: 99 })
  const badOpen = await waitFor(events, (e) => e.ev === 'error' && e.phase === 'open', 8000)
  check('非法格式 → error 事件', !!badOpen, JSON.stringify(badOpen))

  // 5) 逐台独占设备尝试开播（声明格式 ≠ 真收得下），拿到第一台能开的做全流程实测
  let target = null, opened = null
  let cur = events.length
  for (const d of exclusiveDevices) {
    const fmt24 = d.formats.find(([, v]) => v === 24)
    const fmtUse = fmt24 || d.formats[0]
    const [rate, , store] = fmtUse
    send({ cmd: 'open', rate, bits: store, channels: 2, deviceId: d.id, volume: 0.08 })
    ;[opened, cur] = await waitForNext(events, cur, (e) => e.ev === 'opened' || (e.ev === 'error' && e.phase === 'open'), 8000)
    if (opened?.ev === 'opened') { target = { ...d, rate, store }; break }
    console.log(`  · ${d.name} 开播被拒: ${opened?.code || '无响应'}`)
  }
  check('至少一台设备能独占开播', !!target && !!opened, JSON.stringify(opened))
  if (target) {
    console.log(`  · 实播目标: ${target.name} @ ${target.rate}Hz/${target.store}bit`)
    check('协商采样率一致', opened.rate === target.rate, `${opened.rate} != ${target.rate}`)
    check('协商容器一致', opened.container === target.store, `${opened.container} != ${target.store}`)

    const sine = sineFor(target.store, 1.2, target.rate, 880)
    // 分 8 块喂，模拟泵节奏
    const chunk = Math.ceil(sine.length / 8)
    for (let i = 0; i < sine.length; i += chunk) p.stdin.write(frame(2, sine.subarray(i, Math.min(i + chunk, sine.length))))
    send({ cmd: 'eof' })
    const [drained] = await waitForNext(events, cur, (e) => e.ev === 'drained', 10000)
    check('drained 事件（缓冲排空）', !!drained)
    check('位置计数≈1.2s', drained && Math.abs(drained.frames / target.rate - 1.2) < 0.25,
      drained ? `${(drained.frames / target.rate).toFixed(3)}s` : '')

    // 6) 暂停 / 恢复
    send({ cmd: 'open', rate: target.rate, bits: target.store, channels: 2, deviceId: target.id, volume: 0.08 })
    ;[, cur] = await waitForNext(events, cur, (e) => e.ev === 'opened', 8000)
    send({ cmd: 'pause' })
    const [pausedEv] = await waitForNext(events, cur, (e) => e.ev === 'paused', 3000)
    check('paused', !!pausedEv)
    send({ cmd: 'resume' })
    const [resumedEv] = await waitForNext(events, cur, (e) => e.ev === 'resumed', 3000)
    check('resumed', !!resumedEv)
  } else {
    console.log('  ! 没有设备能独占开播（可能被占用），跳过实播部分')
  }

  // 7) close 收尾
  send({ cmd: 'close' })
  const [closedEv] = await waitForNext(events, cur, (e) => e.ev === 'closed' && e.reason !== 'exit', 3000)
  check('closed', !!closedEv)

  p.kill()
  const errTail = stderrTail()
  check('stderr 无 panic', !/panic|RUST_BACKTRACE/i.test(errTail), errTail)
  console.log(`\n[test-sidecar] PASS ${pass} / FAIL ${fail}`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
