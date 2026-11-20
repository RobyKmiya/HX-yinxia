// 生成样本音频：正弦波 WAV +（可选）ffmpeg 转出的带标签 mp3/flac
// 用法：node scripts/gen-samples.mjs <输出目录>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const outDir = process.argv[2] || '.smoke/samples'

function wavBuffer({ seconds, freq, sampleRate = 44100, channels = 2, amp = 0.5 }) {
  const n = Math.floor(seconds * sampleRate)
  const dataBytes = n * channels * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < n; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * freq * i) / sampleRate) * amp * 32767)
    for (let ch = 0; ch < channels; ch++) buf.writeInt16LE(v, 44 + (i * channels + ch) * 2)
  }
  return buf
}

const tracks = [
  ['01 - 蓝白序曲.wav', 12, 440],
  ['02 - 云端慢板.wav', 15, 523.25],
  ['03 - 海风圆舞曲.wav', 10, 659.25],
  ['04 - 星屑间奏.wav', 14, 698.46],
  ['05 - 暮色回声.wav', 11, 783.99]
]

mkdirSync(outDir, { recursive: true })
for (const [name, sec, freq] of tracks) {
  writeFileSync(join(outDir, name), wavBuffer({ seconds: sec, freq }))
  console.log('[gen] WAV', name)
}

// ffmpeg-static 存在则补带真实标签的 mp3/flac（验证标签解析路径；失败不阻塞）
let ffmpegPath = null
try {
  ffmpegPath = (await import('ffmpeg-static')).default
} catch {
  /* optional dep 未装上，跳过 */
}
if (ffmpegPath) {
  const { spawnSync } = await import('node:child_process')
  const tag = (t) => [
    '-metadata', `title=${t.title}`,
    '-metadata', `artist=${t.artist}`,
    '-metadata', `album=${t.album}`
  ]
  const jobs = [
    { from: '01 - 蓝白序曲.wav', to: '音匣试音团 - 蓝白序曲.flac', codec: 'flac', meta: { title: '蓝白序曲', artist: '音匣试音团', album: '音匣测试专辑' } },
    { from: '03 - 海风圆舞曲.wav', to: '音匣试音团 - 海风圆舞曲.mp3', codec: 'libmp3lame', extra: ['-b:a', '128k'], meta: { title: '海风圆舞曲', artist: '音匣试音团', album: '音匣测试专辑' } }
  ]
  for (const j of jobs) {
    const r = spawnSync(ffmpegPath, ['-y', '-i', join(outDir, j.from), '-codec:a', j.codec, ...(j.extra || []), ...tag(j.meta), join(outDir, j.to)], { encoding: 'utf8' })
    if (r.status === 0) console.log('[gen]', j.codec, j.to)
    else console.log('[gen] ffmpeg 转换失败（跳过）:', (r.stderr || '').slice(-300))
  }
} else {
  console.log('[gen] 无 ffmpeg-static，仅 WAV 样本')
}
console.log('[gen] 样本目录:', outDir)
