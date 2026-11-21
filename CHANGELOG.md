# 音匣 YinXia 更新日志

> 蓝白色调的本地音乐管理播放器。设计方案：`D:\DSH\ZCODE\designs-20261120-音匣-设计方案.md`

## 0.4.0（2026-11-21，观感升级）

### 主题系统（8 套预设）
- 语义 CSS 变量引擎（29 个 token）：28 处硬编码色全部收编，蓝白默认主题逐值不变
- 8 套主题：蓝白（默认）/ 樱雪 / 薄荷 / 暮山紫 / 落日橘 / 松石 / 暗夜·蓝（深色）/ 暗夜·鎏金（深色）
- 主题色卡点击即换（View Transitions 圆形扩散过渡，从色卡位置发起）；背景为渐变模式时自动跟随主题签名渐变
- 暗色主题的「标题强调色」语义修正（deep = 亮标题色），深底可读性实测通过

### 半透明材质
- 应用内玻璃层（backdrop-filter blur+saturate）：侧栏/顶栏/播放条/队列面板/设置卡/批量条，可开关（off 自动回退纯色）
- 主窗 Win11 亚克力实验开关（`backgroundMaterial:'acrylic'`，默认关，重启生效，CSS 底色联动透明）

### 动效与动图
- 背景选择器收 GIF/AVIF（动图壁纸原生动）；新增「流动渐变」动态背景 3 预设（极光/霞光/深海，60~105s GPU 缓漂）
- 播放态微动效：封面呼吸光晕 + 均衡器小条（CSS-only）；播放键按压回弹；设置/统计视图入场 stagger
- 动效强度三档（完整/简约/关闭）+ prefers-reduced-motion 自动降档；全部 transform/opacity 合成器层，列表行不加动画

### 工程与兼容
- 新增 `src/renderer/src/theme.ts`（THEMES/GRADIENTS/LIVE_BGS/applyAppearance），App 与 MiniWindow 共用（消灭双份 GRADIENTS 漂移）
- `settings.appearance = { themeId, glass, motion, acrylic }`（deepMerge 兼容；删除从未被读取的死字段 `theme`）
- `settings:set` 广播 `appearance:changed` 到全部窗口（mini/设置双入口一致）；歌词窗只接管壳层变量，用户自定义歌词色不动
- 背景新增 `mode:'live'`（liveId 预设）；`bg.opacity` 旧死字段一并清理
- ConvertPanel/ClipPanel 硬编码蓝灰收编（32 处）

### 测试
- `test-theme.mjs` 25 项（THEMES 完整性/g1~g6 逐字节兼容/默认值/style.css 收编抽查/三窗口接线）
- `test-appearance-live.mjs` 8 项（CDP：8 主题切换/无布局破坏/真实 UI 色卡路径/持久化/玻璃/动效开关/live 背景/动图上屏）
- 三主题截图人工查验（蓝白/樱雪/暗夜·蓝曲库+设置视图）+ 主冒烟 36 项回归全绿

## 0.3.0（2026-11-21，M6 顺序4）
> 蓝白色调的本地音乐管理播放器。设计方案：`D:\DSH\ZCODE\designs-20261120\01-音匣-设计方案.md`

## 0.3.0（2026-11-21，M6 顺序4）

### 引擎C：WASAPI 独占输出（bit-perfect 直出 DAC）
- Rust 侧车 `yinxia-wasapi.exe`（`wasapi` crate）：设备枚举 / 独占格式探测 / 事件驱动渲染 / stdio 帧协议（[type][len][payload] 帧 + JSON 行事件）
- PCM 整数直通：按源采样率/位深/声道原样直出（16/24/32bit，容器自动协商 24-in-32 → 24 紧凑）；不 aresample、不动声道数，设备不支持即回退
- DoP（DSD over PCM，DoP open Standard v1.1）：DSF 直读 → 位序归一（LSB-first 位反转）→ 打包（0x05/0xFA 标记按帧交替、同帧 L/R 同值、老位在 t0）→ DSD64→176.4k / 128→352.8k / 256→705.6k；单声道自动复制为立体声；DFF+DoP 明确报不支持（回退引擎B）
- 设置面板「音频输出」：引擎切换 / 输出设备选择 / DoP 开关 / 独占下软件音量（ReplayGain 折算进整数增益，DoP/直通模式不施加）；播放栏徽标「引擎C·独占 96k/24」或「引擎C·DoP×64」
- 无缝衔接：同格式预攒+主进程续流（DoP 标记相位跨曲连续）；格式不同走 drained 推进
- seek = 侧车 flush（stop+reset+start，设备缓冲同步清空）+ 泵重启，位置流带 base 对齐
- EQ 在独占模式不生效（保持 bit-perfect，面板有提示）；格式不支持/设备占用/独占被禁 → 自动回退引擎A/B

### 实测踩坑与修复（独占+事件模式）
- 整缓冲契约：唯一合法写入 = 每次事件提交整个缓冲；部分提交按可用量校验，padding 满即 AUDCLNT_E_BUFFER_SIZE_ERROR(0x88890016)
- padding 不可靠：GetCurrentPadding 因驱动而异（DGM20 诚实 / Realtek 恒返回满缓冲），一切基于 padding 的防护都会误判 → 排空判定改帧数记账
- 冷启动献祭轮：设备闲置后首个独占会话被部分驱动静默拒绝消费（事件风暴 → 中途楔死 → GetBuffer 悬挂）；open 前先做一次「init+start+提交单缓冲静音+stop+释放」的献祭轮唤醒，设备级状态跨进程有效
- 事件风暴节流：设备不消费时事件 1kHz 连发，按半周期节流防数据灌成倍速
- 位置流活性看门狗（6s 无心跳 → 判停摆 → code=-1 回退）；stdin 线程参数闸门（防畸形参数卡死 COM 探测）

### 测试与工程
- `test-sidecar.mjs` 14 项：协议/枚举/独占开播/协商一致/位置/暂停恢复/flush/drained/格式拒绝/无 panic
- `test-dop.mjs` 22 项：DSF 头解析/位序归一/块级交错/标记交替/跨块相位/双容器/单声道复制/多声道拒绝
- `test-engine-c.mjs` 15 项：管理器端到端（PCM 独占/seek/DoP 真机实播到 drained/DFF 拒绝/进程存活）
- `test-engine-c-live.mjs` 11 项：应用内 CDP 验收（设备枚举/灌库/独占开播/徽标/seek/暂停恢复/回退）
- 主冒烟 36 项回归全绿；`npm run build:sidecar` 一键编译并复制侧车；打包 `extraResources` 随包携带

## 0.2.0（2026-11-21）

### M5 转换中心 + 剪辑工作台
- 转换中心 v1：批量转码（参数可调）+ 元数据/封面迁移 + 无损校验 + 源缺失明确报错
- 剪辑台：波形峰值提取（ffmpeg 取峰 + 静态渲染，DSD 约 15.2ms/秒音频）+ 选区试听循环 + 选区导出（淡入淡出、自动入库）
- 删除选区 + 多段拼接 + 撤销/重做
- 整体增益 + 铃声模板（≤40s 自动淡出，320k）
- 剪辑工程持久化：存库继续编辑 + `.yxproj` 导出/导入
- 时间轴导出（`timeline-export`）

### 引擎与性能
- 引擎B 背压 + 无缝接缝（修复真实 DSD 下「每首歌只播 21 秒」）
- `probeDuration` 先读头信息：8 分钟 DSF 从 33257ms 降到 229~469ms
- 真实 DSD 三处问题修复（元数据丢失/声音碎片/seek 卡十秒）
- player 位置刷新 5Hz→60fps；seek 不再放旧声音

### 基础设施
- SQLite `user_version` 迁移框架（高版本库拒绝降级打开，防损坏）
- 启动日志 2MB 轮转
- git 版本基线建立

## 0.1.0（2026-11-20，M0–M4）

### M0 曲库底座
- Electron 44 + Vue3 + SQLite 曲库；文件夹扫描（music-metadata 标签解析/封面提取/文件名兜底/latin1 乱码修复）
- chokidar 实时监视、失联回收站视图、蓝白主题 UI

### M1 播放引擎
- 双引擎：A=Chromium 原生（mp3/wav/flac/ogg/opus/m4a）；B=ffmpeg→PCM→AudioWorklet（ape/wv/tta/dsf/dff/wma/aiff + A 失败兜底）
- 格式矩阵 12/12 实播全绿（含 DSD→PCM 滤波链，TAK 明确不支持）
- 引擎A 无缝衔接（预载换元素）、SMTC、托盘、任务栏缩略图按钮、播放统计

### M2 曲库管家
- 半星评分、14 种排序 + 自定义视图、手动/智能歌单（规则引擎）
- 批量操作台（范围多选 → 收藏/打星/加歌单/加队列/移出）
- M3U8 导入/导出/导出复制；好感度「最懂我」加权随机

### M3 歌词中心 + 桌面歌词
- 本地歌词自动识别导入（同名/双语拆分/子目录浅扫，标准扩展名并集）
- 解析器：LRC、明文 QRC/YRC（逐字）、加密 KRC（XOR+zlib 解密）
- 主窗歌词面板（滚动高亮/点击跳转/±0.1s 偏移/来源标注）
- 桌面歌词窗（透明置顶/卡拉OK 双层渐变/双语/锁定鼠标穿透/位置记忆/托盘开关）

### M4 Mini 悬浮窗 + 背景
- Mini 悬浮窗（340×96 控制条 / 64×64 折叠圆环 SVG 进度；手动窗口拖动 + 贴边吸附 + 右键原生菜单）
- 背景切换（6 蓝白渐变 + 自定义图片 + 模糊/暗化/不透明；主↔mini 同步）
- 桌面歌词样式可视化编辑器（实时预览广播）

### 其他
- 桌面快捷方式（蓝白音符图标，BMP/DIB ICO）
- 已知边界：TAK 不支持（FFmpeg 无解码器）；APE/DSD 只解不编
