// better-sqlite3 需匹配 Electron ABI 的预编译产物：npm install 后按 electron 版本重取 prebuild
// 失败不阻塞安装（保留现有产物，冒烟测试会兜底暴露问题）
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
try {
  const electronPkg = join(root, 'node_modules', 'electron', 'package.json')
  const sqliteDir = join(root, 'node_modules', 'better-sqlite3')
  if (!existsSync(electronPkg) || !existsSync(sqliteDir)) {
    console.log('[fix-sqlite] electron/better-sqlite3 未就绪，跳过')
    process.exit(0)
  }
  const version = JSON.parse(readFileSync(electronPkg, 'utf8')).version
  const prebuild = join(root, 'node_modules', 'prebuild-install', 'bin.js')
  if (!existsSync(prebuild)) {
    console.log('[fix-sqlite] prebuild-install 不在，跳过（依赖 better-sqlite3 自带 install 脚本）')
    process.exit(0)
  }
  execFileSync(
    process.execPath,
    [prebuild, '--runtime=electron', `--target=${version}`, '--verbose'],
    { cwd: sqliteDir, stdio: 'inherit' }
  )
  console.log(`[fix-sqlite] 已按 Electron ${version} ABI 对齐 better-sqlite3`)
} catch (e) {
  console.log('[fix-sqlite] 预编译对齐失败（保留现有产物）:', e.message)
  process.exit(0) // 不阻塞安装
}
