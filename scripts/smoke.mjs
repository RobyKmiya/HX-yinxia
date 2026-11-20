// 冒烟测试启动器：用 electron.exe + ELECTRON_RUN_AS_NODE 保证与运行时 ABI 一致
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const electron = join(root, 'node_modules', 'electron', 'dist', 'electron.exe')
if (!existsSync(electron)) {
  console.error('未找到 electron.exe，请先 npm install')
  process.exit(1)
}
const r = spawnSync(electron, [join(root, 'scripts', 'smoke-main.mjs')], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: 'inherit'
})
process.exit(r.status ?? 1)
