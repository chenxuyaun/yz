//! 云章「多轨 NLE 智能视频剪辑引擎」（P0）。
//!
//! 能力边界：
//! - **多素材混剪与精准合成（`nle_render`）**：支持多段视频 + 图片混合入轨、片段级入出点裁剪、
//!   倍速（0.5x–2.0x）、独立跨镜转场（`xfade` + `acrossfade` / `concat`）、强制恒定帧率
//!   （`-vsync cfr`）与 48kHz 统一采样率防音画漂移、独立口播轨（A1）+ BGM 轨（A2）
//!   基于 `sidechaincompress` 的口播自动压低（Ducking），以及支持词级 `\k` 高亮的样式化 `.ass` 字幕烧录；
//! - **片段缩略条提取（`nle_extract_clip_thumbs`）**：按内容指纹缓存抽帧 JPEG 条带供时间线展示；
//! - **精准配音 + 字幕生成（`nle_narrate_tts`）**：优先用 `edge-tts --write-subtitles` 直出毫秒级原生 VTT，
//!   或调已配置语音服务 + STT 反向对齐；
//! - **多模态高光挑镜（`nle_vision_highlight_scan`）**：抽关键帧交给已配置视觉模型（VLM）打分与标注高光区间，
//!   未配 VLM 时透明降级为镜头切点/均匀采样分段。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use yz_kernel::UserData;

use crate::autocut::{ffprobe_path, probe_media};
use crate::dsh_bridge::{chat_complete_v2_blocking_with_images_and_tier, ChatMessageInput};
use crate::video_tools::{self, ffmpeg_path};
use crate::voice::{
    resolve_config, speak_blocking, speak_edge_tts_with_subtitles_blocking,
    transcribe_segments_blocking, VoiceWord,
};

const NLE_RENDER_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_NLE_CLIPS: usize = 120;
const MAX_NLE_SECONDS: f64 = 1800.0;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleClipThumbsResult {
    pub source_path: String,
    pub duration_sec: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub thumbs: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleNarrateCue {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub words: Vec<VoiceWord>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleNarrateResult {
    pub audio_path: String,
    pub duration_sec: f64,
    pub cues: Vec<NleNarrateCue>,
    pub estimated_timing: bool,
    pub engine: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVisionScanRequest {
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub goal: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleHighlightCandidate {
    pub source_path: String,
    pub in_sec: f64,
    pub out_sec: f64,
    pub label: String,
    pub score: f64,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVisionScanResponse {
    pub source: String,
    pub model: Option<String>,
    pub highlights: Vec<NleHighlightCandidate>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSmartCutScanRequest {
    pub source_paths: Vec<String>,
    #[serde(default)]
    pub goal: String,
    #[serde(default = "default_true")]
    pub use_vlm: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleShotSegment {
    pub source_path: String,
    pub in_sec: f64,
    pub out_sec: f64,
    pub duration_sec: f64,
    pub score: f64,
    /// "calm" | "medium" | "intense"
    pub energy: String,
    pub label: String,
    pub summary: String,
    pub thumb_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSmartCutScanResponse {
    /// "vision+jev" | "vision" | "jev+scene_detect" | "scene_detect"
    pub source: String,
    pub model: Option<String>,
    pub jev_used: bool,
    pub shots: Vec<NleShotSegment>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoClipInput {
    pub source_path: String,
    /// "video" | "image"
    #[serde(default = "default_media_type")]
    pub media_type: String,
    pub source_start: f64,
    pub source_end: f64,
    #[serde(default = "default_one")]
    pub speed: f64,
    #[serde(default = "default_one")]
    pub volume: f64,
    /// "cover" | "contain" | "blur_fill"
    #[serde(default = "default_cover")]
    pub fit: String,
    #[serde(default)]
    pub scale: Option<f64>,
    #[serde(default)]
    pub offset_x: Option<f64>,
    #[serde(default)]
    pub offset_y: Option<f64>,
    /// 静态图运镜："none" | "zoom_in" | "zoom_out" | "pan_left" | "pan_right"
    #[serde(default)]
    pub motion_preset: Option<String>,
    /// 转场至下一片段："none" | "fade" | "slide" | "up" | "zoom" | "wipe" | "dissolve" | "flash"
    #[serde(default = "default_none")]
    pub transition_after: String,
    #[serde(default = "default_trans_dur")]
    pub transition_duration: f64,
    #[serde(default)]
    pub color_preset: Option<String>,
    #[serde(default)]
    pub brightness: Option<f64>,
    #[serde(default)]
    pub contrast: Option<f64>,
    #[serde(default)]
    pub saturation: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleOverlayInput {
    #[serde(default)]
    pub source_path: String,
    /// "image" | "video" | "text"
    #[serde(default = "default_image")]
    pub media_type: String,
    pub timeline_start: f64,
    pub duration_sec: f64,
    #[serde(default = "default_half")]
    pub x: f64,
    #[serde(default = "default_half")]
    pub y: f64,
    #[serde(default = "default_overlay_scale")]
    pub scale: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub text_style: Option<String>,
    #[serde(default)]
    pub text_color: Option<String>,
    #[serde(default)]
    pub bg_color: Option<String>,
    #[serde(default)]
    pub font_size: Option<f64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAudioClipInput {
    pub source_path: String,
    pub timeline_start: f64,
    pub source_start: f64,
    pub source_end: f64,
    #[serde(default = "default_one")]
    pub volume: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default = "default_true")]
    pub duck_on_speech: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleSubtitleCueInput {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub speaker: Option<String>,
    #[serde(default)]
    pub words: Vec<VoiceWord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleRenderRequest {
    pub clips: Vec<NleVideoClipInput>,
    #[serde(default)]
    pub subtitles: Vec<NleSubtitleCueInput>,
    /// "none" | "sidecar" | "burn"
    #[serde(default = "default_burn")]
    pub subtitle_mode: String,
    /// "douyin" | "xhs" | "cinema" | "classic"
    #[serde(default = "default_douyin")]
    pub subtitle_preset: String,
    #[serde(default)]
    pub voiceover_clips: Vec<NleAudioClipInput>,
    #[serde(default)]
    pub bgm_clips: Vec<NleAudioClipInput>,
    #[serde(default)]
    pub overlays: Vec<NleOverlayInput>,
    /// "source" | "16:9" | "9:16" | "1:1"
    #[serde(default = "default_ratio")]
    pub ratio: String,
    #[serde(default)]
    pub fps: Option<u32>,
    #[serde(default)]
    pub output_name: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleRenderResult {
    pub output_path: String,
    pub subtitle_path: Option<String>,
    pub file_size: u64,
    pub expected_duration_sec: f64,
    pub actual_duration_sec: f64,
    pub width: u32,
    pub height: u32,
    pub verified: bool,
    pub warnings: Vec<String>,
}

fn default_media_type() -> String {
    "video".to_owned()
}
fn default_image() -> String {
    "image".to_owned()
}
fn default_half() -> f64 {
    0.5
}
fn default_overlay_scale() -> f64 {
    0.32
}
fn default_one() -> f64 {
    1.0
}
fn default_cover() -> String {
    "cover".to_owned()
}
fn default_none() -> String {
    "none".to_owned()
}
fn default_trans_dur() -> f64 {
    0.5
}
fn default_true() -> bool {
    true
}
fn default_burn() -> String {
    "burn".to_owned()
}
fn default_douyin() -> String {
    "douyin".to_owned()
}
fn default_ratio() -> String {
    "16:9".to_owned()
}

fn is_image_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "bmp"
            )
        })
}

fn has_image_motion(clip: &NleVideoClipInput) -> bool {
    clip.media_type == "image"
        && matches!(
            clip.motion_preset.as_deref(),
            Some("zoom_in" | "zoom_out" | "pan_left" | "pan_right")
        )
}

pub fn nle_xfade_name(transition: &str) -> Option<&'static str> {
    match transition.trim() {
        "fade" => Some("fade"),
        "slide" => Some("slideleft"),
        "up" => Some("slideup"),
        "zoom" => Some("smoothleft"),
        "wipe" => Some("wipeleft"),
        "dissolve" => Some("dissolve"),
        "flash" => Some("fadewhite"),
        _ => None,
    }
}

fn run_hidden_cmd(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// 追加 NLE 运行与渲染结构化日志到 `<dataRoot>/nle.log`（用于快速排查破图、配音或 FFmpeg 异常）。
pub fn append_nle_log(root: &Path, level: &str, op: &str, msg: &str) {
    use std::io::Write;
    let log_path = root.join("nle.log");
    if let Ok(meta) = std::fs::metadata(&log_path) {
        if meta.len() > 2 * 1024 * 1024 {
            let _ = std::fs::rename(&log_path, root.join("nle.log.old"));
        }
    }
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_path) {
        let single_line = msg.replace(['\r', '\n'], " ");
        let _ = writeln!(f, "[{ts}] [{level}] [{op}] {single_line}");
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleBgmPresetResult {
    pub source_path: String,
    pub duration_sec: f64,
    pub label: String,
    pub waveform_peaks: Vec<f32>,
}

/// 通过 FFmpeg 解码单声道 4kHz PCM 快速提取波形振幅包络（带内容指纹磁盘缓存）。
pub fn extract_audio_peaks(
    root: &Path,
    source_path: &str,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let p = Path::new(source_path.trim());
    if !p.is_file() {
        return Err(format!("找不到音频文件：{}", p.display()));
    }
    let count = samples.unwrap_or(96).clamp(24, 240);
    let meta = std::fs::metadata(p).map_err(|e| format!("读取音频文件信息失败：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(source_path.trim().as_bytes());
    hasher.update(meta.len().to_le_bytes());
    let key = format!("{:x}", hasher.finalize());
    let cache_dir = root.join("thumbs").join("nle");
    std::fs::create_dir_all(&cache_dir).map_err(|e| format!("建波形缓存目录失败：{e}"))?;
    let cache_file = cache_dir.join(format!("{}-peaks-{count}.json", &key[..16]));
    if cache_file.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&cache_file) {
            if let Ok(parsed) = serde_json::from_str::<Vec<f32>>(&raw) {
                if !parsed.is_empty() {
                    return Ok(parsed);
                }
            }
        }
    }

    let ffmpeg = ffmpeg_path()?;
    let output = run_hidden_cmd(&ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(p)
        .args(["-vn", "-ac", "1", "-ar", "4000", "-f", "s16le", "pipe:1"])
        .output()
        .map_err(|e| format!("提取音频波形失败：{e}"))?;
    if !output.status.success() || output.stdout.len() < 4 {
        return Ok(vec![0.35; count]);
    }

    let sample_count = output.stdout.len() / 2;
    let bucket_len = (sample_count / count).max(1);
    let mut raw_peaks = Vec::with_capacity(count);
    for idx in 0..count {
        let start = idx * bucket_len;
        if start >= sample_count {
            raw_peaks.push(0.0);
            continue;
        }
        let end = ((idx + 1) * bucket_len).min(sample_count);
        let mut max_abs = 0i32;
        for s_i in start..end {
            let b0 = output.stdout[s_i * 2];
            let b1 = output.stdout[s_i * 2 + 1];
            let v = i16::from_le_bytes([b0, b1]) as i32;
            max_abs = max_abs.max(v.abs());
        }
        raw_peaks.push(max_abs as f32 / 32768.0);
    }

    let global_max = raw_peaks.iter().copied().fold(0.001f32, f32::max);
    let normalized: Vec<f32> = raw_peaks
        .into_iter()
        .map(|v| {
            let n = (v / global_max).clamp(0.08, 1.0);
            (n * 1000.0).round() / 1000.0
        })
        .collect();

    if let Ok(json) = serde_json::to_string(&normalized) {
        let _ = std::fs::write(&cache_file, json);
    }
    Ok(normalized)
}

/// 生成内置免版权氛围配乐与转场短音效 SFX MP3 到 `<dataRoot>/music-exports/`。
pub fn generate_bgm_preset(
    root: &Path,
    preset: &str,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let clean_preset = preset.trim();
    let is_sfx = clean_preset.starts_with("sfx_");
    let dur = duration_sec
        .unwrap_or(if is_sfx { 0.9 } else { 24.0 })
        .clamp(if is_sfx { 0.4 } else { 6.0 }, 120.0);
    let dur_tag = if is_sfx {
        format!("{}ms", (dur * 1000.0).round() as u32)
    } else {
        format!("{}s", dur.round() as u32)
    };
    let (code, label, filter_src) = match clean_preset {
        "sfx_whoosh" => (
            "sfx_whoosh",
            "嗖 · 切镜音效",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.45,lowpass=f=1800,highpass=f=240,afade=t=in:d=0.16,afade=t=out:st={:.2}:d={:.2}",
                (dur * 0.35).max(0.1),
                (dur * 0.65).max(0.15)
            ),
        ),
        "sfx_pop" => (
            "sfx_pop",
            "气泡弹窗音效",
            format!(
                "aevalsrc=0.48*sin(2*PI*(520+900*t)*t)*exp(-14*t):s=44100:d={dur:.2},lowpass=f=3600"
            ),
        ),
        "sfx_ding" => (
            "sfx_ding",
            "清脆提示音",
            format!(
                "aevalsrc=(0.35*sin(2*PI*1046.5*t)+0.18*sin(2*PI*2093*t))*exp(-4.2*t):s=44100:d={dur:.2}"
            ),
        ),
        "sfx_boom" => (
            "sfx_boom",
            "低音转场重击",
            format!(
                "aevalsrc=0.55*sin(2*PI*(140-75*min(t\\,0.6))*t)*exp(-3.0*t):s=44100:d={dur:.2},lowpass=f=260"
            ),
        ),
        "rain_ambient" => (
            "rain_ambient",
            "雨夜柔和白噪",
            format!(
                "anoisesrc=d={dur:.2}:c=pink:a=0.11,lowpass=f=680,highpass=f=110,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "tense_pad" => (
            "tense_pad",
            "深沉大提琴氛围",
            format!(
                "sine=frequency=110:sample_rate=44100:duration={dur:.2},asetpts=PTS-STARTPTS,lowpass=f=280,tremolo=f=1.6:d=0.35,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        "lofi_pulse" => (
            "lofi_pulse",
            "轻柔律动节拍",
            format!(
                "aevalsrc=0.14*sin(2*PI*220*t)*exp(-4*mod(t\\,0.5))+0.08*sin(2*PI*329.6*t):s=44100:d={dur:.2},lowpass=f=900,afade=t=in:d=0.8,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
        _ => (
            "warm_piano",
            "温暖和弦铺垫",
            format!(
                "aevalsrc=0.12*sin(2*PI*261.63*t)+0.10*sin(2*PI*329.63*t)+0.09*sin(2*PI*392.00*t):s=44100:d={dur:.2},lowpass=f=760,tremolo=f=0.45:d=0.25,afade=t=in:d=1.0,afade=t=out:st={:.2}:d=1.5",
                (dur - 1.5).max(1.0)
            ),
        ),
    };

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;
    let out_mp3 = dir.join(format!("nle-bgm-{code}-{dur_tag}.mp3"));
    if !out_mp3.is_file() {
        let ffmpeg = ffmpeg_path()?;
        let st = run_hidden_cmd(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                &filter_src,
                "-ac",
                "2",
                "-ar",
                "48000",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
            ])
            .arg(&out_mp3)
            .status()
            .map_err(|e| format!("生成氛围配乐失败：{e}"))?;
        if !st.success() {
            return Err("FFmpeg 合成内置氛围配乐失败".to_owned());
        }
        append_nle_log(
            root,
            "INFO",
            "generate_bgm",
            &format!("preset={code} dur={dur:.1}s path={}", out_mp3.display()),
        );
    }

    let source_path = out_mp3.to_string_lossy().to_string();
    let waveform_peaks = extract_audio_peaks(root, &source_path, Some(96)).unwrap_or_default();
    Ok(NleBgmPresetResult {
        source_path,
        duration_sec: dur,
        label: label.to_owned(),
        waveform_peaks,
    })
}

/// 提取时间线片段缩略图带（按指纹缓存到 `<dataRoot>/thumbs/nle/<fp>/`）。
pub fn extract_clip_thumbs(
    root: &Path,
    source_path: &str,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let source = Path::new(source_path.trim());
    if !source.is_file() {
        return Err(format!("找不到素材文件：{}", source.display()));
    }
    if is_image_ext(source) {
        return Ok(NleClipThumbsResult {
            source_path: source.to_string_lossy().to_string(),
            duration_sec: 4.0,
            width: None,
            height: None,
            has_audio: false,
            thumbs: vec![source.to_string_lossy().to_string()],
        });
    }

    let probe = probe_media(source)?;
    let n = count.unwrap_or(6).clamp(1, 16);
    let mut hasher = Sha256::new();
    hasher.update(probe.fingerprint.as_bytes());
    let key = format!("{:x}", hasher.finalize());
    let short_key = &key[..16];
    let dir = root.join("thumbs").join("nle").join(short_key);
    std::fs::create_dir_all(&dir).map_err(|e| format!("建缩略图目录失败：{e}"))?;

    let ffmpeg = ffmpeg_path()?;
    let mut thumbs = Vec::with_capacity(n);
    for i in 0..n {
        let out_file = dir.join(format!("thumb-{i:02}.jpg"));
        if !out_file.is_file() {
            let ratio = (i as f64 + 0.5) / n as f64;
            let ts = (probe.duration_sec * ratio).max(0.0);
            let out = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-ss",
                    &format!("{ts:.3}"),
                    "-i",
                    &probe.path,
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=240:-2",
                    "-q:v",
                    "4",
                ])
                .arg(&out_file)
                .output();
            if let Ok(o) = out {
                if !o.status.success() {
                    continue;
                }
            } else {
                continue;
            }
        }
        if out_file.is_file() {
            thumbs.push(out_file.to_string_lossy().to_string());
        }
    }

    Ok(NleClipThumbsResult {
        source_path: probe.path,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
        has_audio: probe.has_audio,
        thumbs,
    })
}

/// 生成口播配音并返回毫秒级同步台词时间轴。
pub fn narrate_tts(
    root: &Path,
    text: &str,
    voice: Option<&str>,
) -> Result<NleNarrateResult, String> {
    let clean_text = text.trim();
    if clean_text.is_empty() {
        return Err("配音文案不能为空".to_owned());
    }
    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建配音输出目录失败：{e}"))?;
    let ffprobe = ffprobe_path().ok();

    let requested = voice.unwrap_or("").trim();
    let prefer_edge = requested.is_empty() || requested.starts_with("edge:");
    if prefer_edge {
        let edge_voice = requested.strip_prefix("edge:").unwrap_or(requested);
        if let Ok((mp3_path, segs)) = speak_edge_tts_with_subtitles_blocking(clean_text, edge_voice, &out_dir) {
            let dur = probe_audio_duration(ffprobe.as_deref(), &mp3_path)
                .unwrap_or_else(|| segs.last().map(|s| s.end).unwrap_or(1.5));
            append_nle_log(
                root,
                "INFO",
                "narrate_tts",
                &format!(
                    "edge-tts dur={dur:.2}s cues={} path={}",
                    segs.len(),
                    mp3_path.display()
                ),
            );
            let estimated = segs.is_empty();
            let cues = if segs.is_empty() {
                build_sentence_fallback_cues(clean_text, dur)
            } else {
                segs.into_iter()
                    .map(|s| NleNarrateCue {
                        start: s.start,
                        end: s.end,
                        text: s.text,
                        words: s.words,
                    })
                    .collect()
            };
            return Ok(NleNarrateResult {
                audio_path: mp3_path.to_string_lossy().to_string(),
                duration_sec: dur,
                cues,
                estimated_timing: estimated,
                engine: "edge-tts".to_owned(),
            });
        }
    }

    let config = resolve_config(root)?;
    let (bytes, mime) = speak_blocking(&config, clean_text, voice)?;
    let ext = if mime.contains("wav") { "wav" } else { "mp3" };
    let audio_path = out_dir.join(format!("tts-{}.{ext}", uuid::Uuid::new_v4().simple()));
    std::fs::write(&audio_path, &bytes).map_err(|e| format!("写入配音文件失败：{e}"))?;
    let dur = probe_audio_duration(ffprobe.as_deref(), &audio_path).unwrap_or(2.0);

    // 若同一模型中心支持 STT，立刻反向校准出真实句/词时间轴，确保 0 错位
    let (cues, estimated_timing) = match transcribe_segments_blocking(
        &config,
        &bytes,
        &format!("tts.{ext}"),
        &mime,
        dur,
    ) {
        Ok(tr) if !tr.segments.is_empty() => (
            tr.segments
                .into_iter()
                .map(|s| NleNarrateCue {
                    start: s.start,
                    end: s.end,
                    text: s.text,
                    words: s.words,
                })
                .collect(),
            tr.estimated_timing,
        ),
        _ => (build_sentence_fallback_cues(clean_text, dur), true),
    };

    Ok(NleNarrateResult {
        audio_path: audio_path.to_string_lossy().to_string(),
        duration_sec: dur,
        cues,
        estimated_timing,
        engine: config.label,
    })
}

fn probe_audio_duration(ffprobe: Option<&Path>, path: &Path) -> Option<f64> {
    if let Some(p) = ffprobe {
        let out = run_hidden_cmd(p)
            .args([
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
            ])
            .arg(path)
            .output()
            .ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        return s.trim().parse::<f64>().ok().filter(|d| *d > 0.05);
    }
    None
}

fn build_sentence_fallback_cues(text: &str, total_dur: f64) -> Vec<NleNarrateCue> {
    let raw_parts: Vec<String> = text
        .split(['。', '！', '？', '\n', '!', '?'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect();
    let parts = if raw_parts.is_empty() {
        vec![text.trim().to_owned()]
    } else {
        raw_parts
    };
    let total_chars: usize = parts.iter().map(|p| p.chars().count().max(1)).sum();
    let mut cursor = 0.0;
    let mut out = Vec::with_capacity(parts.len());
    for (idx, p) in parts.iter().enumerate() {
        let weight = p.chars().count().max(1) as f64 / total_chars.max(1) as f64;
        let span = if idx + 1 == parts.len() {
            (total_dur - cursor).max(0.25)
        } else {
            (total_dur * weight).max(0.25)
        };
        let end = (cursor + span).min(total_dur);
        out.push(NleNarrateCue {
            start: (cursor * 1000.0).round() / 1000.0,
            end: (end * 1000.0).round() / 1000.0,
            text: p.clone(),
            words: Vec::new(),
        });
        cursor = end;
    }
    out
}

/// 多模态 VLM 看画面挑选高光区间（未配视觉模型时平滑降级为基于镜头切点/均分采样）。
pub fn vision_highlight_scan(root: &Path, req: &NleVisionScanRequest) -> NleVisionScanResponse {
    let mut frames: Vec<PathBuf> = Vec::new();
    let mut manifest_lines: Vec<String> = Vec::new();
    let mut fallback: Vec<NleHighlightCandidate> = Vec::new();

    for (idx, sp) in req.source_paths.iter().take(6).enumerate() {
        let p = Path::new(sp.trim());
        if !p.is_file() {
            continue;
        }
        if is_image_ext(p) {
            frames.push(p.to_path_buf());
            manifest_lines.push(format!("素材#{}（图片）：{}", idx + 1, p.display()));
            fallback.push(NleHighlightCandidate {
                source_path: p.to_string_lossy().to_string(),
                in_sec: 0.0,
                out_sec: 3.0,
                label: format!("画面 #{}", idx + 1),
                score: 0.85,
                summary: "静态图片素材（可自由拖拉时长）".to_owned(),
            });
            continue;
        }
        let Ok(thumbs) = extract_clip_thumbs(root, sp, Some(4)) else {
            continue;
        };
        let dur = thumbs.duration_sec.max(1.0);
        let clip_win = dur.min(4.0);
        fallback.push(NleHighlightCandidate {
            source_path: thumbs.source_path.clone(),
            in_sec: 0.0,
            out_sec: (clip_win * 100.0).round() / 100.0,
            label: p
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("片段")
                .to_owned(),
            score: 0.8,
            summary: format!("本地采样前 {:.1}s（全长 {:.1}s）", clip_win, dur),
        });
        for t in thumbs.thumbs.iter().take(2) {
            frames.push(PathBuf::from(t));
        }
        manifest_lines.push(format!(
            "素材#{}（视频，全长 {:.1}s）：{}",
            idx + 1,
            dur,
            thumbs.source_path
        ));
    }

    if frames.is_empty() {
        return NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some("未找到可抽帧的有效本地视频或图片文件".to_owned()),
        };
    }

    let prompt = format!(
        "你是视频剪辑导演。请结合附带的素材关键帧和以下素材信息，按用户要求挑选最值得保留的精彩片段（给出建议入出点 inSec/outSec，不要超过素材总时长）。\n用户目标：{}\n素材清单：\n{}\n\n请只返回 JSON 数组：[ {{\"sourcePath\":\"原路径\",\"inSec\":0.0,\"outSec\":3.5,\"label\":\"短标签\",\"score\":0.92,\"summary\":\"画面内容说明\"}} ]",
        if req.goal.trim().is_empty() {
            "挑出画面清晰、主体突出的高光镜头"
        } else {
            req.goal.trim()
        },
        manifest_lines.join("\n")
    );
    let msgs = vec![ChatMessageInput {
        role: "user".to_owned(),
        content: prompt,
    }];
    match chat_complete_v2_blocking_with_images_and_tier(
        root,
        &msgs,
        None,
        None,
        Some("balanced"),
        Some(1200),
        Some(0.2),
        &frames,
    ) {
        Ok(resp) => {
            if let Some(parsed) = parse_vision_highlights(&resp.content) {
                if !parsed.is_empty() {
                    return NleVisionScanResponse {
                        source: "vision".to_owned(),
                        model: Some(resp.model),
                        highlights: parsed,
                        note: None,
                    };
                }
            }
            NleVisionScanResponse {
                source: "fallback".to_owned(),
                model: Some(resp.model),
                highlights: fallback,
                note: Some("视觉模型返回格式未解析，已自动采用本地切点候选".to_owned()),
            }
        }
        Err(err) => NleVisionScanResponse {
            source: "fallback".to_owned(),
            model: None,
            highlights: fallback,
            note: Some(format!("当前未启用多模态视觉模型（{err}），已改用本地画面采样分段")),
        },
    }
}

fn parse_vision_highlights(raw: &str) -> Option<Vec<NleHighlightCandidate>> {
    let cleaned = raw.trim();
    let start = cleaned.find('[')?;
    let end = cleaned.rfind(']')?;
    if end <= start {
        return None;
    }
    let arr: serde_json::Value = serde_json::from_str(&cleaned[start..=end]).ok()?;
    let items = arr.as_array()?;
    let mut out = Vec::new();
    for item in items {
        let sp = item.get("sourcePath").and_then(|v| v.as_str())?.trim();
        let in_sec = item.get("inSec").and_then(|v| v.as_f64()).unwrap_or(0.0).max(0.0);
        let out_sec = item.get("outSec").and_then(|v| v.as_f64()).unwrap_or(in_sec + 3.0);
        if sp.is_empty() || out_sec <= in_sec + 0.1 {
            continue;
        }
        out.push(NleHighlightCandidate {
            source_path: sp.to_owned(),
            in_sec: (in_sec * 100.0).round() / 100.0,
            out_sec: (out_sec * 100.0).round() / 100.0,
            label: item
                .get("label")
                .and_then(|v| v.as_str())
                .unwrap_or("精选镜头")
                .trim()
                .to_owned(),
            score: item
                .get("score")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.85)
                .clamp(0.0, 1.0),
            summary: item
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_owned(),
        });
    }
    Some(out)
}

/// 合并过短碎片镜（< 0.65s）到相邻自然镜；若整条视频无硬切且大于 9s，按 ~4.2s 均分平稳采样段。
pub(crate) fn normalize_natural_shots(raw: &[(f64, f64)], total_dur: f64) -> Vec<(f64, f64)> {
    const MIN_KEEP_SEC: f64 = 0.65;
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for &(s0, s1) in raw {
        let a = s0.max(0.0);
        let b = s1.min(total_dur);
        if b <= a + 0.05 {
            continue;
        }
        if let Some(prev) = merged.last_mut() {
            if prev.1 - prev.0 < MIN_KEEP_SEC || b - a < MIN_KEEP_SEC {
                prev.1 = b;
                continue;
            }
        }
        merged.push((a, b));
    }
    if merged.len() > 1 {
        if let Some(last) = merged.last().copied() {
            if last.1 - last.0 < MIN_KEEP_SEC {
                merged.pop();
                if let Some(prev) = merged.last_mut() {
                    prev.1 = last.1;
                }
            }
        }
    }
    // 整片完全无切点且超过 9 秒时，均分为 ~4.2s 平稳段落避免单镜吃满全片
    if merged.len() == 1 && total_dur > 9.0 {
        let segs = ((total_dur / 4.2).round() as usize).clamp(2, 12);
        let step = total_dur / segs as f64;
        return (0..segs)
            .map(|i| (
                (i as f64 * step * 100.0).round() / 100.0,
                (((i + 1) as f64 * step).min(total_dur) * 100.0).round() / 100.0,
            ))
            .collect();
    }
    if merged.is_empty() && total_dur > 0.4 {
        merged.push((0.0, (total_dur * 100.0).round() / 100.0));
    }
    merged
        .into_iter()
        .map(|(a, b)| ((a * 100.0).round() / 100.0, (b * 100.0).round() / 100.0))
        .collect()
}

pub(crate) fn apply_vlm_shot_scores(raw: &str, shots: &mut [NleShotSegment]) -> bool {
    let cleaned = raw.trim();
    let Some(start) = cleaned.find('[') else { return false; };
    let Some(end) = cleaned.rfind(']') else { return false; };
    if end <= start {
        return false;
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&cleaned[start..=end]) else {
        return false;
    };
    let Some(items) = val.as_array() else { return false; };
    let mut updated = 0usize;
    for item in items {
        let Some(idx) = item.get("idx").and_then(|v| v.as_u64()).map(|n| n as usize) else {
            continue;
        };
        if idx >= shots.len() {
            continue;
        }
        if let Some(sc) = item.get("score").and_then(|v| v.as_f64()) {
            shots[idx].score = sc.clamp(0.05, 1.0);
        }
        if let Some(en) = item.get("energy").and_then(|v| v.as_str()) {
            let norm = match en.trim().to_ascii_lowercase().as_str() {
                "calm" | "low" => "calm",
                "intense" | "high" => "intense",
                _ => "medium",
            };
            shots[idx].energy = norm.to_owned();
        }
        if let Some(lbl) = item.get("label").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            shots[idx].label = lbl.chars().take(18).collect();
        }
        if let Some(sum) = item.get("summary").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) {
            shots[idx].summary = sum.chars().take(48).collect();
        }
        updated += 1;
    }
    updated > 0
}

/// 基于 FFmpeg 镜头自然边界检测 + 每镜关键帧抽取 + 可选 VLM 看图打分 + 可选 JEV 节奏复核。
pub fn smart_cut_scan_blocking(root: &Path, req: &NleSmartCutScanRequest) -> Result<NleSmartCutScanResponse, String> {
    let ffmpeg = ffmpeg_path()?;
    let thumbs_dir = root.join("thumbs");
    std::fs::create_dir_all(&thumbs_dir).map_err(|e| format!("创建镜头缩略图目录失败：{e}"))?;

    let mut unique_paths: Vec<String> = Vec::new();
    for sp in &req.source_paths {
        let clean = sp.trim().to_owned();
        if !clean.is_empty() && !unique_paths.contains(&clean) {
            unique_paths.push(clean);
        }
    }

    let mut shots: Vec<NleShotSegment> = Vec::new();
    for sp in unique_paths.into_iter().take(12) {
        let p = Path::new(&sp);
        if !p.is_file() {
            continue;
        }
        let stem = p
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("片段")
            .chars()
            .take(18)
            .collect::<String>();

        if is_image_ext(p) {
            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: 0.0,
                out_sec: 4.0,
                duration_sec: 4.0,
                score: 0.72,
                energy: "calm".to_owned(),
                label: stem,
                summary: "静态图像镜头（适合抒情留白段）".to_owned(),
                thumb_path: Some(sp),
            });
            continue;
        }

        let Ok((dur, _fps)) = crate::lapian_analyze::probe(&ffmpeg, p) else {
            continue;
        };
        let cuts = crate::lapian_analyze::detect_cuts(&ffmpeg, p, 0.25).unwrap_or_default();
        let raw_shots = crate::lapian_analyze::shots_from_cuts(&cuts, dur);
        let natural = normalize_natural_shots(&raw_shots, dur);
        if natural.is_empty() {
            continue;
        }

        let mut hasher = Sha256::new();
        hasher.update(sp.as_bytes());
        let file_hash = format!("{:x}", hasher.finalize());

        // 若单条素材自然镜超过 12 个，均匀抽样保留最具代表性的 12 镜
        let stride = if natural.len() > 12 {
            (natural.len() as f64 / 12.0).ceil() as usize
        } else {
            1
        };

        for (i, &(in_s, out_s)) in natural.iter().step_by(stride.max(1)).take(12).enumerate() {
            if shots.len() >= 30 {
                break;
            }
            let span = (out_s - in_s).max(0.5);
            let mid = (in_s + span * 0.5).min((dur - 0.1).max(0.0));
            let thumb_file = thumbs_dir.join(format!("shot-{}-{}.jpg", &file_hash[..10], i));
            let thumb_ok = if thumb_file.is_file() {
                true
            } else {
                crate::lapian_analyze::grab_frame(&ffmpeg, p, mid, &thumb_file)
            };
            let thumb_bytes = if thumb_ok {
                std::fs::metadata(&thumb_file).map(|m| m.len()).unwrap_or(0)
            } else {
                0
            };
            let likely_black = thumb_ok && thumb_bytes < 1800;

            let energy = if span < 1.6 {
                "intense"
            } else if span < 3.2 {
                "medium"
            } else {
                "calm"
            };
            let base_score: f64 = if likely_black {
                0.22
            } else if (1.0..=4.5).contains(&span) {
                0.80
            } else {
                0.73
            };
            let detail_bonus = ((thumb_bytes as f64 / 65000.0).min(0.12) * 100.0).round() / 100.0;

            shots.push(NleShotSegment {
                source_path: sp.clone(),
                in_sec: in_s,
                out_sec: out_s,
                duration_sec: (span * 100.0).round() / 100.0,
                score: (base_score + if likely_black { 0.0 } else { detail_bonus }).clamp(0.1, 0.99),
                energy: energy.to_owned(),
                label: format!("{stem} · 镜{}", i + 1),
                summary: if likely_black {
                    "疑似暗场/黑屏过场帧".to_owned()
                } else {
                    format!("自然镜 {in_s:.2}s–{out_s:.2}s（{span:.2}s）")
                },
                thumb_path: thumb_ok.then(|| thumb_file.to_string_lossy().into_owned()),
            });
        }
    }

    if shots.is_empty() {
        return Err("未能从所选素材中检测到有效视频或图像镜头".to_owned());
    }

    let mut vlm_used = false;
    let mut vlm_model: Option<String> = None;
    let mut notes: Vec<String> = Vec::new();

    if req.use_vlm {
        let mut frame_paths: Vec<PathBuf> = Vec::new();
        let mut manifest: Vec<String> = Vec::new();
        for (idx, sh) in shots.iter().enumerate() {
            if frame_paths.len() >= 16 {
                break;
            }
            if sh.score < 0.3 {
                continue;
            }
            if let Some(tp) = sh.thumb_path.as_deref() {
                let path = PathBuf::from(tp);
                if path.is_file() {
                    frame_paths.push(path);
                    manifest.push(format!(
                        "#{} | {} | {:.2}s–{:.2}s ({:.2}s)",
                        idx, sh.label, sh.in_sec, sh.out_sec, sh.duration_sec
                    ));
                }
            }
        }

        if !frame_paths.is_empty() {
            let prompt = format!(
                "你是动漫/视频混剪导演。下方附图按顺序对应候选自然镜（已锁定无切点区间，绝不修改时间码）。\n创作目标：{}\n候选清单：\n{}\n\n请逐镜评估画面主体清晰度、情绪感染力与动作节奏，淘汰纯过场/无聊空镜头。\n只返回 JSON 数组：[ {{\"idx\":0,\"score\":0.92,\"energy\":\"intense\",\"label\":\"短标签\",\"summary\":\"画面内容\"}} ]，其中 energy 仅填 calm / medium / intense。",
                if req.goal.trim().is_empty() {
                    "挑选主体突出、情绪连贯的高光镜头用于音乐混剪"
                } else {
                    req.goal.trim()
                },
                manifest.join("\n")
            );
            let msgs = vec![ChatMessageInput {
                role: "user".to_owned(),
                content: prompt,
            }];
            match chat_complete_v2_blocking_with_images_and_tier(
                root,
                &msgs,
                None,
                None,
                Some("balanced"),
                Some(1400),
                Some(0.2),
                &frame_paths,
            ) {
                Ok(resp) => {
                    vlm_model = Some(resp.model);
                    if apply_vlm_shot_scores(&resp.content, &mut shots) {
                        vlm_used = true;
                    } else {
                        notes.push("视觉模型返回未解析，已使用 FFmpeg 自然镜切点评分".to_owned());
                    }
                }
                Err(_) => {
                    notes.push("未启用多模态视觉模型，已使用 FFmpeg 场景切点与帧复杂度评分".to_owned());
                }
            }
        }
    }

    // 可选 JEV 100ms 级结构化排序/去冗复核（仅送自然镜摘要事实，绝不传原始音视频）
    let mut jev_used = false;
    let jev_items: Vec<crate::autocut::JevReviewItemInput> = shots
        .iter()
        .enumerate()
        .take(12)
        .map(|(idx, s)| crate::autocut::JevReviewItemInput {
            id: format!("shot-{idx}"),
            kind: "shot_candidate".to_owned(),
            start: s.in_sec,
            end: s.out_sec,
            reason: format!("{} · 能量={} · 评分={:.2}", s.label, s.energy, s.score),
            nearby_text: s.summary.clone(),
        })
        .collect();
    if !jev_items.is_empty() {
        let jev_res = crate::autocut::jev_review_suggestions(
            root,
            &crate::autocut::JevReviewRequest { items: jev_items },
        );
        if jev_res.source == "jev" {
            jev_used = true;
            for d in jev_res.decisions {
                if let Some(idx) = d.id.strip_prefix("shot-").and_then(|s| s.parse::<usize>().ok()) {
                    if let Some(sh) = shots.get_mut(idx) {
                        match d.decision.as_str() {
                            "keep" => sh.score = (sh.score + 0.08).clamp(0.1, 1.0),
                            "needs_review" => sh.score = (sh.score - 0.14).clamp(0.05, 1.0),
                            _ => {}
                        }
                    }
                }
            }
        }
    }

    let source = match (vlm_used, jev_used) {
        (true, true) => "vision+jev",
        (true, false) => "vision",
        (false, true) => "jev+scene_detect",
        (false, false) => "scene_detect",
    }
    .to_owned();

    Ok(NleSmartCutScanResponse {
        source,
        model: vlm_model,
        jev_used,
        shots,
        note: (!notes.is_empty()).then(|| notes.join("；")),
    })
}

pub fn nle_target_dimensions(
    ratio: &str,
    first_probe_w: Option<u32>,
    first_probe_h: Option<u32>,
) -> (u32, u32) {
    let even = |v: u32| (v.max(320).min(1920)) & !1;
    match ratio.trim() {
        "9:16" => (720, 1280),
        "1:1" => (1080, 1080),
        "16:9" => (1280, 720),
        _ => match (first_probe_w, first_probe_h) {
            (Some(w), Some(h)) if w > 0 && h > 0 => (even(w), even(h)),
            _ => (1280, 720),
        },
    }
}

fn ass_time(sec: f64) -> String {
    let clamped = sec.max(0.0);
    let total_cs = (clamped * 100.0).round() as u64;
    let h = total_cs / 360_000;
    let m = (total_cs / 6_000) % 60;
    let s = (total_cs / 100) % 60;
    let cs = total_cs % 100;
    format!("{h}:{m:02}:{s:02}.{cs:02}")
}

fn escape_ass_text(raw: &str) -> String {
    raw.replace('\r', "")
        .replace('\n', "\\N")
        .replace('{', "｛")
        .replace('}', "｝")
}

/// 生成支持样式预设与词级 `\k` 动态卡拉OK高亮的 ASS 字幕。
pub fn hex_to_ass_color(raw: Option<&str>, default_hex: &str) -> String {
    let s = raw.unwrap_or(default_hex).trim().trim_start_matches('#');
    if s.len() == 6 && s.chars().all(|c| c.is_ascii_hexdigit()) {
        let r = &s[0..2];
        let g = &s[2..4];
        let b = &s[4..6];
        return format!("&H00{b}{g}{r}");
    }
    let d = default_hex.trim().trim_start_matches('#');
    format!("&H00{}{}{}", &d[4..6], &d[2..4], &d[0..2])
}

fn build_nle_ass_subtitles_and_texts(
    cues: &[NleSubtitleCueInput],
    include_subtitles: bool,
    preset: &str,
    overlays: &[NleOverlayInput],
    width: u32,
    height: u32,
) -> Option<String> {
    let mut text_events: Vec<String> = Vec::new();
    for ov in overlays {
        if ov.media_type != "text" {
            continue;
        }
        let body_raw = ov.text.as_deref().unwrap_or("").trim();
        if body_raw.is_empty() || ov.duration_sec <= 0.05 {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let en = st + ov.duration_sec.max(0.2);
        let px = ((width as f64) * ov.x.clamp(0.05, 0.95)).round() as u32;
        let py = ((height as f64) * ov.y.clamp(0.05, 0.95)).round() as u32;
        let fs = (ov.font_size.unwrap_or(28.0) * (width.min(height) as f64 / 720.0))
            .round()
            .clamp(16.0, 64.0) as u32;
        let tc = hex_to_ass_color(ov.text_color.as_deref(), "FFFFFF");
        let bc = hex_to_ass_color(ov.bg_color.as_deref(), "17191D");
        let alpha_val = ((1.0 - ov.opacity.clamp(0.05, 1.0)) * 255.0).round() as u8;
        let body = escape_ass_text(body_raw);
        let tag = format!(
            "{{\\an5\\pos({px},{py})\\fs{fs}\\1c{tc}\\3c{bc}\\4c{bc}\\alpha&H{alpha_val:02X}&}}"
        );
        text_events.push(format!(
            "Dialogue: 1,{},{},TextBox,,0,0,0,,{tag}{body}",
            ass_time(st),
            ass_time(en),
        ));
    }

    let base_subs = if include_subtitles {
        build_nle_ass_subtitles(cues, preset, width, height)
    } else {
        None
    };

    if text_events.is_empty() {
        return base_subs;
    }

    if let Some(mut ass) = base_subs {
        ass = ass.replace(
            "Style: Default,",
            "Style: TextBox,Microsoft YaHei,28,&H00FFFFFF,&H00FFFFFF,&H0017191D,&H0017191D,-1,0,0,0,100,100,1,0,3,10,0,5,24,24,24,1\nStyle: Default,",
        );
        ass.push_str(&text_events.join("\n"));
        ass.push('\n');
        Some(ass)
    } else {
        Some(format!(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: TextBox,Microsoft YaHei,28,&H00FFFFFF,&H00FFFFFF,&H0017191D,&H0017191D,-1,0,0,0,100,100,1,0,3,10,0,5,24,24,24,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
            text_events.join("\n")
        ))
    }
}

fn build_nle_ass_subtitles(
    cues: &[NleSubtitleCueInput],
    preset: &str,
    width: u32,
    height: u32,
) -> Option<String> {
    if cues.is_empty() || preset == "none" {
        return None;
    }
    let is_portrait = height > width;
    let min_edge = width.min(height) as f64;
    let font_size = match preset {
        "douyin" => (min_edge * 0.052).round().clamp(24.0, 58.0) as u32,
        "xhs" => (min_edge * 0.046).round().clamp(22.0, 52.0) as u32,
        _ => (min_edge * 0.042).round().clamp(20.0, 48.0) as u32,
    };
    let margin_v = match (preset, is_portrait) {
        ("douyin", true) => ((height as f64) * 0.20).round() as u32,
        ("xhs", true) => ((height as f64) * 0.16).round() as u32,
        (_, true) => ((height as f64) * 0.14).round() as u32,
        (_, false) => ((height as f64) * 0.08).round() as u32,
    };
    let margin_h = ((width as f64) * 0.08).round() as u32;
    let usable_w = ((width as f64) - (margin_h as f64) * 2.0).max(200.0);
    let max_line_units = (usable_w / ((font_size as f64) * 1.12)).floor().clamp(11.0, 26.0);

    let char_units = |ch: char| -> f64 {
        if ch.is_ascii() { 0.55 } else { 1.0 }
    };
    let str_units = |s: &str| -> f64 { s.chars().map(char_units).sum() };
    let wrap_plain_cjk = |raw: &str| -> String {
        let chars: Vec<char> = raw.chars().collect();
        let mut out = String::with_capacity(raw.len() + 16);
        let mut line_u = 0.0_f64;
        for (i, &ch) in chars.iter().enumerate() {
            if ch == '\n' {
                out.push_str("\\N");
                line_u = 0.0;
                continue;
            }
            if ch == '\r' {
                continue;
            }
            let u = char_units(ch);
            if line_u > 0.0 && line_u + u > max_line_units {
                out.push_str("\\N");
                line_u = 0.0;
            }
            out.push_str(&escape_ass_text(&ch.to_string()));
            line_u += u;
            let is_pause_punct = matches!(ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
            if is_pause_punct && line_u >= max_line_units * 0.65 && i + 1 < chars.len() {
                out.push_str("\\N");
                line_u = 0.0;
            }
        }
        out
    };

    // 词级卡拉OK：PrimaryColour 为已读亮色，SecondaryColour 为待读底色
    let (primary, secondary, outline, outline_w, shadow, anim_tag) = match preset {
        "xhs" => (
            "&H006BB8FF",
            "&H00FFFFFF",
            "&H5016181C",
            2,
            3,
            "{\\fad(100,80)}",
        ),
        "cinema" => (
            "&H008CE0FF",
            "&H00F0F4F7",
            "&H40101216",
            2,
            2,
            "{\\fad(140,120)}",
        ),
        "classic" => (
            "&H00FFFFFF",
            "&H00FFFFFF",
            "&H00111318",
            2,
            1,
            "",
        ),
        _ => (
            "&H004CD4FF",
            "&H00FFFFFF",
            "&H20121418",
            3,
            3,
            "{\\fad(60,60)\\fscx96\\fscy96\\t(0,100,\\fscx100\\fscy100)}",
        ),
    };

    let mut events = Vec::with_capacity(cues.len());
    for cue in cues {
        let text = cue.text.trim();
        if text.is_empty() || cue.end <= cue.start + 0.02 {
            continue;
        }
        let body = if !cue.words.is_empty() {
            let mut k_buf = String::new();
            let mut cursor = cue.start;
            let mut line_u = 0.0_f64;
            for (wi, w) in cue.words.iter().enumerate() {
                let ws = w.start.max(cursor);
                let gap_cs = ((ws - cursor).max(0.0) * 100.0).round() as u32;
                if gap_cs > 0 {
                    k_buf.push_str(&format!("{{\\k{gap_cs}}}"));
                }
                let dur_cs = ((w.end - ws).max(0.04) * 100.0).round() as u32;
                let w_units = str_units(&w.word);
                if line_u > 0.0 && line_u + w_units > max_line_units {
                    k_buf.push_str("\\N");
                    line_u = 0.0;
                }
                if w_units > max_line_units {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", wrap_plain_cjk(&w.word)));
                    line_u = str_units(&w.word) % max_line_units;
                } else {
                    k_buf.push_str(&format!("{{\\kf{dur_cs}}}{}", escape_ass_text(&w.word)));
                    line_u += w_units;
                    if let Some(last_ch) = w.word.chars().last() {
                        let is_pause = matches!(last_ch, '，' | '、' | '。' | '！' | '？' | '；' | '：');
                        if is_pause && line_u >= max_line_units * 0.65 && wi + 1 < cue.words.len() {
                            k_buf.push_str("\\N");
                            line_u = 0.0;
                        }
                    }
                }
                cursor = w.end.max(ws);
            }
            if !anim_tag.is_empty() {
                format!("{anim_tag}{k_buf}")
            } else {
                k_buf
            }
        } else {
            let escaped = wrap_plain_cjk(text);
            if !anim_tag.is_empty() {
                format!("{anim_tag}{{\\c{secondary}}}{escaped}")
            } else {
                escaped
            }
        };
        events.push(format!(
            "Dialogue: 0,{},{},Default,,0,0,0,,{body}",
            ass_time(cue.start),
            ass_time(cue.end),
        ));
    }

    if events.is_empty() {
        return None;
    }

    Some(format!(
        "[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Microsoft YaHei,{font_size},{primary},{secondary},{outline},&H60000000,-1,0,0,0,100,100,1,0,1,{outline_w},{shadow},2,{margin_h},{margin_h},{margin_v},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n{}\n",
        events.join("\n")
    ))
}

fn atempo_chain(speed: f64) -> String {
    let s = speed.clamp(0.5, 2.0);
    if (s - 1.0).abs() < 0.01 {
        return String::new();
    }
    format!(",atempo={s:.3}")
}

fn clip_color_filter_chain(clip: &NleVideoClipInput) -> String {
    let b = clip.brightness.unwrap_or(0.0).clamp(-0.35, 0.35);
    let mut c = clip.contrast.unwrap_or(1.0).clamp(0.5, 1.8);
    let mut s = clip.saturation.unwrap_or(1.0).clamp(0.0, 2.2);
    let mut balance = "";
    match clip.color_preset.as_deref().unwrap_or("none") {
        "warm_film" => {
            s *= 1.1;
            c *= 1.06;
            balance = ",colorbalance=rs=0.06:gs=0.02:bs=-0.05";
        }
        "cool_tech" => {
            c *= 1.1;
            s *= 0.92;
            balance = ",colorbalance=rs=-0.04:gs=0.0:bs=0.06";
        }
        "vivid" => {
            s *= 1.28;
            c *= 1.08;
        }
        "bw" => {
            s = 0.0;
            c *= 1.15;
        }
        _ => {}
    }
    let eq_changed = b.abs() > 0.005 || (c - 1.0).abs() > 0.005 || (s - 1.0).abs() > 0.005;
    if !eq_changed && balance.is_empty() {
        String::new()
    } else {
        format!(",eq=brightness={b:.3}:contrast={c:.3}:saturation={s:.3}{balance}")
    }
}

fn build_clip_spatial_stage(
    in_tag: &str,
    idx: usize,
    clip: &NleVideoClipInput,
    width: u32,
    height: u32,
    parts: &mut Vec<String>,
) -> String {
    let scale_fac = clip.scale.unwrap_or(1.0).clamp(0.5, 2.5);
    let ox_pct = clip.offset_x.unwrap_or(0.0).clamp(-0.5, 0.5);
    let oy_pct = clip.offset_y.unwrap_or(0.0).clamp(-0.5, 0.5);
    let has_transform =
        (scale_fac - 1.0).abs() > 0.01 || ox_pct.abs() > 0.005 || oy_pct.abs() > 0.005;

    let is_blur = clip.fit == "blur_fill";
    let is_contain = clip.fit == "contain";

    if !is_blur && !has_transform {
        let ratio_mode = if is_contain { "decrease" } else { "increase" };
        let fit_chain = if is_contain {
            format!("pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x111318")
        } else {
            format!("crop={width}:{height}")
        };
        let out_tag = format!("[fit{idx}]");
        parts.push(format!(
            "{in_tag}scale={width}:{height}:force_original_aspect_ratio={ratio_mode}:flags=lanczos,{fit_chain},setsar=1{out_tag}"
        ));
        return out_tag;
    }

    let bg_tag = format!("[bgraw{idx}]");
    let fg_tag = format!("[fgraw{idx}]");
    parts.push(format!("{in_tag}split=2{bg_tag}{fg_tag}"));

    let bg_ready = format!("[bgb{idx}]");
    if is_blur {
        let blur_r = (width.min(height) / 18).clamp(4, 24);
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},boxblur={blur_r}:3,eq=brightness=-0.08,setsar=1{bg_ready}"
        ));
    } else {
        parts.push(format!(
            "{bg_tag}scale={width}:{height}:force_original_aspect_ratio=increase:flags=lanczos,crop={width}:{height},drawbox=x=0:y=0:w=iw:h=ih:color=0x111318:t=fill,setsar=1{bg_ready}"
        ));
    }

    let fg_w = (((width as f64 * scale_fac).round() as u32).max(16).min(width * 3)) & !1;
    let fg_h = (((height as f64 * scale_fac).round() as u32).max(16).min(height * 3)) & !1;
    let fg_ratio_mode = if is_blur || is_contain {
        "decrease"
    } else {
        "increase"
    };
    let fg_ready = format!("[fgs{idx}]");
    parts.push(format!(
        "{fg_tag}scale={fg_w}:{fg_h}:force_original_aspect_ratio={fg_ratio_mode}:flags=lanczos,setsar=1{fg_ready}"
    ));

    let ox_px = (ox_pct * width as f64).round();
    let oy_px = (oy_pct * height as f64).round();
    let out_tag = format!("[fit{idx}]");
    parts.push(format!(
        "{bg_ready}{fg_ready}overlay=(W-w)/2+({ox_px:.0}):(H-h)/2+({oy_px:.0}){out_tag}"
    ));
    out_tag
}

/// 生成多轨 NLE FFmpeg `filter_complex` 与预期成片总时长。
pub fn build_nle_filter_graph(
    req: &NleRenderRequest,
    clip_has_audio: &[bool],
    width: u32,
    height: u32,
    fps: u32,
    ass_path: Option<&Path>,
) -> Result<(String, f64, String, String), String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    let mut parts: Vec<String> = Vec::new();
    let mut out_durations: Vec<f64> = Vec::with_capacity(req.clips.len());
    let mut input_idx: usize = 0;

    for (idx, clip) in req.clips.iter().enumerate() {
        let is_img = clip.media_type == "image";
        let speed = clip.speed.clamp(0.5, 2.0);
        let raw_span = (clip.source_end - clip.source_start).max(0.1);
        let out_dur = if is_img { raw_span } else { raw_span / speed };
        out_durations.push(out_dur);

        let eq_chain = clip_color_filter_chain(clip);

        if is_img {
            let frames = ((out_dur * fps as f64).round() as u32).max(1);
            if has_image_motion(clip) {
                // 等比 2x 过采样空间再做 zoompan 下采样，保持目标画幅比例同时彻底消除先缩再放发糊
                let os_scale = (3840.0_f64 / width.max(height).max(1) as f64)
                    .min(2.0)
                    .max(1.0);
                let os_w = ((width as f64 * os_scale).round() as u32).max(width) & !1;
                let os_h = ((height as f64 * os_scale).round() as u32).max(height) & !1;
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{input_idx}:v]"),
                    idx,
                    clip,
                    os_w,
                    os_h,
                    &mut parts,
                );
                let motion_filter = match clip.motion_preset.as_deref().unwrap_or("none") {
                    "zoom_in" => format!(
                        "zoompan=z='min(1.16,1+0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "zoom_out" => format!(
                        "zoompan=z='max(1.0,1.16-0.16*on/{frames})':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    "pan_left" => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*(1-min(1,on/{frames}))':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                    _ => format!(
                        "zoompan=z='1.12':x='(iw-iw/zoom)*min(1,on/{frames})':y='ih/2-(ih/zoom/2)':d={frames}:s={width}x{height}:fps={fps}"
                    ),
                };
                parts.push(format!(
                    "{fit_tag}{motion_filter},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            } else {
                let fit_tag = build_clip_spatial_stage(
                    &format!("[{input_idx}:v]"),
                    idx,
                    clip,
                    width,
                    height,
                    &mut parts,
                );
                parts.push(format!(
                    "{fit_tag}fps={fps},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
                ));
            }
            parts.push(format!(
                "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
            ));
        } else {
            let trim_tag = format!("[vtrim{idx}]");
            parts.push(format!(
                "[{input_idx}:v]trim=start={:.3}:end={:.3},setpts=(PTS-STARTPTS)/{speed:.4}{trim_tag}",
                clip.source_start.max(0.0),
                clip.source_end.max(clip.source_start + 0.1),
            ));
            let fit_tag = build_clip_spatial_stage(
                &trim_tag,
                idx,
                clip,
                width,
                height,
                &mut parts,
            );
            parts.push(format!(
                "{fit_tag}fps={fps},unsharp=3:3:0.30:3:3:0.0{eq_chain},setsar=1,settb=1/90000,format=yuv420p[v{idx}]"
            ));
            if clip_has_audio.get(idx).copied().unwrap_or(false) && clip.volume > 0.005 {
                let vol = clip.volume.clamp(0.0, 2.0);
                let tempo = atempo_chain(speed);
                parts.push(format!(
                    "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS{tempo},aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3},apad=whole_dur={out_dur:.3},atrim=duration={out_dur:.3}[a{idx}]",
                    clip.source_start.max(0.0),
                    clip.source_end.max(clip.source_start + 0.1),
                ));
            } else {
                parts.push(format!(
                    "anullsrc=channel_layout=stereo:sample_rate=48000,atrim=duration={out_dur:.3}[a{idx}]"
                ));
            }
        }
        input_idx += 1;
    }

    // 串联 V1（含独立跨镜转场 xfade + acrossfade，或硬切 concat）
    let mut prev_v = "[v0]".to_owned();
    let mut prev_a = "[a0]".to_owned();
    let mut total_dur = out_durations[0];

    for idx in 1..req.clips.len() {
        let prev_clip = &req.clips[idx - 1];
        let curr_dur = out_durations[idx];
        let xfade_opt = nle_xfade_name(&prev_clip.transition_after);
        let req_td = prev_clip.transition_duration.clamp(0.15, 2.0);
        let max_safe = (total_dur * 0.45).min(curr_dur * 0.45);
        if let (Some(xf), true) = (xfade_opt, max_safe >= 0.15) {
            let td = req_td.min(max_safe);
            let offset = (total_dur - td).max(0.0);
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}[v{idx}]xfade=transition={xf}:duration={td:.3}:offset={offset:.3},settb=1/90000{next_v}"
            ));
            parts.push(format!(
                "{prev_a}[a{idx}]acrossfade=d={td:.3}{next_a}"
            ));
            total_dur = total_dur + curr_dur - td;
            prev_v = next_v;
            prev_a = next_a;
        } else {
            let raw_vc = format!("[vraw{idx}]");
            let next_v = format!("[vx{idx}]");
            let next_a = format!("[ax{idx}]");
            parts.push(format!(
                "{prev_v}{prev_a}[v{idx}][a{idx}]concat=n=2:v=1:a=1{raw_vc}{next_a}"
            ));
            parts.push(format!("{raw_vc}settb=1/90000{next_v}"));
            total_dur += curr_dur;
            prev_v = next_v;
            prev_a = next_a;
        }
    }

    if total_dur > MAX_NLE_SECONDS {
        return Err(format!("成片总时长 {total_dur:.1}s 超过上限 {MAX_NLE_SECONDS:.0}s"));
    }

    // A1 独立口播轨混入人声层 [speech_mix]
    let mut speech_inputs: Vec<String> = vec![prev_a];
    for (j, vo) in req.voiceover_clips.iter().enumerate() {
        let delay_ms = (vo.timeline_start.max(0.0) * 1000.0).round() as u64;
        let span = (vo.source_end - vo.source_start).max(0.1);
        let vol = vo.volume.clamp(0.0, 2.5);
        let mut chain = format!(
            "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
            vo.source_start.max(0.0),
            vo.source_end.max(vo.source_start + 0.1),
        );
        if vo.fade_in > 0.02 {
            chain.push_str(&format!(",afade=t=in:st=0:d={:.3}", vo.fade_in.min(span * 0.4)));
        }
        if vo.fade_out > 0.02 {
            let st = (span - vo.fade_out.min(span * 0.4)).max(0.0);
            chain.push_str(&format!(",afade=t=out:st={st:.3}:d={:.3}", vo.fade_out.min(span * 0.4)));
        }
        if delay_ms > 0 {
            chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
        }
        let lbl = format!("[vo{j}]");
        chain.push_str(&lbl);
        parts.push(chain);
        speech_inputs.push(lbl);
        input_idx += 1;
    }

    let speech_label = if speech_inputs.len() > 1 {
        parts.push(format!(
            "{}amix=inputs={}:duration=first:normalize=0,atrim=duration={total_dur:.3}[speech_mix]",
            speech_inputs.join(""),
            speech_inputs.len(),
        ));
        "[speech_mix]".to_owned()
    } else {
        speech_inputs.into_iter().next().unwrap()
    };

    // A2 BGM 配乐轨 + 口播自动压低（sidechaincompress Ducking）
    let final_audio_label = if req.bgm_clips.is_empty() {
        speech_label
    } else {
        let mut bgm_inputs = Vec::with_capacity(req.bgm_clips.len());
        let mut any_duck = false;
        for (k, bgm) in req.bgm_clips.iter().enumerate() {
            if bgm.duck_on_speech {
                any_duck = true;
            }
            let delay_ms = (bgm.timeline_start.max(0.0) * 1000.0).round() as u64;
            let span = (bgm.source_end - bgm.source_start).max(0.1);
            let vol = bgm.volume.clamp(0.0, 2.0);
            let mut chain = format!(
                "[{input_idx}:a]atrim=start={:.3}:end={:.3},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,volume={vol:.3}",
                bgm.source_start.max(0.0),
                bgm.source_end.max(bgm.source_start + 0.1),
            );
            if bgm.fade_in > 0.02 {
                chain.push_str(&format!(",afade=t=in:st=0:d={:.3}", bgm.fade_in.min(span * 0.4)));
            }
            if bgm.fade_out > 0.02 {
                let st = (span - bgm.fade_out.min(span * 0.4)).max(0.0);
                chain.push_str(&format!(",afade=t=out:st={st:.3}:d={:.3}", bgm.fade_out.min(span * 0.4)));
            }
            if delay_ms > 0 {
                chain.push_str(&format!(",adelay={delay_ms}|{delay_ms}"));
            }
            let lbl = format!("[bgm{k}]");
            chain.push_str(&lbl);
            parts.push(chain);
            bgm_inputs.push(lbl);
            input_idx += 1;
        }
        let bgm_label = if bgm_inputs.len() > 1 {
            parts.push(format!(
                "{}amix=inputs={}:duration=longest:normalize=0,apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_mix]",
                bgm_inputs.join(""),
                bgm_inputs.len(),
            ));
            "[bgm_mix]".to_owned()
        } else {
            let lbl = bgm_inputs.into_iter().next().unwrap();
            parts.push(format!("{lbl}apad=whole_dur={total_dur:.3},atrim=duration={total_dur:.3}[bgm_pad]"));
            "[bgm_pad]".to_owned()
        };

        let has_any_speech = !req.voiceover_clips.is_empty()
            || clip_has_audio.iter().zip(req.clips.iter()).any(|(has, c)| *has && c.volume > 0.05);
        if any_duck && has_any_speech {
            parts.push(format!("{speech_label}asplit=2[sp_ctrl][sp_main]"));
            parts.push(format!(
                "{bgm_label}[sp_ctrl]sidechaincompress=threshold=0.08:ratio=4.5:attack=25:release=320[bgm_duck]"
            ));
            parts.push("[sp_main][bgm_duck]amix=inputs=2:duration=first:normalize=0[aout]".to_owned());
        } else {
            parts.push(format!(
                "{speech_label}{bgm_label}amix=inputs=2:duration=first:normalize=0[aout]"
            ));
        }
        "[aout]".to_owned()
    };

    // 音频母带 EBU R128 响度归一化（确保口播、BGM、原片音频混音后响度均衡不爆音）
    let has_real_audio = !req.bgm_clips.is_empty()
        || !req.voiceover_clips.is_empty()
        || clip_has_audio
            .iter()
            .zip(req.clips.iter())
            .any(|(has, c)| *has && c.volume > 0.005);
    let final_audio_label = if has_real_audio {
        parts.push(format!(
            "{final_audio_label}loudnorm=I=-16:TP=-1.5:LRA=11[amaster]"
        ));
        "[amaster]".to_owned()
    } else {
        final_audio_label
    };

    // V2 贴纸 / 画中画叠加层（置于 T1 字幕与花字 ASS 烧录下方；text 类型走 ASS 渲染不占 -i）
    let mut video_after_overlays = prev_v;
    for (m, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        let st = ov.timeline_start.max(0.0);
        let dur = ov.duration_sec.max(0.2);
        let en = st + dur;
        let ov_w = ((width as f64 * ov.scale.clamp(0.1, 1.0)).round() as u32).max(32) & !1;
        let alpha = ov.opacity.clamp(0.05, 1.0);
        let x_n = ov.x.clamp(0.0, 1.0);
        let y_n = ov.y.clamp(0.0, 1.0);
        parts.push(format!(
            "[{input_idx}:v]trim=start=0:end={dur:.3},setpts=PTS-STARTPTS+{st:.3}/TB,scale={ov_w}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa={alpha:.3}[ov{m}]"
        ));
        let next_v = format!("[vov{m}]");
        parts.push(format!(
            "{video_after_overlays}[ov{m}]overlay=x='round({width}*{x_n:.4}-w/2)':y='round({height}*{y_n:.4}-h/2)':enable='between(t,{st:.3},{en:.3})':eof_action=pass{next_v}"
        ));
        video_after_overlays = next_v;
        input_idx += 1;
    }

    // T1 字幕硬烧（ASS）
    let final_video_label = if let Some(ass) = ass_path {
        let escaped = ass.to_string_lossy().replace('\\', "/").replace(':', "\\:");
        parts.push(format!("{video_after_overlays}ass='{escaped}'[outv]"));
        "[outv]".to_owned()
    } else {
        video_after_overlays
    };

    Ok((parts.join(";"), total_dur, final_video_label, final_audio_label))
}

fn build_srt_text(cues: &[NleSubtitleCueInput]) -> String {
    let fmt = |sec: f64| {
        let ms = (sec.max(0.0) * 1000.0).round() as u64;
        let h = ms / 3_600_000;
        let m = (ms / 60_000) % 60;
        let s = (ms / 1000) % 60;
        let rem = ms % 1000;
        format!("{h:02}:{m:02}:{s:02},{rem:03}")
    };
    let mut lines = Vec::new();
    let mut idx = 1usize;
    for c in cues {
        let txt = c.text.trim();
        if txt.is_empty() || c.end <= c.start + 0.02 {
            continue;
        }
        let body = if let Some(sp) = c.speaker.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            format!("[{sp}] {txt}")
        } else {
            txt.to_owned()
        };
        lines.push(format!("{idx}\n{} --> {}\n{body}\n", fmt(c.start), fmt(c.end)));
        idx += 1;
    }
    lines.join("\n")
}

/// 执行多轨 NLE 成片渲染（带真实进度文件、取消保护与导出后 `ffprobe` 校验）。
pub fn nle_render_video(
    data: &UserData,
    req: &NleRenderRequest,
    render_id: Option<&str>,
) -> Result<NleRenderResult, String> {
    if req.clips.is_empty() {
        return Err("主视频轨道 V1 至少需要 1 个片段".to_owned());
    }
    if req.clips.len() > MAX_NLE_CLIPS {
        return Err(format!("片段数量超过上限（最多 {MAX_NLE_CLIPS} 段）"));
    }

    let mut first_w = None;
    let mut first_h = None;
    let mut clip_has_audio = Vec::with_capacity(req.clips.len());
    for (idx, clip) in req.clips.iter().enumerate() {
        let p = Path::new(clip.source_path.trim());
        if !p.is_file() {
            return Err(format!("第 {} 段找不到素材文件：{}", idx + 1, p.display()));
        }
        if clip.media_type == "image" {
            clip_has_audio.push(false);
        } else {
            let probe = probe_media(p)?;
            if idx == 0 {
                first_w = probe.width;
                first_h = probe.height;
            }
            clip_has_audio.push(probe.has_audio);
        }
    }
    for vo in &req.voiceover_clips {
        if !Path::new(vo.source_path.trim()).is_file() {
            return Err(format!("找不到口播音频文件：{}", vo.source_path));
        }
    }
    for bgm in &req.bgm_clips {
        if !Path::new(bgm.source_path.trim()).is_file() {
            return Err(format!("找不到配乐音频文件：{}", bgm.source_path));
        }
    }
    for (idx, ov) in req.overlays.iter().enumerate() {
        if ov.media_type == "text" {
            continue;
        }
        if !Path::new(ov.source_path.trim()).is_file() {
            return Err(format!("第 {} 个叠加层找不到素材文件：{}", idx + 1, ov.source_path));
        }
    }

    let (width, height) = nle_target_dimensions(&req.ratio, first_w, first_h);
    let fps = req.fps.unwrap_or(30).clamp(15, 60);
    let ffmpeg = ffmpeg_path()?;

    let videos_dir = data.root().join("videos");
    std::fs::create_dir_all(&videos_dir).map_err(|e| format!("建输出目录失败：{e}"))?;
    let stem = req
        .output_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.chars()
                .map(|c| {
                    if c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(&c) || c == '-' {
                        c
                    } else {
                        '-'
                    }
                })
                .collect::<String>()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "nle-edit".to_owned());
    let uid = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let out_mp4 = videos_dir.join(format!("{stem}-{uid}.mp4"));

    let mut subtitle_sidecar: Option<PathBuf> = None;
    let mut temp_ass: Option<PathBuf> = None;

    if let Some(ass_content) = build_nle_ass_subtitles_and_texts(
        &req.subtitles,
        req.subtitle_mode == "burn",
        &req.subtitle_preset,
        &req.overlays,
        width,
        height,
    ) {
        let ass_file = videos_dir.join(format!("{stem}-{uid}.ass"));
        std::fs::write(&ass_file, ass_content).map_err(|e| format!("写 ASS 字幕失败：{e}"))?;
        temp_ass = Some(ass_file);
    }
    if req.subtitle_mode == "sidecar" && !req.subtitles.is_empty() {
        let srt = build_srt_text(&req.subtitles);
        if !srt.trim().is_empty() {
            let srt_file = videos_dir.join(format!("{stem}-{uid}.srt"));
            std::fs::write(&srt_file, srt).map_err(|e| format!("写 SRT 字幕失败：{e}"))?;
            subtitle_sidecar = Some(srt_file);
        }
    }

    let (filter_graph, expected_dur, v_label, a_label) = build_nle_filter_graph(
        req,
        &clip_has_audio,
        width,
        height,
        fps,
        temp_ass.as_deref(),
    )?;

    let clean_rid = render_id.map(str::trim).filter(|s| !s.is_empty());
    let progress_path = clean_rid.map(|id| videos_dir.join(format!("progress-{id}.txt")));
    let cancel_flag = if let (Some(id), Some(pp)) = (clean_rid, progress_path.as_ref()) {
        Some(video_tools::register_tracked_render(
            id,
            pp.clone(),
            (expected_dur * 1000.0).round() as u64,
        )?)
    } else {
        None
    };

    let mut cmd = run_hidden_cmd(&ffmpeg);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if let Some(pp) = &progress_path {
        cmd.arg("-progress").arg(pp);
    }
    for clip in &req.clips {
        if clip.media_type == "image" {
            if has_image_motion(clip) {
                // 单帧输入直接由 zoompan d={frames} 精确生成所需帧数，避免 image2 默认 25fps 与 xfade 偏移错位
                cmd.arg("-i").arg(clip.source_path.trim());
            } else {
                let dur = (clip.source_end - clip.source_start).max(0.2);
                cmd.args([
                    "-framerate",
                    &fps.to_string(),
                    "-loop",
                    "1",
                    "-t",
                    &format!("{dur:.3}"),
                    "-i",
                ])
                .arg(clip.source_path.trim());
            }
        } else {
            cmd.arg("-i").arg(clip.source_path.trim());
        }
    }
    for vo in &req.voiceover_clips {
        cmd.arg("-i").arg(vo.source_path.trim());
    }
    for bgm in &req.bgm_clips {
        cmd.arg("-i").arg(bgm.source_path.trim());
    }
    for ov in &req.overlays {
        if ov.media_type == "text" {
            continue;
        }
        let dur = ov.duration_sec.max(0.2);
        if ov.media_type == "image" {
            cmd.args([
                "-framerate",
                &fps.to_string(),
                "-loop",
                "1",
                "-t",
                &format!("{dur:.3}"),
                "-i",
            ])
            .arg(ov.source_path.trim());
        } else {
            cmd.args(["-stream_loop", "-1", "-t", &format!("{dur:.3}"), "-i"])
                .arg(ov.source_path.trim());
        }
    }
    cmd.args([
        "-filter_complex",
        &filter_graph,
        "-map",
        &v_label,
        "-map",
        &a_label,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-vsync",
        "cfr",
        "-r",
        &fps.to_string(),
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-ar",
        "48000",
        "-movflags",
        "+faststart",
    ])
    .arg(&out_mp4)
    .stdout(Stdio::null())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn().map_err(|e| {
        if let Some(id) = clean_rid {
            video_tools::unregister_tracked_render(id);
        }
        format!("启动 FFmpeg 多轨合成失败：{e}")
    })?;

    let start_wait = Instant::now();
    let status = loop {
        if cancel_flag.as_ref().is_some_and(|c| c.load(Ordering::Acquire)) {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            if let Some(pp) = &progress_path {
                let _ = std::fs::remove_file(pp);
            }
            let _ = std::fs::remove_file(&out_mp4);
            if let Some(ass) = &temp_ass {
                let _ = std::fs::remove_file(ass);
            }
            return Err("已取消多轨导出并清理半成品文件".to_owned());
        }
        if start_wait.elapsed() > NLE_RENDER_TIMEOUT {
            let _ = child.kill();
            let _ = child.wait();
            if let Some(id) = clean_rid {
                video_tools::unregister_tracked_render(id);
            }
            let _ = std::fs::remove_file(&out_mp4);
            return Err("FFmpeg 多轨渲染超时（10 分钟）已终止".to_owned());
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => std::thread::sleep(Duration::from_millis(120)),
            Err(e) => {
                if let Some(id) = clean_rid {
                    video_tools::unregister_tracked_render(id);
                }
                return Err(format!("等待 FFmpeg 进程失败：{e}"));
            }
        }
    };

    if let Some(id) = clean_rid {
        video_tools::unregister_tracked_render(id);
    }
    if let Some(pp) = &progress_path {
        let _ = std::fs::remove_file(pp);
    }
    if let Some(ass) = &temp_ass {
        let _ = std::fs::remove_file(ass);
    }

    if !status.success() {
        let mut stderr_buf = String::new();
        if let Some(mut se) = child.stderr.take() {
            use std::io::Read;
            let _ = se.read_to_string(&mut stderr_buf);
        }
        let _ = std::fs::remove_file(&out_mp4);
        let tail = stderr_buf.lines().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join(" | ");
        append_nle_log(data.root(), "ERROR", "nle_render", &format!("ffmpeg failed: {tail}"));
        return Err(format!("FFmpeg 多轨合成失败：{tail}"));
    }

    let meta = std::fs::metadata(&out_mp4).map_err(|e| format!("读取成品文件信息失败：{e}"))?;
    append_nle_log(
        data.root(),
        "INFO",
        "nle_render",
        &format!(
            "clips={} vo={} bgm={} ratio={} size={}B path={}",
            req.clips.len(),
            req.voiceover_clips.len(),
            req.bgm_clips.len(),
            req.ratio,
            meta.len(),
            out_mp4.display()
        ),
    );
    let mut verified = false;
    let mut actual_dur = expected_dur;
    let mut warnings = Vec::new();
    if let Ok(probe_out) = probe_media(&out_mp4) {
        verified = probe_out.has_video && probe_out.duration_sec > 0.05;
        actual_dur = probe_out.duration_sec;
        if (actual_dur - expected_dur).abs() > 0.8 {
            warnings.push(format!(
                "成片实测时长 {:.2}s 与时间线预期 {:.2}s 有 {:.2}s 偏差",
                actual_dur,
                expected_dur,
                (actual_dur - expected_dur).abs()
            ));
        }
    }

    Ok(NleRenderResult {
        output_path: out_mp4.to_string_lossy().to_string(),
        subtitle_path: subtitle_sidecar.map(|p| p.to_string_lossy().to_string()),
        file_size: meta.len(),
        expected_duration_sec: (expected_dur * 1000.0).round() / 1000.0,
        actual_duration_sec: (actual_dur * 1000.0).round() / 1000.0,
        width,
        height,
        verified,
        warnings,
    })
}

#[tauri::command]
pub async fn nle_allow_media_paths(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<usize, String> {
    let mut allowed = 0usize;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for raw in paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let p = Path::new(trimmed);
            if p.is_file() && scope.allow_file(p).is_ok() {
                allowed += 1;
            }
        }
    }
    #[cfg(not(feature = "protocol-asset"))]
    let _ = (app, paths);
    Ok(allowed)
}

#[tauri::command]
pub async fn nle_extract_clip_thumbs(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    count: Option<usize>,
) -> Result<NleClipThumbsResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || extract_clip_thumbs(&root, &source_path, count))
        .await
        .map_err(|e| format!("提取缩略图线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        let _ = scope.allow_file(Path::new(&res.source_path));
        for t in &res.thumbs {
            let _ = scope.allow_file(Path::new(t));
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_extract_audio_peaks(
    state: tauri::State<'_, crate::AppState>,
    source_path: String,
    samples: Option<usize>,
) -> Result<Vec<f32>, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || extract_audio_peaks(&root, &source_path, samples))
        .await
        .map_err(|e| format!("提取波形线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_generate_bgm_preset(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    preset: String,
    duration_sec: Option<f64>,
) -> Result<NleBgmPresetResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || generate_bgm_preset(&root, &preset, duration_sec))
        .await
        .map_err(|e| format!("生成配乐线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_narrate_tts(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    text: String,
    voice: Option<String>,
) -> Result<NleNarrateResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || narrate_tts(&root, &text, voice.as_deref()))
        .await
        .map_err(|e| format!("配音生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.audio_path));
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_vision_highlight_scan(
    state: tauri::State<'_, crate::AppState>,
    request: NleVisionScanRequest,
) -> Result<NleVisionScanResponse, String> {
    let root = state.data_root().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || vision_highlight_scan(&root, &request))
        .await
        .map_err(|e| format!("视觉分析线程失败：{e}"))
}

#[tauri::command]
pub async fn nle_smart_cut_scan(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleSmartCutScanRequest,
) -> Result<NleSmartCutScanResponse, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || smart_cut_scan_blocking(&root, &request))
        .await
        .map_err(|e| format!("智能切镜扫描线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let scope = app.asset_protocol_scope();
        for sh in &res.shots {
            if let Some(tp) = sh.thumb_path.as_deref() {
                let _ = scope.allow_file(Path::new(tp));
            }
        }
    }
    Ok(res)
}

#[tauri::command]
pub async fn nle_render(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleRenderRequest,
    render_id: Option<String>,
) -> Result<NleRenderResult, String> {
    let data = state.user_data().clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        nle_render_video(&data, &request, render_id.as_deref())
    })
    .await
    .map_err(|e| format!("多轨合成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.output_path));
    }
    Ok(res)
}

// ── 免版权在线音乐库检索与一键下载入轨（Openverse + Internet Archive） ──────

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicLibraryTrack {
    pub id: String,
    pub title: String,
    pub creator: String,
    pub duration_sec: Option<f64>,
    pub license: String,
    pub source: String,
    pub stream_url: String,
    pub detail_url: String,
    pub filetype: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleMusicSearchResponse {
    pub tracks: Vec<NleMusicLibraryTrack>,
    pub effective_query: String,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleDownloadedMusicResult {
    pub source_path: String,
    pub label: String,
    pub duration_sec: f64,
    pub waveform_peaks: Vec<f32>,
}

fn percent_encode_uri(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        let ch = *b as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            out.push(ch);
        } else if ch == ' ' {
            out.push_str("%20");
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

pub fn expand_music_search_query(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "emotional piano".to_owned();
    }
    if clean.is_ascii() {
        return clean.to_owned();
    }
    let low = clean.to_ascii_lowercase();
    let mut tokens: Vec<&str> = Vec::new();
    let mappings: &[(&[&str], &[&str])] = &[
        (&["鸟之诗"], &["Tori", "no", "Uta"]),
        (&["麻枝准"], &["visual", "novel", "piano"]),
        (&["八音盒", "音乐盒", "风铃"], &["music", "box"]),
        (&["悲伤", "催泪", "虐", "伤感"], &["sad", "piano"]),
        (&["弦乐", "小提琴"], &["sad", "violin"]),
        (&["治愈", "温柔", "温暖", "日常"], &["warm", "gentle", "piano"]),
        (&["日漫", "动漫", "二次元", "番剧"], &["anime", "piano"]),
        (&["纯爱", "恋", "浪漫", "甜蜜"], &["emotional", "piano"]),
        (&["鼓点", "踩点", "燃", "节奏", "快闪", "轻快"], &["upbeat", "beat"]),
        (&["钢琴"], &["piano"]),
        (&["雨"], &["ambient", "rain"]),
    ];
    for (kws, en_words) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k)) {
            for w in *en_words {
                if !tokens.contains(w) {
                    tokens.push(w);
                }
            }
            break;
        }
    }
    if tokens.is_empty() {
        clean.to_owned()
    } else {
        tokens.truncate(3);
        tokens.join(" ")
    }
}

fn parse_archive_length_secs(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(sec) = trimmed.parse::<f64>() {
        return Some(sec).filter(|s| *s > 0.5 && *s < 7200.0);
    }
    let parts: Vec<f64> = trimmed
        .split(':')
        .filter_map(|p| p.trim().parse::<f64>().ok())
        .collect();
    match parts.as_slice() {
        [m, s] => Some(m * 60.0 + s).filter(|v| *v > 0.5),
        [h, m, s] => Some(h * 3600.0 + m * 60.0 + s).filter(|v| *v > 0.5),
        _ => None,
    }
}

pub fn parse_openverse_audio_response(body: &serde_json::Value) -> Vec<NleMusicLibraryTrack> {
    let Some(arr) = body.get("results").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let stream_url = item.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if !stream_url.starts_with("http") {
            continue;
        }
        let id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("未命名曲目")
            .to_owned();
        let creator = item
            .get("creator")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Openverse 创作者")
            .to_owned();
        let duration_sec = item
            .get("duration")
            .and_then(|v| v.as_f64())
            .map(|ms| (ms / 1000.0 * 10.0).round() / 10.0)
            .filter(|d| *d > 1.0);
        let license = item
            .get("license")
            .and_then(|v| v.as_str())
            .map(|l| format!("CC {}", l.to_ascii_uppercase()))
            .unwrap_or_else(|| "CC".to_owned());
        let src_tag = item
            .get("source")
            .and_then(|v| v.as_str())
            .unwrap_or("openverse");
        let filetype = item
            .get("filetype")
            .and_then(|v| v.as_str())
            .unwrap_or("mp3")
            .to_owned();
        let detail_url = item
            .get("foreign_landing_url")
            .and_then(|v| v.as_str())
            .unwrap_or(stream_url)
            .to_owned();
        let tags = item
            .get("tags")
            .and_then(|v| v.as_array())
            .map(|ts| {
                ts.iter()
                    .filter_map(|t| t.get("name").and_then(|n| n.as_str()).map(str::to_owned))
                    .take(4)
                    .collect()
            })
            .unwrap_or_default();

        out.push(NleMusicLibraryTrack {
            id: format!("ov-{id}"),
            title,
            creator,
            duration_sec,
            license,
            source: format!("openverse:{src_tag}"),
            stream_url: stream_url.to_owned(),
            detail_url,
            filetype,
            tags,
        });
    }
    out
}

fn search_openverse_music(query: &str, page: u32) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let url = format!(
        "https://api.openverse.org/v1/audio/?q={}&page_size=24&page={}",
        percent_encode_uri(query),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Openverse 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Openverse 响应失败：{e}"))?;
    Ok(parse_openverse_audio_response(&body))
}

fn wants_sfx_query(raw: &str) -> bool {
    let low = raw.trim().to_ascii_lowercase();
    ["sfx", "音效", "sound effect", "foley", "whoosh", "boom", "ding", "pop"]
        .iter()
        .any(|k| low.contains(k) || raw.contains(k))
}

fn is_low_quality_sfx_track(track: &NleMusicLibraryTrack) -> bool {
    let low_title = track.title.to_ascii_lowercase();
    let junk_words = [
        "sound effect",
        "foley",
        "doorbell",
        "alarm",
        "beep",
        "click",
        "siren",
        "footstep",
        "gunshot",
        "explosion",
        "white noise",
        "sfx",
    ];
    if junk_words.iter().any(|w| low_title.contains(w)) {
        return true;
    }
    track
        .tags
        .iter()
        .any(|t| {
            let lt = t.to_ascii_lowercase();
            lt == "sfx" || lt == "sound-effect" || lt == "foley" || lt == "noise"
        })
}

pub fn filter_and_rank_music_tracks(
    tracks: Vec<NleMusicLibraryTrack>,
    wants_sfx: bool,
) -> Vec<NleMusicLibraryTrack> {
    let mut filtered: Vec<NleMusicLibraryTrack> = if wants_sfx {
        tracks
    } else {
        tracks
            .into_iter()
            .filter(|t| {
                if is_low_quality_sfx_track(t) {
                    return false;
                }
                match t.duration_sec {
                    Some(d) => d >= 18.0,
                    None => !t.source.contains("freesound"),
                }
            })
            .collect()
    };

    let mut seen = std::collections::HashSet::new();
    filtered.retain(|t| seen.insert(t.stream_url.clone()));

    let score_of = |t: &NleMusicLibraryTrack| -> i32 {
        let mut s = 0i32;
        if t.source.contains("jamendo") {
            s += 40;
        } else if t.source == "archive.org" {
            s += 22;
        }
        if let Some(d) = t.duration_sec {
            if d >= 60.0 {
                s += 30;
            } else if d >= 30.0 {
                s += 20;
            } else if d >= 18.0 {
                s += 8;
            }
        }
        if t.source.contains("freesound") && !wants_sfx {
            s -= 12;
        }
        s
    };

    filtered.sort_by(|a, b| score_of(b).cmp(&score_of(a)));
    filtered
}

fn search_archive_music(query: &str, page: u32) -> Result<Vec<NleMusicLibraryTrack>, String> {
    let lucene_q = format!(
        "mediatype:audio AND format:\"VBR MP3\" AND licenseurl:*creativecommons* AND ({})",
        query
    );
    let url = format!(
        "https://archive.org/advancedsearch.php?q={}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=licenseurl&rows=5&page={}&output=json",
        percent_encode_uri(&lucene_q),
        page.max(1)
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(8))
        .call()
        .map_err(|e| format!("Archive 检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Archive 响应失败：{e}"))?;
    let Some(docs) = body.pointer("/response/docs").and_then(|v| v.as_array()) else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for doc in docs.iter().take(4) {
        let Some(ident) = doc.get("identifier").and_then(|v| v.as_str()) else {
            continue;
        };
        let album_title = doc
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or(ident)
            .trim();
        let creator = doc
            .get("creator")
            .and_then(|v| {
                v.as_str()
                    .or_else(|| v.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()))
            })
            .unwrap_or("Internet Archive")
            .trim()
            .to_owned();
        let meta_url = format!(
            "https://archive.org/metadata/{}/files",
            percent_encode_uri(ident)
        );
        let Ok(meta_resp) = ureq::get(&meta_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(5))
            .call()
        else {
            continue;
        };
        let Ok(meta_val) = meta_resp.into_json::<serde_json::Value>() else {
            continue;
        };
        let Some(files) = meta_val.get("result").and_then(|v| v.as_array()) else {
            continue;
        };
        let mut per_item = 0usize;
        for f in files {
            if per_item >= 3 || out.len() >= 12 {
                break;
            }
            let name = f.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let low_name = name.to_ascii_lowercase();
            let fmt = f.get("format").and_then(|v| v.as_str()).unwrap_or("");
            if !low_name.ends_with(".mp3") || low_name.ends_with("_64kb.mp3") {
                continue;
            }
            if !fmt.is_empty() && !fmt.to_ascii_uppercase().contains("MP3") {
                continue;
            }
            let encoded_file = name
                .split('/')
                .map(percent_encode_uri)
                .collect::<Vec<_>>()
                .join("/");
            let stream_url = format!("https://archive.org/download/{ident}/{encoded_file}");
            let track_title = f
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|t| format!("{t} · {album_title}"))
                .unwrap_or_else(|| {
                    let stem = name.rsplit('/').next().unwrap_or(name).trim_end_matches(".mp3");
                    format!("{stem} · {album_title}")
                });
            let duration_sec = f
                .get("length")
                .and_then(|v| v.as_str())
                .and_then(parse_archive_length_secs);
            out.push(NleMusicLibraryTrack {
                id: format!("ia-{ident}-{per_item}"),
                title: track_title.chars().take(72).collect(),
                creator: creator.clone(),
                duration_sec,
                license: "CC".to_owned(),
                source: "archive.org".to_owned(),
                stream_url,
                detail_url: format!("https://archive.org/details/{ident}"),
                filetype: "mp3".to_owned(),
                tags: vec!["archive".to_owned()],
            });
            per_item += 1;
        }
    }
    Ok(out)
}

pub fn search_music_library_blocking(
    query: &str,
    source: Option<&str>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    let mut effective_query = expand_music_search_query(query);
    let pg = page.unwrap_or(1).max(1);
    let src_mode = source.unwrap_or("all").trim().to_ascii_lowercase();

    let run_query = |q: &str| -> (Vec<NleMusicLibraryTrack>, Vec<String>) {
        let mut found: Vec<NleMusicLibraryTrack> = Vec::new();
        let mut warns: Vec<String> = Vec::new();
        if src_mode == "all" || src_mode == "openverse" {
            match search_openverse_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        if src_mode == "all" || src_mode == "archive" {
            match search_archive_music(q, pg) {
                Ok(items) => found.extend(items),
                Err(err) => warns.push(err),
            }
        }
        (found, warns)
    };

    let (mut tracks, mut warnings) = run_query(&effective_query);

    // Broaden generic mood/instrument queries when overly narrow, without distorting song titles.
    if tracks.is_empty() {
        let words: Vec<&str> = effective_query.split_whitespace().collect();
        if words.len() > 1
            && matches!(words.last().copied(), Some("piano" | "violin" | "beat" | "rain"))
        {
            let fallback_q = words.last().copied().unwrap_or("piano");
            let (fb_tracks, fb_warns) = run_query(fallback_q);
            if !fb_tracks.is_empty() {
                tracks = fb_tracks;
                effective_query = fallback_q.to_owned();
            }
            warnings.extend(fb_warns);
        }
    }

    let wants_sfx = wants_sfx_query(query);
    let tracks = filter_and_rank_music_tracks(tracks, wants_sfx);

    if tracks.is_empty() && !warnings.is_empty() {
        return Err(warnings.join("；"));
    }

    Ok(NleMusicSearchResponse {
        tracks,
        effective_query,
        warnings,
    })
}

pub fn download_music_track_blocking(
    root: &Path,
    url: &str,
    title: Option<&str>,
) -> Result<NleDownloadedMusicResult, String> {
    use std::io::Read as _;
    let clean_url = url.trim();
    yz_kernel::validate_credential_url(clean_url, false)?;

    let low_url = clean_url.to_ascii_lowercase();
    let guess_ext = if low_url.contains(".wav") {
        "wav"
    } else if low_url.contains(".ogg") {
        "ogg"
    } else if low_url.contains(".m4a") {
        "m4a"
    } else {
        "mp3"
    };

    let mut hasher = Sha256::new();
    hasher.update(clean_url.as_bytes());
    let key = format!("{:x}", hasher.finalize());

    let dir = root.join("music-exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建配乐输出目录失败：{e}"))?;

    // Reuse cached file on disk when already downloaded for this URL.
    let cached_path = ["mp3", "wav", "ogg", "m4a"]
        .iter()
        .map(|e| dir.join(format!("lib-{}.{e}", &key[..12])))
        .find(|p| p.metadata().map(|m| m.len() >= 1024).unwrap_or(false));

    let out_path = if let Some(existing) = cached_path {
        existing
    } else {
        let resp = ureq::get(clean_url)
            .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
            .timeout(Duration::from_secs(45))
            .call()
            .map_err(|e| format!("下载在线配乐失败：{e}"))?;

        let ctype = resp.header("Content-Type").unwrap_or("").to_ascii_lowercase();
        let ext = if guess_ext != "mp3" {
            guess_ext
        } else if ctype.contains("wav") {
            "wav"
        } else if ctype.contains("ogg") {
            "ogg"
        } else if ctype.contains("mp4") || ctype.contains("aac") {
            "m4a"
        } else {
            "mp3"
        };

        const MAX_AUDIO_BYTES: usize = 32 * 1024 * 1024;
        let mut buf = Vec::new();
        let mut reader = resp.into_reader().take((MAX_AUDIO_BYTES + 1) as u64);
        reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取在线音频流失败：{e}"))?;
        if buf.len() > MAX_AUDIO_BYTES {
            return Err("在线音频超过 32MB 上限，请选择更短的配乐片段".to_owned());
        }
        if buf.len() < 1024 {
            return Err("下载到的音频文件过小或无效，请换一首重试".to_owned());
        }

        let target = dir.join(format!("lib-{}.{ext}", &key[..12]));
        std::fs::write(&target, &buf).map_err(|e| format!("保存配乐文件失败：{e}"))?;
        target
    };

    let path_str = out_path.to_string_lossy().into_owned();
    let ffprobe_bin = ffprobe_path().ok();
    let duration_sec = probe_audio_duration(ffprobe_bin.as_deref(), &out_path).unwrap_or(24.0);
    let waveform_peaks = extract_audio_peaks(root, &path_str, Some(96)).unwrap_or_default();
    let label = title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("在线配乐")
        .chars()
        .take(36)
        .collect();

    Ok(NleDownloadedMusicResult {
        source_path: path_str,
        label,
        duration_sec,
        waveform_peaks,
    })
}

#[tauri::command]
pub async fn nle_search_music_library(
    query: String,
    source: Option<String>,
    page: Option<u32>,
) -> Result<NleMusicSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_music_library_blocking(&query, source.as_deref(), page)
    })
    .await
    .map_err(|e| format!("在线音乐搜索线程失败：{e}"))?
}

#[tauri::command]
pub async fn nle_download_music_track(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    url: String,
    title: Option<String>,
) -> Result<NleDownloadedMusicResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || {
        download_music_track_blocking(&root, &url, title.as_deref())
    })
    .await
    .map_err(|e| format!("在线音乐下载线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.source_path));
    }
    Ok(res)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleVideoServiceStatus {
    pub configured: bool,
    pub provider_label: String,
    pub protocol: String,
    pub model: String,
    pub mock_mode: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vRequest {
    pub prompt: String,
    #[serde(default)]
    pub first_frame_path: Option<String>,
    #[serde(default)]
    pub last_frame_path: Option<String>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NleGenerateI2vResult {
    pub video_path: String,
    pub provider_label: String,
    pub model: String,
    pub protocol: String,
    pub duration_sec: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

enum NleVideoTarget {
    Seedance(crate::models::VideoServiceRecord),
    SiliconFlow(crate::models::VideoServiceRecord),
    Muse(crate::muse_video::MuseVideoConfig),
}

fn resolve_nle_video_target(root: &Path) -> Option<NleVideoTarget> {
    use yz_story_video::providers::{
        detect_video_protocol, DEFAULT_SILICONFLOW_WAN_I2V_MODEL, DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };
    if let Some(m) = crate::resolve_muse_video_config(root) {
        match detect_video_protocol(&m.base_url, &m.model) {
            Some(PROTOCOL_VOLCENGINE_SEEDANCE) => {
                return Some(NleVideoTarget::Seedance(crate::models::VideoServiceRecord {
                    id: m.provider_id.unwrap_or_else(|| "ark".to_owned()),
                    label: m.label,
                    base_url: m.base_url,
                    model: m.model,
                    key: m.key,
                }));
            }
            Some(PROTOCOL_SILICONFLOW_WAN) => {
                return Some(NleVideoTarget::SiliconFlow(crate::models::VideoServiceRecord {
                    id: m.provider_id.unwrap_or_else(|| "siliconflow".to_owned()),
                    label: m.label,
                    base_url: m.base_url,
                    model: m.model,
                    key: m.key,
                }));
            }
            _ => return Some(NleVideoTarget::Muse(m)),
        }
    }
    if let Some(s) = crate::models::provider_by_host_with_key(
        root,
        "volces.com",
        DEFAULT_VOLCENGINE_SEEDANCE_MODEL,
    ) {
        return Some(NleVideoTarget::Seedance(s));
    }
    if let Some(sf) = crate::models::provider_by_host_with_key(
        root,
        "siliconflow",
        DEFAULT_SILICONFLOW_WAN_I2V_MODEL,
    ) {
        return Some(NleVideoTarget::SiliconFlow(sf));
    }
    None
}

pub fn probe_video_service_blocking(root: &Path) -> NleVideoServiceStatus {
    use yz_story_video::providers::{
        PROTOCOL_MUSE_VIDEO, PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };
    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);
    match resolve_nle_video_target(root) {
        Some(NleVideoTarget::Seedance(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
            model: rec.model,
            mock_mode,
        },
        Some(NleVideoTarget::SiliconFlow(rec)) => NleVideoServiceStatus {
            configured: true,
            provider_label: rec.label,
            protocol: PROTOCOL_SILICONFLOW_WAN.to_owned(),
            model: rec.model,
            mock_mode,
        },
        Some(NleVideoTarget::Muse(cfg)) => NleVideoServiceStatus {
            configured: true,
            provider_label: cfg.label,
            protocol: PROTOCOL_MUSE_VIDEO.to_owned(),
            model: cfg.model,
            mock_mode,
        },
        None => NleVideoServiceStatus {
            configured: mock_mode,
            provider_label: if mock_mode {
                "本地演练视频通道 (Mock H.264)".to_owned()
            } else {
                "未配置外部视频模型".to_owned()
            },
            protocol: if mock_mode { "mock" } else { "none" }.to_owned(),
            model: if mock_mode {
                "mock-moving-bar-h264".to_owned()
            } else {
                String::new()
            },
            mock_mode,
        },
    }
}

pub fn generate_i2v_clip_blocking(
    root: &Path,
    req: &NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    use yz_story_video::providers::{
        download_video_verified, encode_image_file_as_data_uri, seedance_poll, seedance_submit,
        siliconflow_poll, siliconflow_submit, SiliconFlowWanConfig, VideoGenerateRequest,
        VideoPollOutcome, VideoReferenceInput, VolcengineSeedanceConfig, PROTOCOL_MUSE_VIDEO,
        PROTOCOL_SILICONFLOW_WAN, PROTOCOL_VOLCENGINE_SEEDANCE,
    };

    let clean_prompt = req.prompt.trim();
    if clean_prompt.is_empty() {
        return Err("视频生成提示词不能为空".to_owned());
    }
    let ratio = req
        .ratio
        .as_deref()
        .map(str::trim)
        .filter(|s| matches!(*s, "16:9" | "9:16" | "1:1"))
        .unwrap_or("16:9")
        .to_owned();
    let duration_sec = req.duration_sec.unwrap_or(5).clamp(4, 10);

    let out_dir = root.join("videos");
    std::fs::create_dir_all(&out_dir).map_err(|e| format!("建生成视频目录失败：{e}"))?;
    let out_mp4 = out_dir.join(format!("gen-i2v-{}.mp4", &uuid::Uuid::new_v4().simple().to_string()[..10]));

    let mock_mode = matches!(
        std::env::var("YZ_FORCE_MOCK").as_deref(),
        Ok("1") | Ok("true")
    ) || crate::provider_mode::is_mock(root);

    if mock_mode {
        let ffmpeg = ffmpeg_path()?;
        let st = run_hidden_cmd(&ffmpeg)
            .args([
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=640x360:rate=24:duration=2",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
            ])
            .arg(&out_mp4)
            .status()
            .map_err(|e| format!("演练视频生成失败：{e}"))?;
        if !st.success() || !out_mp4.is_file() {
            return Err("演练视频生成未成功".to_owned());
        }
        let probe = probe_media(&out_mp4)?;
        return Ok(NleGenerateI2vResult {
            video_path: out_mp4.to_string_lossy().into_owned(),
            provider_label: "本地演练视频通道 (Mock H.264)".to_owned(),
            model: "mock-moving-bar-h264".to_owned(),
            protocol: "mock".to_owned(),
            duration_sec: probe.duration_sec,
            width: probe.width,
            height: probe.height,
        });
    }

    let target = resolve_nle_video_target(root).ok_or_else(|| {
        "尚未配置可用 AI 视频生成服务，请先在「系统设置 → 模型中心」配置火山方舟 Seedance、硅基流动 Wan2.2 或 Muse 视频服务。".to_owned()
    })?;

    let mut references = Vec::new();
    let first_frame = req
        .first_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
        .map(str::to_owned);
    if let Some(ref fp) = first_frame {
        references.push(VideoReferenceInput {
            role: "first_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(fp))?,
        });
    }
    if let Some(lp) = req
        .last_frame_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
    {
        references.push(VideoReferenceInput {
            role: "last_frame".to_owned(),
            image_data_uri_or_url: encode_image_file_as_data_uri(Path::new(lp))?,
        });
    }

    let (provider_label, model, protocol, job_id) = match &target {
        NleVideoTarget::Seedance(rec) => {
            let cfg = VolcengineSeedanceConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let vreq = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: clean_prompt.to_owned(),
                negative_prompt: Some("blurry, low quality, distorted face, static freeze, watermark, text".to_owned()),
                ratio: ratio.clone(),
                duration_sec,
                generate_audio: false,
                references,
            };
            let res = seedance_submit(&cfg, &vreq)?;
            (
                rec.label.clone(),
                rec.model.clone(),
                PROTOCOL_VOLCENGINE_SEEDANCE.to_owned(),
                res.upstream_job_id,
            )
        }
        NleVideoTarget::SiliconFlow(rec) => {
            let cfg = SiliconFlowWanConfig {
                base_url: rec.base_url.clone(),
                api_key: rec.key.clone(),
            };
            let vreq = VideoGenerateRequest {
                model: rec.model.clone(),
                prompt: clean_prompt.to_owned(),
                negative_prompt: Some("blurry, low quality, distorted face, static freeze, watermark, text".to_owned()),
                ratio: ratio.clone(),
                duration_sec,
                generate_audio: false,
                references,
            };
            let res = siliconflow_submit(&cfg, &vreq)?;
            (
                rec.label.clone(),
                rec.model.clone(),
                PROTOCOL_SILICONFLOW_WAN.to_owned(),
                res.upstream_job_id,
            )
        }
        NleVideoTarget::Muse(cfg) => {
            let landscape = ratio != "9:16";
            let res = crate::muse_video::submit(
                cfg,
                clean_prompt,
                duration_sec,
                landscape,
                first_frame.as_deref().map(Path::new),
            )?;
            (
                cfg.label.clone(),
                cfg.model.clone(),
                PROTOCOL_MUSE_VIDEO.to_owned(),
                res.id,
            )
        }
    };

    let started = Instant::now();
    let max_wait = Duration::from_secs(240);
    let download_url = loop {
        if started.elapsed() > max_wait {
            return Err(format!("{provider_label} 生成超时（超过 240s），请稍后在任务列表或重试"));
        }
        std::thread::sleep(Duration::from_secs(2));
        let outcome = match &target {
            NleVideoTarget::Seedance(rec) => seedance_poll(
                &VolcengineSeedanceConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_id,
            )?,
            NleVideoTarget::SiliconFlow(rec) => siliconflow_poll(
                &SiliconFlowWanConfig {
                    base_url: rec.base_url.clone(),
                    api_key: rec.key.clone(),
                },
                &job_id,
            )?,
            NleVideoTarget::Muse(cfg) => match crate::muse_video::poll_detailed(cfg, &out_dir, &job_id)? {
                crate::muse_video::MusePollOutcome::Queued => VideoPollOutcome::Pending { progress: None },
                crate::muse_video::MusePollOutcome::Running(p) => VideoPollOutcome::Running { progress: p },
                crate::muse_video::MusePollOutcome::Succeeded { path } => VideoPollOutcome::Succeeded {
                    download_url: format!("local://{path}"),
                },
                crate::muse_video::MusePollOutcome::Failed(e)
                | crate::muse_video::MusePollOutcome::DownloadFailed { error: e, .. } => {
                    VideoPollOutcome::Failed { error: e }
                }
                crate::muse_video::MusePollOutcome::Cancelled => VideoPollOutcome::Cancelled,
            },
        };
        match outcome {
            VideoPollOutcome::Pending { .. } | VideoPollOutcome::Running { .. } => continue,
            VideoPollOutcome::Succeeded { download_url } => break download_url,
            VideoPollOutcome::Failed { error } => return Err(format!("{provider_label} 生成失败：{error}")),
            VideoPollOutcome::Cancelled => return Err(format!("{provider_label} 已取消生成任务")),
        }
    };

    let final_path = if let Some(local) = download_url.strip_prefix("local://") {
        PathBuf::from(local)
    } else {
        download_video_verified(&download_url, None, &out_mp4)?;
        out_mp4
    };
    let probe = probe_media(&final_path)?;

    Ok(NleGenerateI2vResult {
        video_path: final_path.to_string_lossy().into_owned(),
        provider_label,
        model,
        protocol,
        duration_sec: probe.duration_sec,
        width: probe.width,
        height: probe.height,
    })
}

#[tauri::command]
pub async fn nle_probe_video_service(
    state: tauri::State<'_, crate::AppState>,
) -> Result<NleVideoServiceStatus, String> {
    let root = state.data_root().to_path_buf();
    Ok(probe_video_service_blocking(&root))
}

#[tauri::command]
pub async fn nle_generate_i2v_clip(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    request: NleGenerateI2vRequest,
) -> Result<NleGenerateI2vResult, String> {
    let root = state.data_root().to_path_buf();
    let res = tauri::async_runtime::spawn_blocking(move || generate_i2v_clip_blocking(&root, &request))
        .await
        .map_err(|e| format!("AI 视频生成线程失败：{e}"))??;
    #[cfg(feature = "protocol-asset")]
    {
        use tauri::Manager;
        let _ = app.asset_protocol_scope().allow_file(Path::new(&res.video_path));
    }
    Ok(res)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipResult {
    pub id: String,
    pub title: String,
    pub video_url: String,
    pub preview_url: String,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    pub file_ext: String,
    pub tags: Vec<String>,
    pub detail_url: String,
    pub quality_tier: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NleAnimeClipSearchResponse {
    pub clips: Vec<NleAnimeClipResult>,
    pub effective_tags: String,
    pub filtered_low_res_count: usize,
}

pub fn expand_anime_search_tags(raw: &str) -> String {
    let clean = raw.trim();
    if clean.is_empty() {
        return "character_acting rating:s".to_owned();
    }
    let mappings: &[(&[&str], &str)] = &[
        (&["麻枝准", "clannad", "团子"], "clannad"),
        (&["京阿尼", "京都动画", "紫罗兰"], "violet_evergarden"),
        (&["新海诚", "你的名字"], "makoto_shinkai"),
        (&["吹响", "上低音号"], "hibike!_euphonium"),
        (&["轻音"], "k-on!"),
        (&["背景", "风景", "空镜", "樱花", "雪", "初雪"], "background_animation"),
        (&["烟花"], "fireworks"),
        (&["打斗", "战斗", "名场面"], "fighting"),
        (&["特效", "作画"], "effects"),
        (&["哭", "泪", "纯爱", "虐", "特写", "人物"], "character_acting"),
        (&["奔跑", "跑步"], "running"),
        (&["kanon"], "kanon"),
        (&["air"], "air"),
    ];
    let low = clean.to_ascii_lowercase();
    let mut tags: Vec<String> = Vec::new();
    for (kws, tag) in mappings {
        if kws.iter().any(|k| low.contains(k) || clean.contains(k)) && !tags.iter().any(|t| t == tag) {
            tags.push((*tag).to_owned());
        }
    }
    if tags.is_empty() {
        if clean.is_ascii() {
            for tok in clean.split_whitespace().take(1) {
                let t = tok.trim();
                if !t.is_empty() && !t.starts_with("rating:") {
                    tags.push(t.to_owned());
                }
            }
        } else {
            tags.push("character_acting".to_owned());
        }
    }
    if !tags.iter().any(|t| t.starts_with("rating:")) {
        tags.push("rating:s".to_owned());
    }
    tags.join(" ")
}

pub fn parse_sakugabooru_posts(
    val: &serde_json::Value,
    min_height: u32,
) -> (Vec<NleAnimeClipResult>, usize) {
    let Some(arr) = val.as_array() else {
        return (Vec::new(), 0);
    };
    let mut clips = Vec::new();
    let mut filtered_low_res_count = 0usize;

    for item in arr {
        let rating = item.get("rating").and_then(|v| v.as_str()).unwrap_or("");
        if rating != "s" {
            continue;
        }
        let ext = item
            .get("file_ext")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "mp4" | "webm" | "mov") {
            continue;
        }
        let video_url = item
            .get("file_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !video_url.starts_with("https://") {
            continue;
        }
        let width = item.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        let height = item.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
        if width < 480 || height < min_height {
            filtered_low_res_count += 1;
            continue;
        }
        let id_num = item.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
        let preview_url = item
            .get("preview_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_owned();
        let file_size = item.get("file_size").and_then(|v| v.as_u64()).unwrap_or(0);
        let raw_tags = item
            .get("tags")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .split_whitespace()
            .take(6)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let title = if raw_tags.is_empty() {
            format!("Sakuga #{id_num}")
        } else {
            raw_tags.iter().take(3).cloned().collect::<Vec<_>>().join(" · ")
        };
        let quality_tier = if height >= 2160 {
            "4K"
        } else if height >= 1080 {
            "1080P+"
        } else if height >= 720 {
            "720P"
        } else if height >= 480 {
            "480P"
        } else {
            "SD"
        }
        .to_owned();

        clips.push(NleAnimeClipResult {
            id: format!("sb-{id_num}"),
            title,
            video_url: video_url.to_owned(),
            preview_url,
            width,
            height,
            file_size,
            file_ext: ext.to_ascii_uppercase(),
            tags: raw_tags,
            detail_url: format!("https://www.sakugabooru.com/post/show/{id_num}"),
            quality_tier,
        });
    }

    clips.sort_by(|a, b| (b.height, b.width, b.file_size).cmp(&(a.height, a.width, a.file_size)));
    (clips, filtered_low_res_count)
}

pub fn search_anime_clips_blocking(
    query: &str,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    let effective_tags = expand_anime_search_tags(query);
    let min_h = min_height.unwrap_or(480).clamp(360, 2160);
    let pg = page.unwrap_or(1).max(1);
    let url = format!(
        "https://www.sakugabooru.com/post.json?tags={}&limit=24&page={}",
        percent_encode_uri(&effective_tags),
        pg
    );
    let resp = ureq::get(&url)
        .set("User-Agent", "YunCaiStudio/0.1 (https://yuncai.site)")
        .set("Accept", "application/json")
        .timeout(Duration::from_secs(10))
        .call()
        .map_err(|e| format!("Sakugabooru 原画切片检索失败：{e}"))?;
    let body: serde_json::Value = resp
        .into_json()
        .map_err(|e| format!("解析 Sakugabooru 响应失败：{e}"))?;
    let (mut clips, mut filtered_low_res_count) = parse_sakugabooru_posts(&body, min_h);
    if clips.is_empty() && min_h > 480 {
        let (fb_clips, fb_filtered) = parse_sakugabooru_posts(&body, 480);
        if !fb_clips.is_empty() {
            clips = fb_clips;
            filtered_low_res_count = fb_filtered;
        }
    }
    Ok(NleAnimeClipSearchResponse {
        clips,
        effective_tags,
        filtered_low_res_count,
    })
}

#[tauri::command]
pub async fn nle_search_anime_clips(
    query: String,
    min_height: Option<u32>,
    page: Option<u32>,
) -> Result<NleAnimeClipSearchResponse, String> {
    tauri::async_runtime::spawn_blocking(move || search_anime_clips_blocking(&query, min_height, page))
        .await
        .map_err(|e| format!("动画原画检索线程失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_word_level_karaoke_ass_subtitles() {
        let cues = vec![NleSubtitleCueInput {
            start: 1.0,
            end: 2.2,
            text: "你好世界".to_owned(),
            speaker: None,
            words: vec![
                VoiceWord { start: 1.0, end: 1.5, word: "你好".to_owned() },
                VoiceWord { start: 1.5, end: 2.2, word: "世界".to_owned() },
            ],
        }];
        let ass = build_nle_ass_subtitles(&cues, "douyin", 720, 1280).expect("ass generated");
        assert!(ass.contains("{\\kf50}你好{\\kf70}世界"), "{ass}");
        assert!(ass.contains("PlayResX: 720"));

        let long_cues = vec![
            NleSubtitleCueInput {
                start: 0.0,
                end: 4.0,
                text: "可正是这些提前造好的假街和样板段让出发更从容".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.0, end: 1.5, word: "可正是这些提前造好的".to_owned() },
                    VoiceWord { start: 1.5, end: 2.8, word: "「假街」、提前试过的".to_owned() },
                    VoiceWord { start: 2.8, end: 4.0, word: "样板段，让出发变得从容。".to_owned() },
                ],
            },
            NleSubtitleCueInput {
                start: 4.2,
                end: 7.0,
                text: "这是一句超过二十二个汉字的长纯文本字幕确保在竖屏安全框内自动换行".to_owned(),
                speaker: None,
                words: vec![],
            },
        ];
        let wrapped_ass = build_nle_ass_subtitles(&long_cues, "douyin", 720, 1280).expect("wrapped ass");
        assert!(wrapped_ass.contains("\\N"), "expected explicit \\N wrap in:\n{wrapped_ass}");
    }

    #[test]
    fn builds_multiclip_xfade_and_sidechain_ducking_filter_graph() {
        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: "a.mp4".to_owned(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 4.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.5,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: "b.png".to_owned(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 3.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![NleAudioClipInput {
                source_path: "vo.mp3".to_owned(),
                timeline_start: 0.5,
                source_start: 0.0,
                source_end: 5.0,
                volume: 1.0,
                fade_in: 0.1,
                fade_out: 0.1,
                duck_on_speech: true,
            }],
            bgm_clips: vec![NleAudioClipInput {
                source_path: "bgm.mp3".to_owned(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 6.5,
                volume: 0.45,
                fade_in: 0.5,
                fade_out: 0.8,
                duck_on_speech: true,
            }],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(30),
            output_name: None,
        };
        let (graph, dur, v_lbl, a_lbl) =
            build_nle_filter_graph(&req, &[true, false], 720, 1280, 30, None).expect("graph ok");
        assert!((dur - 6.5).abs() < 0.01, "expected 6.5 got {dur}");
        assert!(graph.contains("scale=1440:2560"), "expected 2x oversampled spatial stage before zoompan:\n{graph}");
        assert!(graph.contains("unsharp=3:3:0.30"), "expected subtle sharpening:\n{graph}");
        assert!(graph.contains("loudnorm=I=-16:TP=-1.5:LRA=11"), "expected EBU R128 loudness mastering:\n{graph}");
        assert!(graph.contains("xfade=transition=fade:duration=0.500:offset=3.500"));
        assert!(graph.contains("acrossfade=d=0.500"));
        assert!(graph.contains("sidechaincompress"));
        assert_eq!(v_lbl, "[vx1]");
        assert_eq!(a_lbl, "[amaster]");
    }

    #[test]
    fn probes_and_generates_mock_i2v_clip() {
        let Ok(_ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-i2v-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        crate::provider_mode::set(&tmp, crate::provider_mode::ProviderMode::Mock).unwrap();

        let status = probe_video_service_blocking(&tmp);
        assert!(status.configured);
        assert!(status.mock_mode);
        assert_eq!(status.protocol, "mock");

        let res = generate_i2v_clip_blocking(
            &tmp,
            &NleGenerateI2vRequest {
                prompt: "雪夜樱花树下缓慢推进特写，光影柔焦".to_owned(),
                first_frame_path: None,
                last_frame_path: None,
                ratio: Some("16:9".to_owned()),
                duration_sec: Some(5),
            },
        )
        .expect("mock i2v clip ok");
        assert!(Path::new(&res.video_path).is_file());
        assert_eq!(res.width, Some(640));
        assert_eq!(res.height, Some(360));
        assert!(res.duration_sec >= 1.5);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_real_multiclip_nle_composition_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-test-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let clip1 = tmp.join("c1.mp4");
        let clip2 = tmp.join("c2.mp4");
        let bgm = tmp.join("bgm.mp3");
        for (p, color, freq) in [(&clip1, "blue", 330), (&clip2, "red", 440)] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s=320x240:r=24:d=2.2"),
                    "-f", "lavfi", "-i", &format!("sine=frequency={freq}:sample_rate=44100:duration=2.2"),
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }
        let st_bgm = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=4.5",
                "-c:a", "libmp3lame",
            ])
            .arg(&bgm)
            .status()
            .unwrap();
        assert!(st_bgm.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: clip1.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "fade".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: clip2.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "cover".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![NleSubtitleCueInput {
                start: 0.2,
                end: 2.8,
                text: "多轨合成测试".to_owned(),
                speaker: None,
                words: vec![
                    VoiceWord { start: 0.2, end: 1.2, word: "多轨".to_owned() },
                    VoiceWord { start: 1.2, end: 2.8, word: "合成测试".to_owned() },
                ],
            }],
            subtitle_mode: "burn".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![NleAudioClipInput {
                source_path: bgm.to_string_lossy().to_string(),
                timeline_start: 0.0,
                source_start: 0.0,
                source_end: 3.6,
                volume: 0.35,
                fade_in: 0.2,
                fade_out: 0.3,
                duck_on_speech: true,
            }],
            overlays: vec![],
            ratio: "16:9".to_owned(),
            fps: Some(24),
            output_name: Some("test-mix".to_owned()),
        };

        let result = nle_render_video(&data, &req, None).expect("nle render ok");
        assert!(result.verified);
        assert!(Path::new(&result.output_path).is_file());
        assert!((result.actual_duration_sec - 3.6).abs() < 0.5, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn extracts_peaks_generates_bgm_and_renders_image_motion_plus_overlay_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-p2-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let bg_img = tmp.join("bg.png");
        let ov_img = tmp.join("badge.png");
        for (p, color, sz) in [(&bg_img, "navy", "480x640"), (&ov_img, "orange", "120x120")] {
            let st = run_hidden_cmd(&ffmpeg)
                .args([
                    "-y", "-hide_banner", "-loglevel", "error",
                    "-f", "lavfi", "-i", &format!("color=c={color}:s={sz}:d=1"),
                    "-frames:v", "1",
                ])
                .arg(p)
                .status()
                .unwrap();
            assert!(st.success());
        }

        let bgm = generate_bgm_preset(&tmp, "warm_piano", Some(6.0)).expect("bgm preset ok");
        assert!(Path::new(&bgm.source_path).is_file());
        assert!(!bgm.waveform_peaks.is_empty());

        let sfx = generate_bgm_preset(&tmp, "sfx_whoosh", Some(0.8)).expect("sfx preset ok");
        assert!(Path::new(&sfx.source_path).is_file());

        let peaks = extract_audio_peaks(&tmp, &bgm.source_path, Some(48)).expect("peaks ok");
        assert_eq!(peaks.len(), 48);
        assert!(peaks.iter().all(|v| *v >= 0.08 && *v <= 1.0));

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.2,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("warm_film".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.3,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "flash".to_owned(),
                    transition_duration: 0.4,
                    color_preset: Some("bw".to_owned()),
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: bg_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 2.0,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "contain".to_owned(),
                    motion_preset: None,
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    color_preset: Some("vivid".to_owned()),
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "xhs".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![
                NleAudioClipInput {
                    source_path: bgm.source_path,
                    timeline_start: 0.0,
                    source_start: 0.0,
                    source_end: 6.0,
                    volume: 0.55,
                    fade_in: 0.1,
                    fade_out: 0.2,
                    duck_on_speech: true,
                },
                NleAudioClipInput {
                    source_path: sfx.source_path,
                    timeline_start: 2.0,
                    source_start: 0.0,
                    source_end: 0.8,
                    volume: 0.78,
                    fade_in: 0.02,
                    fade_out: 0.08,
                    duck_on_speech: false,
                },
            ],
            overlays: vec![
                NleOverlayInput {
                    source_path: ov_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    timeline_start: 0.2,
                    duration_sec: 1.8,
                    x: 0.72,
                    y: 0.24,
                    scale: 0.3,
                    opacity: 0.9,
                    ..Default::default()
                },
                NleOverlayInput {
                    media_type: "text".to_owned(),
                    timeline_start: 0.4,
                    duration_sec: 2.5,
                    x: 0.5,
                    y: 0.16,
                    scale: 0.8,
                    opacity: 0.95,
                    text: Some("顶部重点花字测试".to_owned()),
                    text_style: Some("headline".to_owned()),
                    text_color: Some("#FFFFFF".to_owned()),
                    bg_color: Some("#FF7545".to_owned()),
                    font_size: Some(32.0),
                    ..Default::default()
                },
            ],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-p2-overlay".to_owned()),
        };

        let result = nle_render_video(&data, &req, None).expect("p2 render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 6.1).abs() < 0.45, "got {}", result.actual_duration_sec);
        let ffprobe = ffprobe_path().expect("ffprobe available");
        let v_out = run_hidden_cmd(&ffprobe)
            .args([
                "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=duration", "-of", "csv=p=0",
            ])
            .arg(&result.output_path)
            .output()
            .unwrap();
        let v_dur: f64 = String::from_utf8_lossy(&v_out.stdout).trim().parse().unwrap_or(0.0);
        assert!((v_dur - 6.1).abs() < 0.45, "video stream truncated! got {v_dur}s");
        assert!(tmp.join("nle.log").is_file());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn renders_blur_fill_and_canvas_transform_with_ffmpeg() {
        let Ok(ffmpeg) = ffmpeg_path() else {
            return;
        };
        let tmp = std::env::temp_dir().join(format!("yc-nle-blur-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let data = UserData::at(tmp.clone());

        let land_vid = tmp.join("land.mp4");
        let land_img = tmp.join("land.png");
        let st_v = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=teal:s=640x360:r=24:d=2.0",
                "-c:v", "libx264", "-pix_fmt", "yuv420p",
            ])
            .arg(&land_vid)
            .status()
            .unwrap();
        assert!(st_v.success());

        let st_i = run_hidden_cmd(&ffmpeg)
            .args([
                "-y", "-hide_banner", "-loglevel", "error",
                "-f", "lavfi", "-i", "color=c=coral:s=640x360:d=1",
                "-frames:v", "1",
            ])
            .arg(&land_img)
            .status()
            .unwrap();
        assert!(st_i.success());

        let req = NleRenderRequest {
            clips: vec![
                NleVideoClipInput {
                    source_path: land_vid.to_string_lossy().to_string(),
                    media_type: "video".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    scale: Some(0.92),
                    offset_x: Some(0.04),
                    offset_y: Some(-0.03),
                    transition_after: "dissolve".to_owned(),
                    transition_duration: 0.4,
                    ..Default::default()
                },
                NleVideoClipInput {
                    source_path: land_img.to_string_lossy().to_string(),
                    media_type: "image".to_owned(),
                    source_start: 0.0,
                    source_end: 1.8,
                    speed: 1.0,
                    volume: 1.0,
                    fit: "blur_fill".to_owned(),
                    motion_preset: Some("zoom_in".to_owned()),
                    transition_after: "none".to_owned(),
                    transition_duration: 0.0,
                    ..Default::default()
                },
            ],
            subtitles: vec![],
            subtitle_mode: "none".to_owned(),
            subtitle_preset: "douyin".to_owned(),
            voiceover_clips: vec![],
            bgm_clips: vec![],
            overlays: vec![],
            ratio: "9:16".to_owned(),
            fps: Some(24),
            output_name: Some("test-blur-fill".to_owned()),
        };

        let result = nle_render_video(&data, &req, None).expect("blur_fill render ok");
        assert!(result.verified);
        assert_eq!(result.width, 720);
        assert_eq!(result.height, 1280);
        assert!((result.actual_duration_sec - 3.2).abs() < 0.45, "got {}", result.actual_duration_sec);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn normalizes_natural_shots_and_applies_vlm_scores() {
        // 合并 < 0.65s 碎片镜，保留真实大跨度自然镜
        let raw = vec![(0.0, 2.09), (2.09, 2.40), (2.40, 6.72), (6.72, 15.35), (15.35, 15.60)];
        let norm = normalize_natural_shots(&raw, 15.60);
        assert_eq!(norm.len(), 3);
        assert!(norm[0].1 >= 2.09);
        assert_eq!(norm.last().unwrap().1, 15.60);

        let mut segs = vec![
            NleShotSegment {
                source_path: "a.mp4".to_owned(),
                in_sec: 0.0,
                out_sec: 2.09,
                duration_sec: 2.09,
                score: 0.7,
                energy: "medium".to_owned(),
                label: "old".to_owned(),
                summary: "".to_owned(),
                thumb_path: None,
            },
        ];
        let applied = apply_vlm_shot_scores(
            r#"[{"idx":0,"score":0.95,"energy":"intense","label":"泪目转身","summary":"高光特写"}]"#,
            &mut segs,
        );
        assert!(applied);
        assert_eq!(segs[0].score, 0.95);
        assert_eq!(segs[0].energy, "intense");
        assert_eq!(segs[0].label, "泪目转身");
    }

    #[test]
    fn expands_music_queries_and_parses_openverse_json() {
        assert_eq!(expand_music_search_query("日漫纯爱钢琴"), "anime piano");
        assert_eq!(expand_music_search_query("鸟之诗"), "Tori no Uta");
        assert_eq!(expand_music_search_query("八音盒纯音乐"), "music box");
        assert_eq!(expand_music_search_query("悲伤催泪钢琴"), "sad piano");
        assert_eq!(expand_music_search_query("治愈温柔钢琴"), "warm gentle piano");
        assert_eq!(expand_music_search_query("轻快鼓点"), "upbeat beat");

        let sample = serde_json::json!({
            "results": [
                {
                    "id": "track-1",
                    "title": "Sakura Memories",
                    "creator": "Kana",
                    "url": "https://cdn.example.com/sakura.mp3",
                    "duration": 24500,
                    "license": "by",
                    "source": "jamendo",
                    "filetype": "mp3",
                    "tags": [{ "name": "piano" }]
                },
                {
                    "id": "bad",
                    "title": "No URL",
                    "url": "javascript:alert(1)"
                }
            ]
        });
        let tracks = parse_openverse_audio_response(&sample);
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].title, "Sakura Memories");
        assert_eq!(tracks[0].duration_sec, Some(24.5));
        assert_eq!(tracks[0].license, "CC BY");
        assert_eq!(tracks[0].source, "openverse:jamendo");

        assert_eq!(parse_archive_length_secs("03:25"), Some(205.0));
        assert!(download_music_track_blocking(Path::new("."), "http://127.0.0.1:8080/a.mp3", None).is_err());
    }

    #[test]
    fn filters_openverse_short_sfx_and_prioritizes_full_tracks() {
        let raw = vec![
            NleMusicLibraryTrack {
                id: "sfx-short".to_owned(),
                title: "Doorbell Click SFX".to_owned(),
                creator: "u1".to_owned(),
                duration_sec: Some(4.2),
                license: "CC0".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/1.mp3".to_owned(),
                detail_url: "https://ex/1".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["sfx".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "fs-long".to_owned(),
                title: "Ambient Piano Pad".to_owned(),
                creator: "u2".to_owned(),
                duration_sec: Some(36.0),
                license: "CC BY".to_owned(),
                source: "openverse:freesound".to_owned(),
                stream_url: "https://ex/2.mp3".to_owned(),
                detail_url: "https://ex/2".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
            NleMusicLibraryTrack {
                id: "jam-full".to_owned(),
                title: "Winter Snow Ballad".to_owned(),
                creator: "u3".to_owned(),
                duration_sec: Some(110.0),
                license: "CC BY".to_owned(),
                source: "openverse:jamendo".to_owned(),
                stream_url: "https://ex/3.mp3".to_owned(),
                detail_url: "https://ex/3".to_owned(),
                filetype: "mp3".to_owned(),
                tags: vec!["piano".to_owned()],
            },
        ];

        let music_only = filter_and_rank_music_tracks(raw.clone(), false);
        assert_eq!(music_only.len(), 2);
        assert_eq!(music_only[0].id, "jam-full");
        assert_eq!(music_only[1].id, "fs-long");

        let sfx_allowed = filter_and_rank_music_tracks(raw, true);
        assert_eq!(sfx_allowed.len(), 3);
    }

    #[test]
    fn parses_sakugabooru_posts_and_filters_safe_hd_videos() {
        assert_eq!(expand_anime_search_tags("麻枝准 风景"), "clannad background_animation rating:s");
        let payload = serde_json::json!([
            {
                "id": 1001,
                "tags": "clannad snow kyoto_animation",
                "file_url": "https://www.sakugabooru.com/data/low.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/low.jpg",
                "width": 640,
                "height": 360,
                "file_size": 500000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1002,
                "tags": "clannad sakura character_acting",
                "file_url": "https://www.sakugabooru.com/data/hd.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/hd.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 4200000,
                "file_ext": "mp4",
                "rating": "s"
            },
            {
                "id": 1003,
                "tags": "explicit",
                "file_url": "https://www.sakugabooru.com/data/q.mp4",
                "preview_url": "https://www.sakugabooru.com/data/preview/q.jpg",
                "width": 1920,
                "height": 1080,
                "file_size": 3000000,
                "file_ext": "mp4",
                "rating": "q"
            }
        ]);

        let (clips, filtered_low) = parse_sakugabooru_posts(&payload, 720);
        assert_eq!(filtered_low, 1);
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].id, "sb-1002");
        assert_eq!(clips[0].quality_tier, "1080P+");
        assert_eq!(clips[0].width, 1920);
    }
}
