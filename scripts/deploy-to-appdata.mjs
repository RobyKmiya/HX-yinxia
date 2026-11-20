// 部署音匣到正式安装位 AppData\Local\音匣\（本机未签名 exe 仅允许从该类路径运行）
// 流程：electron-vite build → electron-builder --dir → 复制（保留安装位 data/ 用户数据）
// 用法：node scripts/deploy-to-appdata.mjs
import { execFileSync } from 'node:child_process'
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const src = join(root, 'release', 'win-unpacked')
const dest = join(process.env.LOCALAPPDATA || join('C:', 'Users', 'Administrator', 'AppData', 'Local'), '音匣')

execFileSync(process.execPath, [join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'build'], {
  cwd: root, stdio: 'inherit'
})
execFileSync(process.execPath, [join(root, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js'), '--dir'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, NODE_OPTIONS: '--use-system-ca' }
})
if (!existsSync(src)) {
  console.error('打包产物缺失:', src)
  process.exit(1)
}

// 保留目标 data/（曲库/设置/封面），其余整目录替换
const destData = join(dest, 'data')
const dataBackup = join(root, '.smoke', 'appdata-data-backup')
if (existsSync(destData)) {
  rmSync(dataBackup, { recursive: true, force: true })
  cpSync(destData, dataBackup, { recursive: true })
}
rmSync(dest, { recursive: true, force: true })
mkdirSync(dest, { recursive: true })
cpSync(src, dest, { recursive: true })
rmSync(join(dest, 'data'), { recursive: true, force: true })
if (existsSync(dataBackup)) {
  cpSync(dataBackup, destData, { recursive: true })
  rmSync(dataBackup, { recursive: true, force: true })
}
// 清理调试口文件（如上次验收留下）
rmSync(join(destData, 'cdp-port'), { force: true })

console.log('[deploy] 已部署到', dest)
console.log('[deploy] 启动方式：explorer 双击 音匣.exe，或 node scripts/launch-installed.mjs')
