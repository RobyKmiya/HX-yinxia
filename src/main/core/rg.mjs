// 音匣 · ReplayGain（M6）：ffmpeg ebur128 批量响度扫描 → tracks.replay_gain
// RG 1.0 参考 = -18 LUFS：gain_dB = -18 - I
import { spawn } from 'node:child_process'

const TARGET_LUFS = -18

/** 单文件响度测量：返回 {i: LUFS, peak: dBTP} 或 null */
export function measureLoudness(ffmpegPath, path) {
  return new Promise((resolve) => {
    let settled = false
    const done = (r) => {
      if (!settled) {
        settled = true
        resolve(r)
      }
    }
    let p
    try {
      p = spawn(ffmpegPath, ['-hide_banner', '-nostats', '-i', path, '-map', '0:a:0', '-filter', 'ebur128=peak=true', '-f', 'null', '-'], { windowsHide: true })
    } catch {
      return done(null)
    }
    let err = ''
    p.stderr.on('data', (d) => (err += d.toString()))
    const timer = setTimeout(() => {
      try { p.kill() } catch {}
      done(null)
    }, 120000)
    p.on('close', () => {
      clearTimeout(timer)
      // 取 Summary 段最后一个 I 值
      const all = [...err.matchAll(/I:\s+(-?\d+\.?\d*)\s+LUFS/g)]
      const pk = [...err.matchAll(/Peak:\s+(-?\d+\.?\d*)\s+dBFS/g)]
      if (all.length) {
        const i = Number(all[all.length - 1][1])
        const peak = pk.length ? Number(pk[pk.length - 1][1]) : null
        done({ i, peak })
      } else done(null)
    })
    p.on('error', () => {
      clearTimeout(timer)
      done(null)
    })
  })
}

/**
 * 批量扫描：ids 为空 → 全库未扫描曲目。写入 tracks.replay_gain（dB）。
 * @returns {{done:number, failed:number, cancelled:boolean}}
 */
export function scanReplayGain(db, ffmpegPath, ids, onProgress, isCancelled = () => false) {
  let list
  if (ids && ids.length) {
    list = db.prepare(`SELECT id, path, title FROM tracks WHERE id IN (${ids.map(() => '?').join(',')}) AND missing=0`).all(...ids)
  } else {
    list = db.prepare('SELECT id, path, title FROM tracks WHERE missing=0 AND (replay_gain IS NULL)').all()
  }
  const upd = db.prepare('UPDATE tracks SET replay_gain=? WHERE id=?')
  let done = 0
  let failed = 0
  let cancelled = false
  const run = async () => {
    for (let i = 0; i < list.length; i++) {
      if (isCancelled()) {
        cancelled = true
        break
      }
      const t = list[i]
      onProgress({ done: i, total: list.length, file: t.title })
      const m = await measureLoudness(ffmpegPath, t.path)
      if (m && Number.isFinite(m.i)) {
        upd.run(Number((TARGET_LUFS - m.i).toFixed(2)), t.id)
        done++
      } else {
        failed++
      }
    }
    onProgress({ done: list.length, total: list.length, file: '' })
  }
  return { run, getResult: () => ({ done, failed, cancelled }) }
}
