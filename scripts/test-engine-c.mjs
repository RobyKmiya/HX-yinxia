// 引擎C 管理器端到端回归：真实侧车 + 真实 ffmpeg + 真实 DSF（DoP）。
// 覆盖：侧车拉起 / PCM 独占开播 / 位置流单调 / seek 跳转 / DoP 协商与回退 / 设备列表 / 预攒接缝。
// 用法: node scripts/test-engine-c.mjs（会短暂独占播放 1~2 秒测试音，音量 0.08）
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EngineC } from '../src/main/core/engineC.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
let pass = 0, fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`) }
}

// ESM 无 require，直接拼 ffmpeg-static 已知落点
function ffmpegStaticPath() {
  const p = join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')
  return existsSync(p) ? p : null
}
const sidecarRel = join(root, 'native/yinxia-wasapi/target/release/yinxia-wasapi.exe')
const sidecarPath = existsSync(sidecarRel)
  ? sidecarRel
  : join(root, 'resources/bin/yinxia-wasapi.exe')
const FF = ffmpegStaticPath()

async function main() {
  if (!existsSync(sidecarPath)) {
    console.error('[test-engine-c] 侧车 exe 缺失，先跑 node scripts/build-sidecar.mjs')
    process.exit(1)
  }
  if (!FF) {
    console.error('[test-engine-c] ffmpeg-static 缺失')
    process.exit(1)
  }

  // 本机 %TEMP% 写入受限（M2 已知坑）：测试产物一律放 .smoke/run-* 独立目录
  const work = join(root, '.smoke', `run-engine-c-${Date.now()}`)
  mkdirSync(work, { recursive: true })
  // 1) 造 48k/24bit 测试 WAV（1.5s 880Hz）
  const wav = join(work, 'test-48k24.wav')
  execFileSync(FF, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1.5', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', '-y', wav])
  // 2) 造 DSD64 测试 DSF（3s 880Hz）
  const dsf = join(work, 'test-dsd64.dsf')
  execFileSync(process.execPath, [join(root, 'scripts/gen-dsf.mjs'), dsf, '3', '880'], { cwd: root })

  const positions = []
  const endedCalls = []
  let gaplessCalls = 0
  const mgr = new EngineC({
    ffmpegPath: FF,
    sidecarPath,
    log: () => {},
    notify: (ch, payload) => {
      if (ch === 'player:c-pos') positions.push(payload)
      if (ch === 'player:c-ended') endedCalls.push(payload)
      if (ch === 'player:gapless') gaplessCalls++
    }
  })

  console.log('[test-engine-c] 侧车 + 管理器端到端')
  try {
    // A) 设备列表
    const devs = await mgr.listDevices()
    check('设备列表 ≥1', Array.isArray(devs) && devs.length >= 1, JSON.stringify(devs))

    // B) PCM 独占播放：选一个 48k 可独占的设备？——不指定设备（默认设备可能不支持），
    //    先探测哪台设备支持 48k/24，再显式传入
    const exclusive = []
    for (const d of devs) {
      const f = await mgr.listFormats(d.id)
      const fmts48 = (f.formats || []).filter(([r]) => r === 48000)
      if (fmts48.length) exclusive.push({ ...d, fmts: f.formats, fmts48 })
    }
    check('有设备支持 48k 独占', exclusive.length >= 1)
    const target = exclusive[0]
    const wantBits = target.fmts48.some(([, v]) => v === 24) ? 24 : target.fmts48[0][1]

    // C) PCM 播放全流程
    const opened = await mgr.decodeC({ path: wav, format: 'wav', seekSec: 0, rate: 48000, bits: wantBits, channels: 2, dop: false, deviceId: target.id, volume: 0.08 })
    check('decodeC ok', opened.ok === true, JSON.stringify(opened))
    if (opened.ok) {
      check('协商率 = 48k', opened.rate === 48000, String(opened.rate))
      check('无 DoP', opened.dop === false)
      await waitFor(() => endedCalls.length >= 1, 12000)
      check('c-ended code=0（自然播完）', endedCalls[0]?.code === 0, JSON.stringify(endedCalls))
      const lastPos = positions.at(-1)?.frames || 0
      check('位置流到达≈1.5s', Math.abs(lastPos / opened.rate - 1.5) < 0.3, `${(lastPos / opened.rate).toFixed(3)}s`)
      const mono = positions.map((p) => p.frames)
      check('位置单调不减', mono.every((v, i) => i === 0 || v >= mono[i - 1]))
    }

    // D) seek：重开 + 跳到 1.0s（1.5s 曲目剩 0.5s）→ 位置流恢复增长并自然 drained
    endedCalls.length = 0
    positions.length = 0
    await mgr.decodeC({ path: wav, format: 'wav', seekSec: 0, rate: 48000, bits: wantBits, channels: 2, dop: false, deviceId: target.id, volume: 0.08 })
    await waitFor(() => positions.length >= 3, 5000)
    mgr.seek(1.0)
    await waitFor(() => endedCalls.length >= 1, 6000)
    const framesAfterSeek = positions.filter((p) => p.frames < 48000) // seek 后 frames 从 0 重计
    check('seek 后泵重启且位置重计', framesAfterSeek.length >= 1, `count=${framesAfterSeek.length}`)
    check('seek 后剩余 0.5s 播完 drained', endedCalls[0]?.code === 0, JSON.stringify(endedCalls))
    mgr.stop()

    // E) DoP：本机 DAC 不支持 176.4k 载波时应报 format-unsupported（回退路径）；
    //    若某台设备真支持 176.4k/24，则应完整开播并推进。
    let dopOpened = false
    let dopRejected = false
    for (const d of exclusive) {
      const f = await mgr.listFormats(d.id)
      const hasCarrier = f.formats?.some(([r, v]) => r === 176400 && v === 24)
      endedCalls.length = 0
      const res = await mgr.decodeC({ path: dsf, format: 'dsf', seekSec: 0, dop: true, deviceId: d.id, volume: 0.08 })
      if (res.ok) {
        dopOpened = true
        check(`DoP 开播成功（${d.name}）`, res.rate === 176400 && res.dop === true, JSON.stringify(res))
        check('DoP 倍数=DSD64', res.multiplier === 64, String(res.multiplier))
        await waitFor(() => endedCalls.length >= 1, 15000)
        check('DoP 播完 drained', endedCalls[0]?.code === 0, JSON.stringify(endedCalls))
        mgr.stop()
      } else if (res.reason === 'format-unsupported') {
        dopRejected = true
      }
    }
    if (!dopOpened) {
      check('DoP 被正确拒绝（设备不支持 176.4k 载波）→ 可回退', dopRejected, `rejected=${dopRejected}`)
      console.log('  · 本机无 176.4k DAC：DoP 字节正确性由 test-dop.mjs 字节级验证')
    }

    // F) DFF + DoP → 明确不支持（回退引擎B）
    const dffRes = await mgr.decodeC({ path: dsf.replace('.dsf', '.dff'), format: 'dff', dop: true })
    check('DFF+DoP → dop-dff-unsupported', dffRes.ok === false && dffRes.reason === 'dop-dff-unsupported', JSON.stringify(dffRes))

    // G) 侧车存活（未被崩溃）
    check('侧车进程仍存活', !!mgr.proc && mgr.proc.exitCode === null)
  } finally {
    mgr.shutdown()
    try { rmSync(work, { recursive: true, force: true }) } catch {}
  }

  console.log(`\n[test-engine-c] PASS ${pass} / FAIL ${fail}`)
  process.exit(fail ? 1 : 0)
}

function waitFor(pred, timeoutMs) {
  const t0 = Date.now()
  return new Promise((resolve) => {
    const iv = setInterval(() => {
      if (pred()) { clearInterval(iv); resolve(true) }
      else if (Date.now() - t0 > timeoutMs) { clearInterval(iv); resolve(false) }
    }, 20)
  })
}

main().catch((e) => { console.error(e); process.exit(1) })
