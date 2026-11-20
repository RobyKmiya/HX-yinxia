// 生成测试歌词：普通 LRC + 双语 LRC + 加密 KRC（同款解密回环验证）
// 用法: node scripts/gen-lyrics.mjs <目标目录>
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dir = process.argv[2] || join(root, '.smoke', 'samples-m1')

const KRC_KEY = [64, 71, 103, 103, 100, 43, 42, 56, 43, 116, 101, 113, 62, 108, 112, 117, 77, 105, 55, 109, 101, 48, 48, 52, 52, 54, 118, 111, 116, 50, 108, 49, 55, 110, 110, 104, 55, 113, 102, 108, 110, 116, 57, 51, 53, 105, 48, 50, 52, 51, 48, 49, 53, 112, 57, 51, 54, 53, 51, 49, 51, 50, 53, 49]

function makeKrc(text) {
  const deflated = deflateSync(Buffer.from(text, 'utf8'))
  const out = Buffer.alloc(deflated.length + 4)
  out.write('krc1', 0, 'ascii')
  for (let i = 0; i < deflated.length; i++) out[i + 4] = deflated[i] ^ KRC_KEY[i % KRC_KEY.length]
  return out
}

// 1) 双语 LRC：蓝白和弦（同名配对 + 同时间戳双语）
writeFileSync(join(dir, '音匣M1试音团 - 蓝白和弦.lrc'), [
  '[ti:蓝白和弦]',
  '[offset:0]',
  '[00:00.50]蓝白和弦在风里轻轻唱',
  '[00:00.50]The chord of blue and white',
  '[00:02.00]云把节拍写在玻璃窗',
  '[00:02.00]cloud keeps the beat'
].join('\n'), 'utf8')

// 2) 加密 KRC：一比特之梦（逐字行 + 翻译段）
const krcText = [
  '[ti:一比特之梦]',
  '[offset:0]',
  '[0,2000]<0,500,0>一<500,500,0>比<1000,500,0>特<1500,500,0>之',
  '[2000,2000]<2000,1000,0>梦<3000,1000,0>里',
  '[4000,2000]二进制也在歌唱'
].join('\n')
writeFileSync(join(dir, '音匣M1试音团 - 一比特之梦.krc'), makeKrc(krcText))

// 3) 明文 QRC：暮色回声（opus）
writeFileSync(join(dir, '音匣M1试音团 - 暮色回声.qrc'), [
  '[0,1500]<0,750,0>暮<750,750,0>色',
  '[1500,1500]<1500,750,0>回<2250,750,0>声',
  '[3000,2000]落进晚风里'
].join('\n'), 'utf8')

console.log('[gen-lyrics] 完成：蓝白和弦.lrc(双语) / 一比特之梦.krc(加密) / 暮色回声.qrc →', dir)
