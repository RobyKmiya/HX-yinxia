# 音匣 YinXia

蓝白色调的本地音乐管理播放器。设计方案：`D:\DSH\ZCODE\designs-20261120\01-音匣-设计方案.md`

## 当前状态（2026-11-20）
**M0 ✅ + M1 ✅ + M2 ✅ + M3 ✅ + M4 ✅ 已验收**：
- M0 曲库底座：SQLite 曲库、扫描器（music-metadata + 文件名兜底 + 乱码修复）、chokidar 实时监视、蓝白 UI
- M1 播放引擎：**双引擎**（A=Chromium 原生；B=ffmpeg→PCM→AudioWorklet）、格式矩阵 12/12 实播全绿（含 DSD→PCM 滤波链）、无缝衔接、SMTC、托盘+缩略图按钮、播放统计
- M2 曲库管家：半星评分、14 种排序+**自定义视图**、手动/智能歌单（规则引擎）、**批量操作台**、M3U8 导入导出（含复制搬家）、好感度"最懂我"
- M3 歌词中心+桌面歌词：LRC/明文 QRC/YRC/加密 KRC 解析、**本地自动配对**（同名/双语拆分/子目录）、主窗歌词面板（滚动/点击跳转/±0.1s 偏移）、**桌面歌词窗**（透明置顶/卡拉OK 双层渐变/双语/锁定鼠标穿透/位置记忆/托盘开关）
- M4 Mini 悬浮窗+背景：**Mini 悬浮窗**（340×96 控制条 / 64×64 折叠圆环、贴边吸附、双击回主窗、状态实时同步）、**背景切换**（6 蓝白渐变+自定义图片+模糊/暗化/不透明，主↔mini 同步）、桌面歌词**样式可视化编辑器**（实时预览广播）
- 桌面快捷方式：桌面「音匣 YinXia.lnk」（蓝白音符图标）
- 冒烟 36 项全绿 + 应用内 E2E 全绿

## 2026-11-20 修 bug 记录（真实 DSD 专辑导入暴露的三处问题）

导入《万能青年旅店 DELUXE DSD REMASTERED》（11 个 5.6MHz DSF）时暴露，均已修复并回归：

1. **元数据整行丢失**（`core/scanner.mjs`）：`music-metadata` v11 的 `common.genre` 是 `string[]`，直接绑 SQLite 抛
   `SQLite3 can only bind numbers, strings, bigints, buffers, and null`，被 catch 兜成文件名行 →
   时长/采样率/位深/艺人/专辑/曲号全 NULL（列表显示「—」）。现由 `toScalar()` 统一净化（数组→join、BigInt→Number、对象→null），
   且解析失败原因写进 ScanReport.errors 不再静默。**影响面不止 DSD：任何多值 genre 的 FLAC/MP3 同样中招。**
2. **声音碎成「嗡嗡」乱码**（`renderer/audio/engine.ts` RingFeeder）：写入按帧 `count++`、消费按声道 `count--` 两次，
   缓冲被误判为空 → 实测只输出 50% 帧、1125 个音频块里 563 块被填零。改为按帧对称计数（回归 `npm run test:worklet`）。
3. **拖进度条卡十秒**（`core/media.mjs`）：`-ss` 写在 `-i` 之后是「解码丢弃」式定位，165MB DSF 跳到 238.9s 首个 PCM 要 10580ms；
   挪到输入侧后 630ms 出包（包络互相关验证定位偏移 0ms）。

附带：补测到的时长会回写数据库（`lib:duration`）；seek 基点透传给 worklet，位置不再回跳。
回归：`npm run test:migrate / test:scanner / test:worklet / test:decode` + `npm run smoke`。

## 2026-11-20 第二轮：引擎B 只能播 21 秒（已修）

接「连播无缝 + 起播提速」时挖出来的更底层问题：

- **背压缺失（致命）**：ffmpeg 解 DSD 能跑到 20~30 倍速。117 秒的歌 4.5 秒就解完，
  而 worklet 环形缓冲只有 21 秒容量，`write()` 满了就静默丢帧 → **每首歌只响约 21 秒**。
  修法：`startDecodePump` 暴露 `proc`（原来只返回 `kill`，所以所有 pause 都是空操作），
  渲染层每 4096 帧回 `player:ack(已播帧数)`，主进程按「下发量 − 已播量」在高水位
  3MB/min 水位 768KB 之间 pause/resume ffmpeg。
- **引擎B 无缝接缝**：当前曲目剩余 ≤6 秒时主进程预解码下一首攒在内存（6MB 上限，满了压 stdout），
  当前解码流结束时把攒下的 PCM 续进同一个环形缓冲，渲染层收不到 `decode-end` 就没有空档。
  元数据切换按「缓冲里还剩多少秒」延后通知（实测延后 5182ms），避免标题先变、耳朵里还是上一首。
- **探针只在从头播时收窄**：`-probesize 64k` 在 seek 时会让 DSF 定位失败（实测跳到越界位置直接 EOF），
  因此 seek 一律用默认探针。

实测：117 秒 DSF 连续播 45 秒仍 1:1 无截断；跳 112 秒后接缝，`狗尿馆 1:56` → 下一首 `0:00` 同步切换；
启动无 ffmpeg 泄漏（常驻 1 个被背压压住的解码泵）。

## M5.1 转换中心（2026-11-20 上线）

设计方案 §6.10 的第一版：批量转码 + 元数据/封面迁移 + 无损回读校验。

- **核心** `src/main/core/convert.mjs`：9 种目标格式矩阵（MP3/FLAC/ALAC/AAC/OGG/Opus/WAV/WavPack/TTA），
  参数随格式动态（有损给码率/CBR-VBR，无损给位深/采样率）；APE、DSD 只解不编。
- **采样格式实测表**（别凭经验猜，写错就报 `not supported`）：
  `flac → s16|s32`、`alac → s16p|s32p`、`wv → s16p|s32p`、`tta → s16|s32`；wav 由 pcm_s16le/s24le 决定。
  注意查表要用**格式 key**不能用 ext——ALAC 的 ext 是 m4a，按 ext 查会漏。
- **元数据与封面**：`-map_metadata 0` + `-map 0:v:0?` + `-c:v copy -disposition:v attached_pic`；
  容器不认封面时自动去掉封面重试一次（OGG/Opus/WAV 等）。
- **无损校验**：转完回读目标，比时长（±0.3s）与位深/采样率是否降级；用户显式选过的维度不参与比较。
  时长不符时用 ffmpeg 快路探测仲裁（TTA/WMA 的头部时长常与真实时长不一致，否则会假报警）。
- **队列**：jobs 表落库、并发 1、进度 120ms 节流上报、可取消、启动时把上次中断的任务标为失败；
  「转换后保留原文件」默认开，关掉则原文件进**系统回收站**并标记库内失联。
- **UI** `ConvertPanel.vue`：左「曲目来源（已选 / 全部曲库）+ 输出目录 + 两个选项」，
  右「9 格格式 + 参数」，下「队列进度条」。入口在左侧导航「转换中心」。

回归 `npm run test:convert`（28 项，含真转 DSD→FLAC/MP3 并校验元数据与封面）。
实测：DSD 117s → FLAC 24/48 时长/位深/元数据/封面(125KB)全对；→ MP3 320k 4.6MB 封面在；
TTA→FLAC 假报警已由 ffmpeg 仲裁消除。

## 运行与安装（本机策略必读）

**本机拦截未签名 exe**：Electron 从 `D:\DSH\yinxia` 等工程路径无法启动（段错误）。放行位是 `C:\Users\Administrator\AppData\Local\<应用名>\`（与画匣/影匣同款布局）。因此：

```bash
npm install                                  # 依赖（electron 二进制需 NODE_OPTIONS=--use-system-ca）
npm run smoke                                # CLI 冒烟（ELECTRON_RUN_AS_NODE 模式，不受策略限制）
npm run deploy                               # 构建并部署到 C:\Users\Administrator\AppData\Local\音匣（保留曲库数据）
node scripts/launch-installed.mjs            # 经 explorer 启动已安装版
```

- 正式安装位：`C:\Users\Administrator\AppData\Local\音匣\`；工程与源码：`D:\DSH\yinxia\`
- Electron 固定 44.7.0（与 DSH 一致，本机已验证）；主进程内置 `--no-sandbox`（本机 Chromium 沙箱必死）
- **dev 模式（vite 热更）在本机不可用**（受上述策略限制），开发循环 = 改码 → `npm run deploy` → 重启；解锁需给 exe 签名或管理员加白名单
- 调试验收：写 `data/cdp-port`（如 9223）后启动，CDP 截图/求值用 `scripts/cdp-shot.mjs` / `cdp-eval.mjs`

## 数据目录（安装位旁，便携）

- `data/library.db` — 曲库 SQLite（WAL；tracks/folders/lyrics/playlists/play_history/views/jobs 全表已建）
- `data/settings.json` — 设置（歌词自动配对规则、主题、监视开关）
- `data/covers/` — 内嵌封面缓存；`data/main-boot.log` — 启动取证日志

## 里程碑

M0 曲库底座 ✅ → M1 播放引擎（含 DSD→PCM 高解析）→ M2 曲库管家（评分/排序/歌单/批量）→ M3 歌词+桌面歌词 → M4 悬浮窗/背景 → M5 转换+剪辑 → M6 增强+HiFi 独占输出+安装包

## 边界备忘

- TAK 格式不支持（FFmpeg 无解码器），导入时提示先转 FLAC
- APE / DSD 只解不编；转换目标里禁用
- 歌词只做本地自动识别导入（D3 拍板），不内置在线搜索
- 曲库排序中文按 Unicode 序（SQLite NOCASE 不覆盖中文），拼音排序留 M2 增强
