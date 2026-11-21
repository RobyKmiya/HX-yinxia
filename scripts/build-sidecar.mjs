// 编译引擎C 侧车（Rust WASAPI 独占输出）并复制到 resources/bin/
// 用法: node scripts/build-sidecar.mjs [--dev]
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const crateDir = join(root, 'native', 'yinxia-wasapi')
const release = !process.argv.includes('--dev')
const profile = release ? 'release' : 'debug'

execFileSync('cargo', ['build', release ? '--release' : '', '--manifest-path', join(crateDir, 'Cargo.toml')].filter(Boolean), {
  cwd: root, stdio: 'inherit', shell: true
})

const exe = join(crateDir, 'target', profile, 'yinxia-wasapi.exe')
if (!existsSync(exe)) {
  console.error('[build-sidecar] 编译产物缺失:', exe)
  process.exit(1)
}
const dest = join(root, 'resources', 'bin')
mkdirSync(dest, { recursive: true })
copyFileSync(exe, join(dest, 'yinxia-wasapi.exe'))
console.log('[build-sidecar] 已复制 →', join(dest, 'yinxia-wasapi.exe'))
