# 音匣 YinXia

蓝白色调的本地音乐管理播放器。设计方案：`D:\DSH\ZCODE\designs-20261120\01-音匣-设计方案.md`

## 0.5.0 起：仓库化与云端出包

- 仓库：GitHub `RobyKmiya/HX-yinxia`（源码 + 工作流）
- 出包纪律：**本机不编译**。改版本号 → 打 `vX.Y.Z` 标签 → Actions 在 `windows-latest` 上 `npm ci && npm run build && electron-builder` → 自动发 Release → 本机下载安装
- 安装包命名：`YinXia-<版本>-setup.exe`，Release 附带 `SHA256SUMS.txt`
- WASAPI 独占侧车（`resources/bin/yinxia-wasapi.exe`）随仓库提交，CI 不重复编 Rust（Rust 源码在 `native/yinxia-wasapi/`，需要时本机单独编 release 后再提交）
- 手动触发：Actions → `build-desktop` → Run workflow（只出 artifact，不发 Release）

## 0.5.0 新增能力

- **文件库管理**：左栏文件夹树 + 右键菜单（只看/重扫单目录/打开目录/移出曲库），单根重扫不影响其他目录
- **封面自动化**：缺封面按歌名联网检索（iTunes + Deezer），≥80 分自动导入；识别错可改选候选 / 贴图片地址 / 选本地图片 / 清除
- **封面缩放**：顶栏滑杆控制列表缩略图与封面墙尺寸；列表 / 封面墙一键切换
- **动效接口**：`src/renderer/src/motion-pack.css` + `motion.ts`，给 MiniMax M4 的入场动画预留替换位（见 `docs/MOTION-M4.md`）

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

## M5.2 剪辑工作台 · wavesurfer 评估结论（2026-11-20）

结论先给：**不要让 wavesurfer 自己 decode，改成「主进程 ffmpeg 取峰值 → UI 静态渲染」**。

### 实测数据

| 对象 | 文件 | 峰值提取耗时 | 说明 |
|---|---|---|---|
| 5s TTA/FLAC | 0.1MB | 106~119ms | 主要是 ffmpeg 启动开销 |
| 10 分钟 MP3 | 14MB | 860ms | 普通格式约 1.4ms/秒音频 |
| 117s DSD128 | 157MB | 1767~2199ms | 约 16~19ms/秒音频 |
| 481s DSD128 | 647MB | 9.3~9.7s | 同上比例 |
| 550s DSD128 | 740MB | 11.0s | 全库最长 |

点密度（800/1600/4000）对耗時**没有影响**——瓶颈是 DSD 1-bit 解码本身（约 52 倍速）。
换采样率（8k/2k/800Hz）、加线程、soxr 都不能加速（soxr 还会因 5.6MHz 比率超限直接报错）。

渲染侧（wavesurfer v8，1600 点，容器约 700px）：

| 操作 | 耗时 |
|---|---|
| 首次渲染 | 10ms |
| 缓存命中后整块加载 | 2ms（取数）+ 2ms（渲染） |
| 缩放（0 → 80px/s） | 8ms |
| 拖拽/添加选区 | 17ms |
| 渲染进程 JS 堆（481s 曲目已载入） | 9.5MB |

### 为什么不用 decodeAudioData

- DSD/APE/WMA 浏览器根本解不了（引擎B 存在的理由）。
- 即使能解，481 秒立体声要一条 481×48000×2×4 ≈ **184MB** 的 AudioBuffer（按 48k 立体声 f32 推算，非实测）；
  我们的方案常驻 1600 点 × 4B ≈ **6.4KB**，实测 JS 堆 9.5MB。

### 落地形态

- `src/main/core/waveform.mjs`：`computePeaks()` 用 ffmpeg 降采样到 8kHz 单声道流式分桶
  （FFmpeg 进程解 DSD，内存常数级），支持进度回调。
- 主进程 `wave:peaks`：按 `path+size+mtime+buckets` 做 sha1 缓存到 `data/peaks/*.json`，
  内存 + 磁盘两级；首次慢、之后 2ms。
- `ClipPanel.vue`：wavesurfer 只吃 `peaks + duration`（`peaks` 模式不解码），
  regions 插件负责拖拽选区；面板底部直接显示「点数 / 取数耗时 / 渲染耗时 / 选区」，方便继续评估。

⚠️ 已知未做：试听选区需要把 PCM 泵接到剪辑台（点按钮会提示，不会假装能播）；导出、淡入淡出、
多段拼接、撤销栈都在下一轮。回归：`npm run test:wave`（13 项）。

## M5.2 试听与导出（2026-11-20 第二轮）

**试听**：不走引擎B 的流式泵（选区循环每次回跳要重新 `-ss`，实测 0.4~0.6 秒，必然有缝），
改成把选区**一次性解成 AudioBuffer** 交给 WebAudio 循环播放——循环点精确到采样，且不占播放器解码泵。

- `core/clip.mjs::decodeRange()`：`-ss start -i file -t dur` 解交错 f32，上限 120 秒（防大选区吃内存）
- 实测：10 秒 DSD 选区解码 **259ms**（离线）/ **342ms**（应用内点按钮到出声）；5 秒 TTA 227ms
- 播放头用 regions 的 `setOptions({start,end})` 每帧推进（不重建 region）

**导出**：`buildClipArgs()` 复用转换中心的格式矩阵，加 `afade` 淡入淡出，命名 `{原曲名}_剪辑{n}`。

- 淡入淡出秒数自动夹到「选区长度的一半」，避免 fade 覆盖整段
- `-ss` 放 `-i` 之前（输入侧快定位），`-t` 作为输出时长；元数据 `-map_metadata 0`，封面按容器能力复制
- 导出后可选自动入库：只扫输出目录，不动整库
- 实测：DSD 10 秒选区 → FLAC 24/48，时长 10.00s、位深 24、标题保留、封面保留，
  淡入后首 200ms RMS 0.042 vs 中段 0.176（生效）；应用内导出 5 秒 → MP3 320k 198KB/303ms/入库 1 首

⚠️ wavesurfer v8 把波形与选区画在 **shadow DOM** 里，外部 CSS 选择器进不去，必须用
`::part(region)` / `::part(region-handle)` 上样式（否则选区只剩一层几乎看不见的填充）。

回归：`npm run test:clip`（24 项，真解真导 + 淡入能量校验）。

## M5.2 删除选区 / 多段拼接 / 撤销重做（2026-11-20 第三轮）

三个操作其实是同一个模型的三面：**编辑轨 = 一串片段** `{path,title,start,end}`（start/end 是源文件时间）。

- `src/shared/timeline.mjs`（主进程与渲染层共用，避免两边算错）：
  `totalDuration` / `deleteRange` / `appendSegment` / `removeSegment` / `clampTimeline`
- **删除选区**：`deleteRange` 只切同源 path 的片段，跨选区的片段裂成前后两段，碎片 <0.01s 丢弃；
  撤销就是回到快照，所以删除天然可逆。
- **多段拼接**：`appendSegment` 把当前选区追加到轨尾，可以来自**不同曲目**；
  导出走 `timeline-export.mjs` 的 filter_complex——每段一个输入（各自 `-ss/-t` 走输入侧快定位），
  统一 `aresample` + `aformat` 后 `concat`，最后挂 `afade`。
- **撤销/重做**：渲染层快照栈（上限 50 步），`commit()` 时压栈并清空重做栈。

验证方式（重点）：**不看时长看波形相关性**。导出两段 `[10,14]` 和 `[100,104]` 拼成 8 秒，
再把输出前 3.5s 与源 10s 处、输出后 3.5s 与源 100s 处做归一化互相关——两边都是 **1.000**，
说明既没拼错顺序、也没有采样级漂移。跨格式（DSD 2.8MHz + TTA 44.1k）拼接统一到 44100Hz 成功。

实测：狗尿馆删掉 29.24–39.24 → 两段 29.2s + 77.7s（合计 1:46.96），撤销/重做各回退一步；
3 段拼接试听 1960ms 就绪；应用内导出 2 段 10.0s → `_拼接1.mp3` 393KB（单段 198KB 的两倍）。

⚠️ 已知边界：删除选区只作用于**当前曲目**的片段（别的曲目片段不该按本曲时间轴切）；
「铃声模板」还没做。

## M5.2 剪辑工程持久化（2026-11-20 第四轮）

编辑轨不再「切曲目就没」——可以存下来继续编，也能导出成文件换机/备份。

- **库表** `clip_projects`（schema v2，走增量迁移 `MIGRATIONS`，老库自动升）：
  `name / track_path / segments_json / opts_json / total_s / created_at / updated_at`
- **`core/projects.mjs`**：`saveProject`（带 id 即更新）/ `listProjects` / `loadProject` / `deleteProject`，
  外加 `buildProjectFile` / `parseProjectFile` 做 `.yxproj`（纯 JSON）往返。
- **界面**：编辑轨卡片里多一行「工程」——工程名输入、保存修改、打开工程下拉、导出文件、导入文件、
  删除工程，右侧黄点「未保存」/绿字「已保存」。撤销重做、加片段、删除选区都会把状态标脏。
- 打开工程会顺带还原导出参数（格式/码率/位深/采样率/淡入淡出）。

⚠️ 踩到的两个坑（都已修）：
1. **新建空库拿不到新表**：`migrate()` 对空库原本直接 `user_version = SCHEMA_VERSION`，
   跳过了增量迁移 → 库版本是 v2 但 `clip_projects` 不存在。改成「先认领 v1，再跑迁移」。
2. **同一毫秒保存的工程顺序不稳**：`ORDER BY updated_at DESC` 会打平，补 `id DESC` 兜底。

回归 `npm run test:projects`（24 项：真建库、增改查删、文件往返、坏文件拒绝、片段净化）。
实测：狗尿馆删两段 → 保存「回归工程A」→ 撤销标脏 → 从下拉打开还原 2 段并回到「已保存」；
导出 `.yxproj` 再导入得到同名工程（2 段 / 106.96s / 无缺失片段）。

## 播放能力优化（2026-11-20 第六轮）

先量后改。基线（CDP 实测，119.7 秒 DSD + 5 秒样本）：

| 指标 | 优化前 | 优化后 |
|---|---|---|
| 位置刷新率 | **5 Hz**（200ms 定时器） | **60 Hz**（rAF，封顶 60） |
| 引擎A seek 反映（点→UI 到位） | 128ms（受 tick 拖累） | **11 ms** |
| DSD seek 真实到位 | 406ms | 458ms（硬件解码决定的底噪，没变） |
| DSD seek 期间 UI | 立刻跳到目标，声音还在旧位置 | 亮「跳转中」，声音立刻静音 |
| 暂停时 seek | **会自动开播**（bug） | 保持暂停 |
| 切歌/暂停 | 波形硬切 → 「咔」声 | 6ms 包络渐入渐出 |

### 改了什么

1. **tick 从 200ms 定时器改成 rAF**（封顶 60fps）。IPC（桌面歌词 + 迷你窗）反而压到 10Hz——
   歌词不需要 16ms 精度，这样既跟得上耳朵又省掉 6 倍 IPC。
   后台（最小化）由 125ms 定时器兜底，配合窗口的 `backgroundThrottling: false`。
2. **引擎B seek 不再放「旧位置的声音」**：先 `play=false` + `reset` 再启动解码泵，
   等缓冲两包（≈170ms）才出声。旧实现是等 `decode()` 返回才 reset，
   这期间环形缓冲里上一段的尾巴会继续播出去——实测能听到 0.3~0.5 秒错误位置。
3. **暂停时 seek 不自动播放**：`playViaB` 有了 `autoplay` 参数，跟着 `this.playing` 走。
4. **6ms 包络防爆音**：工作节点消费时乘一个线性包络，`play=false` 时 6ms 内降到 0 再停。

### 顺手挖出一个真 bug（第 3 首会卡死）

`swapToPreloaded()` 做无缝换轨时把 `_elActive` 与 `elB` 互换，但 `elA` 指针没跟着更新，
而 `playViaA()` 又硬编码用 `this.elA`。于是**第一次无缝换轨之后，第三次播放会对着已停用的元素
等 `canplay`**：声音没了，UI 还在显示「正在播放」，而且不会报错。
改成「两个元素槽 + `idleEl()` 取空闲槽」的模型；`playViaA` 同时监听 `canplay`/`loadeddata`
并加 1.2s 兜底，避免某些短 wav/opus 只发 `loadeddata` 时干等。

回归：新增 `scripts/test-player-live.mjs`（9 项，需应用在跑）——连播 3 首引擎A、
tick ≥30、A seek <300ms、DSD 首声/seek 到位、seek 时亮灯、暂停不自动播。
外加 `test:worklet`（包络后仍逐样本零误差）、`test:decode`、`smoke` 34 项。

## M5.2 整体增益 + 铃声模板（2026-11-20 第五轮）

- **`src/shared/audio-filters.mjs`**：`buildAudioFilters()` 统一生成滤镜串，顺序固定为
  **先 `volume=XdB` 再 `afade`**——反过来先淡化再放大，淡入起点会被抬起来，听感像「突然出声」。
  增益夹在 ±24dB，淡化各自不超过总时长一半；`gainToLinear()` 给试听用 GainNode 复现同样响度。
- **整体增益**：选区导出与编辑轨导出都吃 `gainDb`；试听时挂 GainNode，拖动增益**实时变响**，
  「听到什么就导出什么」。正向增益会提示可能削顶。
- **铃声模板**：一键套用 `≤40s + 淡入 0.4s + 淡出 2.5s + MP3 320k`，命名 `原曲名_铃声n`。
  截断下沉到 core（`clampRingtoneRange`），UI/IPC 不再各写一遍。

实测（FLAC 无损便于量响度）：+6dB 响度比 **1.995**、−6dB **0.501**，与 dB 换算一致；
铃声 45s 选区被截到 **40.03s**，尾部 RMS 0.0148 vs 中段 0.1485（淡出生效）；
应用内点「铃声模板」311ms 出片，导出文件带 +6dB（比值 1.982，MP3 有损略偏）。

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
