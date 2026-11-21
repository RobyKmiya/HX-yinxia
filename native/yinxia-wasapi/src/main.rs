// 音匣 · 引擎C 侧车（WASAPI 独占输出，bit-perfect PCM / DoP）
//
// 协议（与 src/main/core/engineC.mjs 成对实现，改动务必同步回归 scripts/test-sidecar.mjs）：
//   stdin  二进制帧：[u8 type][u32 LE len][payload]；type 0x01=控制命令(JSON)，0x02=音频数据
//   stdout JSON 行：事件流（opened/position/underrun/drained/error/…）
//
// 设计要点：
//   * 独占模式协商失败不猜格式：候选容器逐个 is_supported_exclusive_with_quirks，全败报
//     format-unsupported，由主进程回退引擎B（绝不私改采样率破坏 bit-perfect）。
//   * 背压：音频线程只在设备有空间时从环形缓冲取数；缓冲满则 stdin 读取端阻塞
//     （条件变量），OS 管道水位随之顶住 Node 侧 ffmpeg —— 天然节流，无需计数协议。
//   * 音量在「出环进设备」时施加（立即生效）；DoP 模式一律直通（动字节会毁掉 0x05/0xFA
//     标记，DAC 立刻掉回 PCM 模式）。
//   * eof 语义：收到 eof 且环形缓冲与设备缓冲都排空 → 发 drained 并清 eof 标志；
//     若 drained 之前又来数据（无缝接缝），照常续播，eof 由主进程在接缝时撤回。
use serde::Deserialize;
use serde_json::json;
use std::io::{BufWriter, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};
use wasapi::*;

const HDR: usize = 5; // 帧头：1B type + 4B len
const RING_CAP: usize = 32 * 1024 * 1024; // 32MB：DSD512 DoP(11.3MB/s) 也有 ~2.8 秒余量
const VOL_MAX: f64 = 4.0;

// AUDCLNT_E_* HRESULT（数值来自 windows crate 0.62 Win32/Media/Audio，勿凭记忆改）
const E_UNSUPPORTED_FORMAT: i32 = 0x88890008u32 as i32;
const E_DEVICE_IN_USE: i32 = 0x8889000Au32 as i32;
const E_EXCLUSIVE_NOT_ALLOWED: i32 = 0x8889000Eu32 as i32;
const E_DEVICE_INVALIDATED: i32 = 0x88890004u32 as i32;
const E_BUFFER_SIZE_NOT_ALIGNED: i32 = 0x88890019u32 as i32;
const E_ENDPOINT_CREATE_FAILED: i32 = 0x8889000Fu32 as i32;
const E_RESOURCES_INVALIDATED: i32 = 0x88890026u32 as i32;
const E_BUFFER_SIZE_ERROR: i32 = 0x88890016u32 as i32;

static OUT: LazyLock<Mutex<BufWriter<std::io::Stdout>>> =
    LazyLock::new(|| Mutex::new(BufWriter::new(std::io::stdout())));

fn emit(v: serde_json::Value) {
    let mut out = OUT.lock().unwrap();
    let _ = writeln!(out, "{v}");
    let _ = out.flush();
}

fn emit_err(code: &str, message: &str, phase: &str) {
    emit(json!({ "ev": "error", "code": code, "message": message, "phase": phase }));
}

fn hresult_code(e: &WasapiError) -> Option<i32> {
    if let WasapiError::Windows(w) = e {
        Some(w.code().0)
    } else {
        None
    }
}

fn open_err_code(e: &WasapiError) -> &'static str {
    match hresult_code(e) {
        Some(E_UNSUPPORTED_FORMAT) => "format-unsupported",
        Some(E_DEVICE_IN_USE) => "device-in-use",
        Some(E_EXCLUSIVE_NOT_ALLOWED) => "exclusive-not-allowed",
        Some(E_BUFFER_SIZE_ERROR) => "buffer-size-error",
        Some(E_DEVICE_INVALIDATED) | Some(E_ENDPOINT_CREATE_FAILED) | Some(E_RESOURCES_INVALIDATED) => {
            "device-lost"
        }
        _ => "open-failed",
    }
}

// ---------------- 环形缓冲（帧级不变量：内容长度始终是 blockalign 整数倍，主进程保证） ----------------
struct Ring {
    buf: Vec<u8>,
    head: usize, // 读位置
    len: usize,
}

impl Ring {
    fn new(cap: usize) -> Self {
        Ring { buf: vec![0u8; cap], head: 0, len: 0 }
    }
    fn free(&self) -> usize {
        self.buf.len() - self.len
    }
    fn push(&mut self, data: &[u8]) -> usize {
        let n = data.len().min(self.free());
        if n == 0 {
            return 0;
        }
        let tail = (self.head + self.len) % self.buf.len();
        let first = n.min(self.buf.len() - tail);
        self.buf[tail..tail + first].copy_from_slice(&data[..first]);
        if n > first {
            self.buf[..n - first].copy_from_slice(&data[first..n]);
        }
        self.len += n;
        n
    }
    fn take(&mut self, out: &mut [u8]) -> usize {
        let n = out.len().min(self.len);
        if n == 0 {
            return 0;
        }
        let head = self.head;
        let first = n.min(self.buf.len() - head);
        out[..first].copy_from_slice(&self.buf[head..head + first]);
        if n > first {
            out[first..n].copy_from_slice(&self.buf[..n - first]);
        }
        self.head = (head + n) % self.buf.len();
        self.len -= n;
        n
    }
    fn clear(&mut self) {
        self.head = 0;
        self.len = 0;
    }
}

struct Shared {
    ring: Mutex<Ring>,
    cv: Condvar,
    volume: Mutex<f64>,
    dop: AtomicBool,
    eof: AtomicBool,
    alive: AtomicBool, // 有打开的流
}

impl Shared {
    fn new() -> Self {
        Shared {
            ring: Mutex::new(Ring::new(RING_CAP)),
            cv: Condvar::new(),
            volume: Mutex::new(1.0),
            dop: AtomicBool::new(false),
            eof: AtomicBool::new(false),
            alive: AtomicBool::new(false),
        }
    }
}

// stdin 线程推音频：缓冲满就等（超时兜底），OS 管道水位自然顶住上游
fn push_audio(shared: &Shared, mut data: &[u8]) {
    let mut guard = shared.ring.lock().unwrap();
    loop {
        let acc = guard.push(data);
        data = &data[acc..];
        if data.is_empty() {
            shared.cv.notify_all();
            return;
        }
        let (g, _t) = shared.cv.wait_timeout(guard, Duration::from_millis(300)).unwrap();
        guard = g;
    }
}

// ---------------- 音量（定点 i32，出环时施加；passthrough 时纯 memcpy） ----------------
fn apply_volume(data: &mut [u8], storebits: u16, factor: i32) {
    match storebits {
        16 => {
            for c in data.chunks_exact_mut(2) {
                let s = i16::from_le_bytes([c[0], c[1]]) as i64;
                let v = (s * factor as i64) >> 16;
                let v = v.clamp(i16::MIN as i64, i16::MAX as i64) as i16;
                c[..2].copy_from_slice(&v.to_le_bytes());
            }
        }
        24 => {
            // 3 字节小端有符号
            for c in data.chunks_exact_mut(3) {
                let s = ((c[0] as i32) | ((c[1] as i32) << 8) | ((c[2] as i8 as i32) << 16)) as i64;
                let v = (s * factor as i64) >> 16;
                let v = v.clamp(-(1 << 23), (1 << 23) - 1) as i32;
                c[0] = v as u8;
                c[1] = (v >> 8) as u8;
                c[2] = (v >> 16) as u8;
            }
        }
        32 => {
            for c in data.chunks_exact_mut(4) {
                let s = i32::from_le_bytes([c[0], c[1], c[2], c[3]]) as i64;
                let v = (s * factor as i64) >> 16;
                let v = v.clamp(i32::MIN as i64, i32::MAX as i64) as i32;
                c[..4].copy_from_slice(&v.to_le_bytes());
            }
        }
        _ => {}
    }
}

// ---------------- 音频线程 ----------------
enum Cmd {
    Open(OpenSpec),
    Pause,
    Resume,
    Flush,
    Close,
    Exit,
}

#[derive(Deserialize)]
struct OpenSpec {
    rate: u32,
    bits: u16,
    #[serde(default = "default_channels")]
    channels: u16,
    #[serde(default)]
    dop: bool,
    #[serde(rename = "deviceId", default)]
    device_id: Option<String>,
    #[serde(default = "default_volume")]
    volume: f64,
}
fn default_channels() -> u16 {
    2
}
fn default_volume() -> f64 {
    1.0
}

struct OpenState {
    client: AudioClient,
    render: AudioRenderClient,
    event: Handle,
    storebits: u16,
    rate: u32,
    channels: u16,
    blockalign: usize,
    buffer_frames: u32,
    paused: bool,
    frames: u64,              // 自 open/flush 起提交到设备的帧数
    committed_since_eof: u64, // eof 后已提交的整缓冲数（排空判定用，padding 在此模式不可靠）
    first_commit: bool,       // 首次提交跳过周期节流（空缓冲启动必须立刻喂数据唤醒设备）
    last_commit: Instant,     // 节流基准：上次整缓冲提交时刻
    underruns: u64,
    scratch: Vec<u8>,
    last_pos_emit: Instant,
    last_underrun_emit: Instant,
}

fn resolve_device(device_id: &Option<String>) -> Result<Device, WasapiError> {
    let enumerator = DeviceEnumerator::new()?;
    match device_id {
        Some(id) if !id.is_empty() => {
            for dev in &enumerator.get_device_collection(Direction::Render)? {
                let dev = dev?;
                if dev.get_id()? == *id {
                    return Ok(dev);
                }
            }
            Err(WasapiError::DeviceNotFound(id.clone()))
        }
        _ => enumerator.get_default_device(Direction::Render),
    }
}

fn open_device(spec: &OpenSpec) -> Result<OpenState, (String, String)> {
    // 入参闸门：COM 探测对畸形参数可能卡死驱动，必须先挡掉（回归用 channels=99 探过雷）
    if !(1..=2_000_000).contains(&spec.rate)
        || !matches!(spec.bits, 16 | 24 | 32)
        || !(1..=8).contains(&spec.channels)
        || !spec.volume.is_finite()
    {
        return Err(("format-unsupported".into(), format!("参数越界 rate={} bits={} ch={}", spec.rate, spec.bits, spec.channels)));
    }
    let device = resolve_device(&spec.device_id)
        .map_err(|e| ("device-not-found".into(), format!("{e}")))?;
    let mut client = device
        .get_iaudioclient()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;

    // 容器候选：24bit 先试 24-in-32（USB DAC 最普遍），再试紧凑 24；16/32 只有一种。
    let candidates: &[(usize, usize)] = if spec.dop {
        &[(32, 24), (24, 24)]
    } else {
        match spec.bits {
            16 => &[(16, 16)],
            24 => &[(32, 24), (24, 24)],
            _ => &[(32, 32)],
        }
    };
    let channels = spec.channels.max(1) as usize;
    let mut fmt: Option<WaveFormat> = None;
    let mut last_err: Option<WasapiError> = None;
    for &(store, valid) in candidates {
        let want = WaveFormat::new(store, valid, SampleType::Int, spec.rate as usize, channels, None);
        match client.is_supported_exclusive_with_quirks(&want) {
            Ok(got) => {
                fmt = Some(got);
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }
    let fmt = fmt.ok_or_else(|| {
        let detail = last_err
            .as_ref()
            .map(|e| format!("{e}"))
            .unwrap_or_else(|| "无候选容器".into());
        (
            "format-unsupported".to_string(),
            format!("{}Hz {}bit x{} 全部容器被拒：{}", spec.rate, spec.bits, channels, detail),
        )
    })?;

    let rate = fmt.get_samplespersec() as u32;
    let storebits = fmt.get_bitspersample() as u16;
    let nch = fmt.get_nchannels() as u16;
    let blockalign = fmt.get_blockalign() as usize;

    // 事件驱动独占：周期 = 1.5×最小周期，128 字节对齐（Intel HDA 等驱动的要求）
    let (_def_period, min_period) = client
        .get_device_period()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;
    let period = client
        .calculate_aligned_period_near(3 * min_period / 2, Some(128), &fmt)
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;
    let mode = StreamMode::EventsExclusive { period_hns: period };

    // 献祭轮（A/B 对照实证，勿删）：设备冷启动后的首个独占会话会被部分驱动
    // （Realtek@176.4k 实测）静默拒绝消费——事件风暴、中途楔死、GetBuffer 悬挂。
    // 先开一次独占（init+start+提交一个静音整缓冲+stop+释放）把设备唤醒，再走
    // 真正开播。唤醒是设备级状态，跨进程有效；代价几毫秒。
    {
        let warm_fmt = fmt.clone();
        let warm_res = (|| -> Result<(), WasapiError> {
            let mut warm = device.get_iaudioclient()?;
            warm.initialize_client(&warm_fmt, Direction::Render, StreamMode::EventsExclusive { period_hns: period }, None)?;
            let wbuf = warm.get_buffer_size()?;
            if let Ok(rc) = warm.get_audiorenderclient() {
                let _ = rc.write_to_device(&vec![0u8; wbuf as usize * warm_fmt.get_blockalign() as usize], None);
            }
            warm.start_stream()?;
            let _ = warm.stop_stream();
            Ok(())
        })();
        if let Err(e) = warm_res {
            eprintln!("[warmup] 献祭轮失败（继续正常开播）: {e}");
        }
    }

    // Initialize；缓冲不对齐按 MS 文档流程恢复（取对齐帧数→换算周期→重建客户端→重试一次）
    let mut init_result = client.initialize_client(&fmt, Direction::Render, mode, None);
    if let Err(e) = &init_result {
        if hresult_code(e) == Some(E_BUFFER_SIZE_NOT_ALIGNED) {
            let bufsize = client.get_buffer_size().map_err(|e2| ("open-failed".into(), format!("{e2}")))?;
            let aligned = calculate_period_100ns(bufsize as i64, rate as i64);
            client = device
                .get_iaudioclient()
                .map_err(|e2| (open_err_code(&e2).to_string(), format!("{e2}")))?;
            let mode2 = StreamMode::EventsExclusive { period_hns: aligned };
            init_result = client.initialize_client(&fmt, Direction::Render, mode2, None);
        }
    }
    init_result.map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;

    let event = client
        .set_get_eventhandle()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;
    let render = client
        .get_audiorenderclient()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;
    let buffer_frames = client
        .get_buffer_size()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;

    // 不预填：独占+事件模式下「满缓冲 + 未提交」会让设备冻结（padprobe 实证），
    // 空缓冲启动由首个整缓冲提交唤醒。
    client
        .start_stream()
        .map_err(|e| (open_err_code(&e).to_string(), format!("{e}")))?;

    *shared_volume().lock().unwrap() = spec.volume.clamp(0.0, VOL_MAX);
    Ok(OpenState {
        client,
        render,
        event,
        storebits,
        rate,
        channels: nch,
        blockalign,
        buffer_frames,
        paused: false,
        frames: 0,
        committed_since_eof: 0,
        first_commit: true,
        last_commit: Instant::now() - Duration::from_secs(1),
        underruns: 0,
        scratch: Vec::with_capacity(RING_CAP.min(1 << 22)),
        last_pos_emit: Instant::now(),
        last_underrun_emit: Instant::now() - Duration::from_secs(1),
    })
}

fn shared_volume() -> &'static Mutex<f64> {
    static V: LazyLock<Mutex<f64>> = LazyLock::new(|| Mutex::new(1.0));
    &V
}

fn render_pass(st: &mut OpenState, shared: &Shared) {
    // 独占+事件模式的铁律（padprobe 多轮实证，勿改）：
    //  1) 唯一合法写入 = 整缓冲提交 GetBuffer(bufferFrames)：恒成功；部分提交按可用量
    //     校验，padding 满时直接 AUDCLNT_E_BUFFER_SIZE_ERROR(0x88890016)。
    //  2) padding 查询不可靠且因驱动而异（DGM20 诚实 / Realtek 恒返回满缓冲），
    //     任何基于 padding 的防护都会误判——不碰 padding，排空判定用帧数记账。
    //  3) 事件偶发风暴式连发（1ms 数次）：按周期节流，防止数据被事件驱动灌成 4 倍速。
    let buf = st.buffer_frames as usize;
    let period_ms = (buf as f64 / st.rate as f64) * 1000.0;
    if !st.first_commit && st.last_commit.elapsed().as_secs_f64() * 1000.0 < period_ms * 0.5 {
        return; // 半个周期内已提交过：跳过（正常事件率不受影响）
    }
    let eof_set = shared.eof.load(Ordering::Relaxed);
    let ring_empty = shared.ring.lock().unwrap().len == 0;
    // eof + 环空 + 已提交 ≥2 个整缓冲 → 尾巴必已播完 → drained
    if eof_set && ring_empty && st.committed_since_eof >= 2 * st.buffer_frames as u64 {
        shared.eof.store(false, Ordering::Relaxed);
        st.committed_since_eof = 0;
        emit(json!({ "ev": "drained", "frames": st.frames }));
        return;
    }
    let want = buf * st.blockalign;
    if st.scratch.len() < want {
        st.scratch.resize(want, 0);
    }
    let got = {
        let mut ring = shared.ring.lock().unwrap();
        let n = ring.take(&mut st.scratch[..want]);
        shared.cv.notify_all();
        n
    };
    if got < want {
        st.scratch[got..want].fill(0); // 整缓冲提交，不足补零（静音）
    }
    if got > 0 {
        let factor = {
            let v = *shared_volume().lock().unwrap();
            ((v * 65536.0) as i32).clamp(0, (VOL_MAX * 65536.0) as i32)
        };
        let passthrough = shared.dop.load(Ordering::Relaxed) || factor == 65536;
        if !passthrough {
            apply_volume(&mut st.scratch[..got], st.storebits, factor);
        }
    }
    if let Err(e) = st.render.write_to_device(&st.scratch[..want], None) {
        emit_err("device-lost", &format!("{e}"), "render");
        return;
    }
    st.first_commit = false;
    st.last_commit = Instant::now();
    st.frames += buf as u64;
    if eof_set {
        st.committed_since_eof += buf as u64;
    } else {
        st.committed_since_eof = 0;
    }
    // 欠载：补了零且不是 eof 排空尾巴
    if got < want && !eof_set {
        st.underruns += 1;
        if st.last_underrun_emit.elapsed() >= Duration::from_millis(500) {
            st.last_underrun_emit = Instant::now();
            emit(json!({ "ev": "underrun", "count": st.underruns }));
        }
    }
    if st.last_pos_emit.elapsed() >= Duration::from_millis(200) {
        st.last_pos_emit = Instant::now();
        emit(json!({ "ev": "position", "frames": st.frames }));
    }
    shared.cv.notify_all();
}

/// 统一命令处理（try_recv 与空闲 recv_timeout 两条路都走这里，
/// 否则 recv_timeout 收到的消息会被当成 sleep 副产物丢掉——第一版就栽在这里）
fn handle_cmd(state: &mut Option<OpenState>, shared: &Shared, cmd: Cmd) -> bool {
    match cmd {
        Cmd::Exit => {
            if let Some(st) = state {
                let _ = st.client.stop_stream();
            }
            emit(json!({ "ev": "closed", "reason": "exit" }));
            return true;
        }
        Cmd::Open(spec) => {
            // 隐式重开：先释放旧设备
            if let Some(st) = state {
                let _ = st.client.stop_stream();
            }
            *state = None;
            shared.alive.store(false, Ordering::Relaxed);
            shared.ring.lock().unwrap().clear();
            shared.eof.store(false, Ordering::Relaxed);
            shared.dop.store(spec.dop, Ordering::Relaxed);
            match open_device(&spec) {
                Ok(st) => {
                    emit(json!({
                        "ev": "opened", "rate": st.rate, "bits": if spec.dop { 24 } else { st.storebits },
                        "container": st.storebits, "channels": st.channels,
                        "dop": spec.dop, "bufferFrames": st.buffer_frames,
                        "periodFrames": st.buffer_frames
                    }));
                    *state = Some(st);
                    shared.alive.store(true, Ordering::Relaxed);
                }
                Err((code, msg)) => emit_err(&code, &msg, "open"),
            }
        }
        Cmd::Pause => {
            if let Some(st) = state {
                if !st.paused {
                    let _ = st.client.stop_stream();
                    st.paused = true;
                    emit(json!({ "ev": "paused" }));
                }
            }
        }
        Cmd::Resume => {
            if let Some(st) = state {
                if st.paused {
                    let _ = st.client.start_stream();
                    st.paused = false;
                    emit(json!({ "ev": "resumed" }));
                }
            }
        }
        Cmd::Flush => {
            if let Some(st) = state {
                // stop → reset（清设备缓冲，seek 不放旧声音）→ 恢复原状态
                let _ = st.client.stop_stream();
                let _ = st.client.reset_stream();
                if !st.paused {
                    let _ = st.client.start_stream();
                }
                st.frames = 0;
                st.committed_since_eof = 0;
                st.last_commit = Instant::now() - Duration::from_secs(1); // flush 后允许立即提交
                st.last_pos_emit = Instant::now();
            }
            shared.eof.store(false, Ordering::Relaxed);
            shared.ring.lock().unwrap().clear();
            shared.cv.notify_all();
            emit(json!({ "ev": "flushed" }));
        }
        Cmd::Close => {
            if let Some(st) = state {
                let _ = st.client.stop_stream();
                emit(json!({ "ev": "closed", "frames": st.frames, "underruns": st.underruns }));
            }
            *state = None;
            shared.alive.store(false, Ordering::Relaxed);
            shared.ring.lock().unwrap().clear();
            shared.eof.store(false, Ordering::Relaxed);
        }
    }
    false
}

fn audio_loop(rx: std::sync::mpsc::Receiver<Cmd>, shared: Arc<Shared>) {
    let _ = initialize_mta();
    let mut state: Option<OpenState> = None;
    loop {
        // 先清空命令队列
        loop {
            match rx.try_recv() {
                Ok(cmd) => {
                    if handle_cmd(&mut state, &shared, cmd) {
                        return;
                    }
                }
                Err(_) => break,
            }
        }
        match &mut state {
            Some(st) => {
                // 关键：事件或 80ms 超时都要跑一轮 render。
                // MSDN 行为：设备缓冲被完全排空后，事件驱动模式不再置位信号——
                // 只靠事件的话，欠载一次就永远沉默（实测 render#1/#2 后信号停发），
                // drained 检测同样依赖超时兜底。暂停时跳过 render（设备已停，别动缓冲）。
                let _signaled = st.event.wait_for_event(80);
                if !st.paused {
                    render_pass(st, &shared);
                }
            }
            None => match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(cmd) => {
                    if handle_cmd(&mut state, &shared, cmd) {
                        return;
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    let _ = handle_cmd(&mut state, &shared, Cmd::Exit);
                    return;
                }
            },
        }
    }
}

// ---------------- stdin 读取线程 ----------------
#[derive(Deserialize)]
#[serde(tag = "cmd")]
enum Ctrl {
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "list")]
    List,
    #[serde(rename = "list-formats")]
    ListFormats {
        #[serde(rename = "deviceId")]
        device_id: Option<String>,
    },
    #[serde(rename = "open")]
    Open {
        #[serde(flatten)]
        spec: OpenSpec,
    },
    #[serde(rename = "pause")]
    Pause,
    #[serde(rename = "resume")]
    Resume,
    #[serde(rename = "flush")]
    Flush,
    #[serde(rename = "eof")]
    Eof,
    #[serde(rename = "close")]
    Close,
    #[serde(rename = "volume")]
    Volume { v: f64 },
}

fn read_exact_or_eof(r: &mut impl Read, buf: &mut [u8]) -> bool {
    let mut done = 0;
    while done < buf.len() {
        match r.read(&mut buf[done..]) {
            Ok(0) => return false,
            Ok(n) => done += n,
            Err(_) => return false,
        }
    }
    true
}

fn device_list() -> serde_json::Value {
    list_devices_inner().unwrap_or_else(|e| {
        emit_err("enumerate-failed", &format!("{e}"), "list");
        json!({ "ev": "devices", "devices": [] })
    })
}

fn list_devices_inner() -> Result<serde_json::Value, WasapiError> {
    let enumerator = DeviceEnumerator::new()?;
    let default_id = enumerator
        .get_default_device(Direction::Render)
        .ok()
        .and_then(|d| d.get_id().ok());
    let mut devs = Vec::new();
    for dev in &enumerator.get_device_collection(Direction::Render)? {
        let dev = dev?;
        let state = dev.get_state()?;
        devs.push(json!({
            "id": dev.get_id()?,
            "name": dev.get_friendlyname()?,
            "default": default_id.as_deref() == Some(dev.get_id()?.as_str()),
            "active": matches!(state, DeviceState::Active),
        }));
    }
    Ok(json!({ "ev": "devices", "devices": devs }))
}

fn device_formats(device_id: Option<&str>) {
    let res = (|| -> Result<serde_json::Value, WasapiError> {
        let enumerator = DeviceEnumerator::new()?;
        let device = match device_id.filter(|s| !s.is_empty()) {
            Some(id) => {
                let mut found = None;
                for dev in &enumerator.get_device_collection(Direction::Render)? {
                    let dev = dev?;
                    if dev.get_id()? == id {
                        found = Some(dev);
                        break;
                    }
                }
                found.ok_or_else(|| WasapiError::DeviceNotFound(id.to_string()))?
            }
            None => enumerator.get_default_device(Direction::Render)?,
        };
        let name = device.get_friendlyname()?;
        let mut probe = CapabilityProbe::new(&device)?;
        let mut seen = std::collections::BTreeSet::new();
        for wf in probe.supported_formats_all_rates() {
            if !matches!(wf.get_subformat(), Ok(SampleType::Int)) {
                continue;
            }
            seen.insert((
                wf.get_samplespersec(),
                wf.get_validbitspersample(),
                wf.get_bitspersample(),
                wf.get_nchannels() as u32,
            ));
        }
        let formats: Vec<[u32; 4]> = seen
            .into_iter()
            .map(|(r, v, s, c)| [r, u32::from(v), u32::from(s), c])
            .collect();
        Ok(json!({ "ev": "formats", "deviceId": device.get_id()?, "name": name, "formats": formats }))
    })();
    match res {
        Ok(v) => emit(v),
        Err(e) => emit_err("probe-failed", &format!("{e}"), "list-formats"),
    }
}

fn stdin_loop(tx: std::sync::mpsc::Sender<Cmd>, shared: Arc<Shared>) {
    let _ = initialize_mta(); // 枚举/探测需要 COM
    let mut stdin = std::io::stdin().lock();
    let mut hdr = [0u8; HDR];
    let mut buf: Vec<u8> = Vec::new();
    loop {
        if !read_exact_or_eof(&mut stdin, &mut hdr) {
            let _ = tx.send(Cmd::Exit);
            return;
        }
        let ftype = hdr[0];
        let len = u32::from_le_bytes([hdr[1], hdr[2], hdr[3], hdr[4]]) as usize;
        if len > 512 * 1024 * 1024 {
            emit_err("bad-frame", "帧长超限", "stdin");
            return;
        }
        buf.clear();
        buf.resize(len, 0);
        if !read_exact_or_eof(&mut stdin, &mut buf) {
            let _ = tx.send(Cmd::Exit);
            return;
        }
        match ftype {
            0x02 => {
                // 音频块：无流时直接丢（主进程只在 opened 后才泵数据）
                if shared.alive.load(Ordering::Relaxed) {
                    push_audio(&shared, &buf);
                }
            }
            0x01 => {
                let cmd: Result<Ctrl, _> = serde_json::from_slice(&buf);
                match cmd {
                    Ok(Ctrl::Ping) => emit(json!({ "ev": "pong" })),
                    Ok(Ctrl::List) => {
                        let v = device_list();
                        emit(v);
                    }
                    Ok(Ctrl::ListFormats { device_id }) => device_formats(device_id.as_deref()),
                    Ok(Ctrl::Open { spec }) => {
                        if tx.send(Cmd::Open(spec)).is_err() {
                            return;
                        }
                    }
                    Ok(Ctrl::Pause) => {
                        let _ = tx.send(Cmd::Pause);
                    }
                    Ok(Ctrl::Resume) => {
                        let _ = tx.send(Cmd::Resume);
                    }
                    Ok(Ctrl::Flush) => {
                        shared.ring.lock().unwrap().clear();
                        shared.cv.notify_all();
                        let _ = tx.send(Cmd::Flush);
                    }
                    Ok(Ctrl::Eof) => shared.eof.store(true, Ordering::Relaxed),
                    Ok(Ctrl::Close) => {
                        let _ = tx.send(Cmd::Close);
                    }
                    Ok(Ctrl::Volume { v }) => {
                        *shared_volume().lock().unwrap() = v.clamp(0.0, VOL_MAX);
                    }
                    Err(e) => emit_err("bad-cmd", &format!("{e}"), "stdin"),
                }
            }
            _ => emit_err("bad-frame", "未知帧类型", "stdin"),
        }
    }
}

fn main() {
    // panic=abort 下默认钩子的输出可能被吞，显式留桩便于定位（回归期曾静默死过进程）
    std::panic::set_hook(Box::new(|info| {
        eprintln!("[PANIC] {info}\n{}", std::backtrace::Backtrace::force_capture());
    }));
    let shared = Arc::new(Shared::new());
    let (tx, rx) = std::sync::mpsc::channel::<Cmd>();
    emit(json!({ "ev": "ready", "version": "1.0.0", "pid": std::process::id() }));
    let tx2 = tx.clone();
    let sh2 = shared.clone();
    let audio = std::thread::spawn(move || audio_loop(rx, sh2));
    stdin_loop(tx2, shared);
    // stdin 关闭（父进程退出/崩溃）→ Exit 已发送，等音频线程收尾
    let _ = audio.join();
}
