// M1 样本库：全格式试音集（引擎A 6 种 + 引擎B 7 种；APE 无编码器，代码路径与 WV 相同）
// 用法: node scripts/gen-samples-m1.mjs <输出目录>
import { spawnSync } from 'node:child_process'
import { mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outDir = process.argv[2] || join(root, '.smoke', 'samples-m1')
const ff = join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe')

if (!existsSync(ff)) {
  console.error('[gen-m1] 无 ffmpeg-static，请先安装')
  process.exit(1)
}
mkdirSync(outDir, { recursive: true })

// 基底：双声道 5s 正弦+泛音（各格式从这里转出）
const base = join(outDir, '_base.wav')
spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=5', '-af', 'aformat=channel_layouts=stereo', base], { stdio: 'ignore' })

const tag = (t) => ['-metadata', `title=${t.title}`, '-metadata', `artist=${t.artist}`, '-metadata', `album=${t.album}`]
const META = { title: '', artist: '音匣M1试音团', album: '格式矩阵验收专辑' }

const jobs = [
  { name: '音匣M1试音团 - 蓝白和弦.mp3', codec: 'libmp3lame', extra: ['-b:a', '192k'] },
  { name: '音匣M1试音团 - 云端慢板.flac', codec: 'flac' },
  { name: '音匣M1试音团 - 海风圆舞.wav', codec: 'pcm_s16le' },
  { name: '音匣M1试音团 - 星屑变奏.ogg', codec: 'libvorbis' },
  { name: '音匣M1试音团 - 暮色回声.opus', codec: 'libopus', extra: ['-b:a', '128k'] },
  { name: '音匣M1试音团 - 晨光调.m4a', codec: 'aac', extra: ['-b:a', '192k'] },
  { name: '音匣M1试音团 - 夜航无损.m4a', codec: 'alac' },
  { name: '音匣M1试音团 - 云隙光.wv', codec: 'wavpack' },
  { name: '音匣M1试音团 - 潮汐线.tta', codec: 'tta' },
  { name: '音匣M1试音团 - 旧磁带.wma', codec: 'wmav2', extra: ['-b:a', '128k'] },
  { name: '音匣M1试音团 - 早期苹果.aiff', codec: 'pcm_s16be' }
]

let ok = 0
for (const j of jobs) {
  META.title = j.name.split(' - ')[1].replace(/\.\w+$/, '')
  const r = spawnSync(ff, ['-y', '-v', 'error', '-i', base, '-codec:a', j.codec, ...(j.extra || []), ...tag(META), join(outDir, j.name)], { encoding: 'utf8' })
  if (r.status === 0) {
    ok++
    console.log('[gen-m1]', j.name.split(' - ')[1])
  } else {
    console.log('[gen-m1] FAIL', j.name, (r.stderr || '').slice(-160))
  }
}

// DSD（DSF）：脚本生成 Σ-Δ 调制流
const dsf = spawnSync(process.execPath, [join(root, 'scripts', 'gen-dsf.mjs'), join(outDir, '音匣M1试音团 - 一比特之梦.dsf'), '5', '660'], { encoding: 'utf8' })
if (dsf.status === 0) {
  ok++
  console.log('[gen-m1] 一比特之梦.dsf')
} else {
  console.log('[gen-m1] FAIL dsf', dsf.stderr)
}

console.log(`[gen-m1] 完成 ${ok}/12 → ${outDir}`)
