// 启动已安装的音匣（经 explorer 中继，脱离当前受限进程树）
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const dest = join(process.env.LOCALAPPDATA || join('C:', 'Users', 'Administrator', 'AppData', 'Local'), '音匣')
spawn('explorer.exe', [join(dest, '音匣.exe')], { detached: true, stdio: 'ignore' }).unref()
console.log('[launch] 已请求资源管理器启动', dest)
