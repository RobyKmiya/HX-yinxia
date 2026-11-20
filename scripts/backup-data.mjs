// 手动备份 CLI（安装位数据优先，开发态回退工程 data/）
// 用法：node scripts/backup-data.mjs [--force]
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { backupOnce } from '../src/main/core/backup.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const INSTALL_DATA = 'C:\\Users\\Administrator\\AppData\\Local\\音匣\\data'
const DEV_DATA = join(root, 'data')
const srcData = existsSync(INSTALL_DATA) ? INSTALL_DATA : DEV_DATA

const r = backupOnce(srcData, join(root, 'backup'), { force: process.argv.includes('--force') })
console.log(JSON.stringify(r))
