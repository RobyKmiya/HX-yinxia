// 微实验 v2：whenReady 是否可达；可选禁硬件加速
// 用法: electron scripts/testapp --no-sandbox [--no-hwacc]
const { writeFileSync, mkdirSync } = require('node:fs')
const { join, dirname } = require('node:path')

const smokeDir = process.env.YINXIA_TEST_SMOKE || join(__dirname, '..', '..', '.smoke')
const mark = (n, v) => {
  try {
    mkdirSync(smokeDir, { recursive: true })
    writeFileSync(join(smokeDir, n), v)
  } catch {}
}

mark('minimal-boot', 'boot1: module scope ' + process.argv.slice(2).join(' '))
const { app } = require('electron')
if (process.argv.includes('--no-hwacc')) app.disableHardwareAcceleration()
mark('minimal-boot2', 'boot2: awaiting whenReady')
app.whenReady().then(() => {
  mark('minimal-ok', 'whenReady REACHED pid=' + process.pid)
  app.exit(0)
}).catch((e) => {
  mark('minimal-err.txt', 'whenReady-reject: ' + (e && e.message))
  process.exit(1)
})
