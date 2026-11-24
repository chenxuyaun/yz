//! 对话内图生视频、状态跨重启恢复、取消口径与续改（Chat-First Batch 2）：
//! - 复用 `muse_video.rs` 提交/轮询/流式落盘下载，不平行造视频后端；
//! - 复用 `dialogue_media.rs` 的会话目标解析、会话隔离与付费路径写前幂等账本；
//! - 独立持久化 `saios/dialogue-video-jobs.json` 保存 local_job_id、upstream_job_id、源图引用、冻结参数与所属会话/消息，
//!   切会话、刷新或进程重启后继续轮询同一上游任务，成片只回填原会话；
//! - 参数按真实能力校验（超长秒数/不支持比例先给可选值确认；无配置给简短设置入口；受控监督模式走 `agent_os_gate`）；
//! - 区分取消状态（已请求取消 / 服务不支持取消 / 已取消）与下载失败（支持断点重下载不重新下单）；
//! - 续改支持对已有视频说「镜头再慢一点」，在 i2v 通道下明确基于原图+新指令重做一版，原视频完好保留。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::dialogue_media::{
    claim_media_idempotency, collect_thread_candidates, finish_media_idempotency_failed,
    finish_media_idempotency_submitted, format_media_label,
    looks_like_pure_question_or_discussion, looks_like_video_domain, new_msg_id, next_batch_no,
    now_secs, parse_ordinal_reference, parse_requested_ratio, resolve_image_target_in_thread,
    validate_attached_images_for_thread, wait_for_inflight_idempotency, IdempotencyClaim,
    TargetLookup,
};
use crate::muse_video::{self, MusePollOutcome, MuseVideoCancelOutcome};
use crate::saios_store::{
    update_dialogue_store, DialogueEditTarget, DialogueMediaItem, DialogueMessage, DialogueThread,
};
use crate::AppState;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogueVideoJobRecord {
    pub local_job_id: String,
    pub upstream_job_id: String,
    pub thread_id: String,
    pub message_id: String,
    pub media_id: String,
    pub source_image_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_media_id: Option<String>,
    pub prompt: String,
    pub duration_secs: u32,
    pub ratio: String,
    pub landscape: bool,
    pub provider_label: String,
    /// "i2v" | "i2v_redo"
    pub generation_mode: String,
    /// "pending" | "running" | "done" | "failed" | "cancelled" | "download_failed" | "reconcile_pending"
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancel_state: Option<String>,
    #[serde(default)]
    pub initiated_target_revision: u64,
    #[serde(default)]
    pub batch_no: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub idempotency_key: Option<String>,
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct DialogueVideoLedger {
    jobs: Vec<DialogueVideoJobRecord>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatVideoSubmitArgs {
    pub thread_id: String,
    pub content: String,
    #[serde(default)]
    pub attached_images: Vec<String>,
    #[serde(default)]
    pub attached_label: Option<String>,
    #[serde(default)]
    pub attached_message_id: Option<String>,
    #[serde(default)]
    pub attached_media_id: Option<String>,
    /// 用户点击「按 5 秒 / 按 10 秒确认生成」时传入明确覆盖值
    #[serde(default)]
    pub duration_secs: Option<u32>,
    #[serde(default)]
    pub ratio: Option<String>,
    #[serde(default)]
    pub idempotency_key: Option<String>,
    #[serde(default)]
    pub force_video: bool,
}

fn video_ledger_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn video_ledger_path(root: &Path) -> PathBuf {
    crate::dsh_bridge::saios_dir(root).join("dialogue-video-jobs.json")
}

fn load_video_ledger(path: &Path) -> DialogueVideoLedger {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<DialogueVideoLedger>(&s).ok())
        .unwrap_or_default()
}

fn save_video_ledger(path: &Path, ledger: &DialogueVideoLedger) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建视频任务账本目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(ledger)
        .map_err(|e| format!("序列化视频任务账本失败：{e}"))?;
    crate::write_text_atomic(path, &text).map_err(|e| format!("写入视频任务账本失败：{e}"))
}

fn update_video_ledger<R>(
    root: &Path,
    mutator: impl FnOnce(&mut DialogueVideoLedger) -> Result<R, String>,
) -> Result<R, String> {
    let _guard = video_ledger_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let path = video_ledger_path(root);
    let _file_lock = crate::store_lock::FileLock::acquire(&path)?;
    let mut ledger = load_video_ledger(&path);
    let out = mutator(&mut ledger)?;
    save_video_ledger(&path, &ledger)?;
    Ok(out)
}

// ── 参数与意图解析 ──────────────────────────────────────────────────────────

/// 解析用户请求的秒数（优先显式参数，其次阿拉伯数字「5秒/15秒/30s」，其次中文数字「五秒/十秒」）。
/// 返回 `(requested_secs, explicit_from_user)`；未指定时默认 `(5, false)`。
pub fn parse_requested_video_duration(text: &str, explicit_override: Option<u32>) -> (u32, bool) {
    if let Some(d) = explicit_override {
        return (d, true);
    }
    let lower = text.to_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i].is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let num_str: String = chars[start..i].iter().collect();
            let mut j = i;
            while j < chars.len() && chars[j].is_whitespace() {
                j += 1;
            }
            if j < chars.len() && (chars[j] == '秒' || chars[j] == 's') {
                if let Ok(val) = num_str.parse::<u32>() {
                    return (val, true);
                }
            }
        } else {
            i += 1;
        }
    }
    let zh_pairs: &[(&str, u32)] = &[
        ("三十秒", 30),
        ("二十秒", 20),
        ("十五秒", 15),
        ("十二秒", 12),
        ("十秒", 10),
        ("八秒", 8),
        ("六秒", 6),
        ("五秒", 5),
        ("四秒", 4),
        ("三秒", 3),
    ];
    for (kw, secs) in zh_pairs {
        if text.contains(kw) {
            return (*secs, true);
        }
    }
    (5, false)
}

/// 检查用户是否明确提出了当前服务不支持的比例（如 21:9 / 4:3 / 1:1 强制视频比例）。
fn detect_unsupported_video_ratio(text: &str, explicit_override: Option<&str>) -> Option<String> {
    if let Some(r) = explicit_override {
        if !r.trim().is_empty() && !matches!(r.trim(), "16:9" | "9:16") {
            return Some(r.trim().to_owned());
        }
        return None;
    }
    for unsupported in ["21:9", "4:3", "3:2", "2:3"] {
        if text.contains(unsupported) {
            return Some(unsupported.to_owned());
        }
    }
    None
}

/// 推断视频输出比例（`16:9` 或 `9:16`）。
fn resolve_video_ratio(text: &str, explicit_override: Option<&str>, source_ratio: Option<&str>) -> (String, bool) {
    if let Some(r) = explicit_override.map(str::trim).filter(|s| !s.is_empty()) {
        let is_land = r != "9:16";
        return (if is_land { "16:9" } else { "9:16" }.to_owned(), is_land);
    }
    let parsed = parse_requested_ratio(text, None);
    if text.contains("竖屏") || text.contains("竖版") || text.contains("9:16") || text.contains("小红书") || text.contains("抖音") {
        return ("9:16".to_owned(), false);
    }
    if text.contains("横屏") || text.contains("横版") || text.contains("宽屏") || text.contains("16:9") {
        return ("16:9".to_owned(), true);
    }
    if parsed == "9:16" || matches!(source_ratio, Some("3:4" | "2:3" | "9:16")) {
        return ("9:16".to_owned(), false);
    }
    ("16:9".to_owned(), true)
}

/// 当当前编辑目标是视频时，识别对视频的短句追改（「镜头再慢一点」「再慢一点」「换成拉远镜头」「节奏慢些」「把刚才的视频重做一版」）。
pub fn looks_like_video_followup(text: &str, thread: &DialogueThread) -> bool {
    let t = text.trim();
    if t.is_empty() || looks_like_pure_question_or_discussion(t) {
        return false;
    }
    let active_is_video = thread
        .active_edit_target
        .as_ref()
        .is_some_and(|tgt| tgt.kind == "video");
    let has_any_video = thread
        .messages
        .iter()
        .any(|m| m.media.iter().any(|it| it.kind == "video"));
    if !active_is_video && !has_any_video {
        return false;
    }

    let motion_words = [
        "镜头", "慢一点", "快一点", "更慢", "更快", "拉远", "推近", "推进",
        "运镜", "摇镜", "环绕", "平移", "节奏", "动作", "动态", "视频", "这段",
    ];
    if active_is_video && motion_words.iter().any(|k| t.contains(k)) {
        return true;
    }
    // 即使 active 不是 video，用户明确提到「刚才的视频 / 这个视频 / 镜头再慢一点」
    (t.contains("视频") || t.contains("镜头") || t.contains("运镜"))
        && ["慢", "快", "换", "改", "重做", "再", "拉远", "推近", "调整"]
            .iter()
            .any(|k| t.contains(k))
}

fn find_latest_video_in_thread(
    thread: &DialogueThread,
) -> Option<(&DialogueMessage, &DialogueMediaItem)> {
    if let Some(ref active) = thread.active_edit_target {
        if active.kind == "video" {
            if let Some(msg) = thread.messages.iter().find(|m| m.id == active.message_id) {
                if let Some(it) = msg.media.iter().find(|i| i.id == active.media_id && i.kind == "video") {
                    return Some((msg, it));
                }
            }
        }
    }
    for msg in thread.messages.iter().rev() {
        if let Some(it) = msg.media.iter().rev().find(|i| i.kind == "video") {
            return Some((msg, it));
        }
    }
    None
}

// ── 对话图生视频提交入口 ────────────────────────────────────────────────────

pub fn try_submit_chat_video(app: &AppState, args: ChatVideoSubmitArgs) -> Result<Value, String> {
    let root = app.data.root();

    // 提交前先同步一次会话媒体，确保刚生成的图片可被立刻用来出视频
    let _ = crate::dialogue_media::sync_dialogue_media(app, Some(&args.thread_id));

    let all_threads = crate::saios_store::dialogue_list(root).threads;
    let thread = all_threads
        .iter()
        .find(|t| t.id == args.thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{}", args.thread_id))?
        .clone();

    let trimmed = args.content.trim();
    if !args.force_video && looks_like_pure_question_or_discussion(trimmed) {
        return Ok(json!({ "handled": false }));
    }

    let is_video_followup = looks_like_video_followup(trimmed, &thread);
    let is_explicit_video = args.force_video || looks_like_video_domain(trimmed);
    if !is_explicit_video && !is_video_followup {
        return Ok(json!({ "handled": false }));
    }

    // 1. 校验显式附带图片的会话隔离
    if !args.attached_images.is_empty() {
        if let Err(err) = validate_attached_images_for_thread(
            root,
            &all_threads,
            &thread,
            &args.attached_images,
        ) {
            if err.starts_with("FILE_MISSING::") {
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": true,
                    "message": err.trim_start_matches("FILE_MISSING::"),
                    "candidates": collect_thread_candidates(&thread, "image", true)
                        .into_iter()
                        .filter(|c| !c.file_missing && c.status == "done")
                        .collect::<Vec<_>>(),
                    "threads": all_threads,
                }));
            }
            return Err(err);
        }
    }

    // 2. 锁定源图（区分「从图片做视频 i2v」与「基于已有视频继续修改 i2v_redo」）
    let mut generation_mode = "i2v".to_owned();
    let mut effective_prompt = trimmed.to_owned();
    let source_image_path: String;
    let source_label: String;
    let source_message_id: Option<String>;
    let source_media_id: Option<String>;
    let mut source_ratio_hint: Option<String> = None;

    let ordinal = parse_ordinal_reference(trimmed);
    let wants_explicit_image = ordinal.is_some_and(|o| o >= 1) || !args.attached_images.is_empty();

    if is_video_followup && !wants_explicit_image {
        if let Some((prev_msg, prev_vid)) = find_latest_video_in_thread(&thread) {
            let Some(ref orig_img) = prev_vid.source_image_path else {
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "message": "原视频未记录源图路径，请先点选一张图片再重新生成视频。",
                    "candidates": collect_thread_candidates(&thread, "image", true),
                    "threads": all_threads,
                }));
            };
            if !Path::new(orig_img).is_file() {
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": true,
                    "message": "原视频引用的源图文件已不在本地磁盘，请重新选择一张可用图片再生成新版本。",
                    "candidates": collect_thread_candidates(&thread, "image", true)
                        .into_iter()
                        .filter(|c| !c.file_missing && c.status == "done")
                        .collect::<Vec<_>>(),
                    "threads": all_threads,
                }));
            }
            generation_mode = "i2v_redo".to_owned();
            source_image_path = orig_img.clone();
            let prev_lbl = prev_vid
                .source_label
                .clone()
                .unwrap_or_else(|| format_media_label(prev_msg, prev_vid, prev_vid.batch_no));
            source_label = format!("原图重做（{}）", prev_lbl);
            source_message_id = Some(prev_msg.id.clone());
            source_media_id = Some(prev_vid.id.clone());
            source_ratio_hint = Some(prev_vid.ratio.clone());
            // 保留上一版运镜上下文并叠加本轮新指令
            effective_prompt = format!("{}；本轮修改：{}", prev_vid.prompt, trimmed);
        } else {
            return Ok(json!({ "handled": false }));
        }
    } else if !args.attached_images.is_empty() && ordinal.filter(|&o| o >= 1).is_none() {
        source_image_path = args.attached_images[0].clone();
        source_label = args
            .attached_label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "所选参考图".to_owned());
        source_message_id = args.attached_message_id.clone();
        source_media_id = args.attached_media_id.clone();
    } else {
        match resolve_image_target_in_thread(&thread, trimmed, ordinal, true) {
            TargetLookup::Found(tgt) => {
                source_image_path = tgt.file_path;
                source_label = tgt.label;
                source_message_id = Some(tgt.message_id);
                source_media_id = Some(tgt.media_id);
                source_ratio_hint = Some(tgt.ratio);
            }
            TargetLookup::Ambiguous {
                reason,
                candidates,
                file_missing,
            } => {
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "fileMissing": file_missing,
                    "pendingVideo": true,
                    "message": reason,
                    "candidates": candidates,
                    "threads": all_threads,
                }));
            }
            TargetLookup::Missing => {
                return Ok(json!({
                    "handled": true,
                    "needsClarification": true,
                    "pendingVideo": true,
                    "message": "当前对话里还没有可转成视频的图片。请先让我画一张图，或左下角传一张参考图，再说「把这张做成 5 秒视频」。",
                    "candidates": [],
                    "threads": all_threads,
                }));
            }
        }
    }

    // 3. 核对视频服务配置（未配置时给简短配置入口，不崩不瞎猜）
    let Some(config) = crate::resolve_muse_video_config(root) else {
        return Ok(json!({
            "handled": true,
            "needsConfig": true,
            "configTarget": "settings",
            "sourceImagePath": source_image_path,
            "sourceLabel": source_label,
            "message": "还没有配置图生视频服务。请前往「系统设置 → 模型中心」添加一个视频生成服务（支持 muse2api / OpenAI 兼容视频接口）后再继续。",
            "threads": all_threads,
        }));
    };

    // 4. 按真实能力核对时长与比例（超范围先返回可选值等用户确认，绝不静默截断扣费）
    let (requested_duration, _) = parse_requested_video_duration(trimmed, args.duration_secs);
    if requested_duration == 0 || requested_duration > muse_video::MAX_DURATION_SECS {
        return Ok(json!({
            "handled": true,
            "needsConfirmation": true,
            "unsupportedParam": "duration",
            "requestedDuration": requested_duration,
            "maxDuration": muse_video::MAX_DURATION_SECS,
            "supportedDurations": [5, 10],
            "providerLabel": config.label,
            "sourceImagePath": source_image_path,
            "sourceLabel": source_label,
            "sourceMessageId": source_message_id,
            "sourceMediaId": source_media_id,
            "message": format!(
                "当前视频服务（{}）支持 1–{} 秒，暂不支持 {} 秒。请确认改为 5 秒或 {} 秒后再提交。",
                config.label,
                muse_video::MAX_DURATION_SECS,
                requested_duration,
                muse_video::MAX_DURATION_SECS
            ),
            "threads": all_threads,
        }));
    }

    if let Some(bad_ratio) = detect_unsupported_video_ratio(trimmed, args.ratio.as_deref()) {
        return Ok(json!({
            "handled": true,
            "needsConfirmation": true,
            "unsupportedParam": "ratio",
            "requestedRatio": bad_ratio,
            "supportedRatios": ["16:9", "9:16"],
            "providerLabel": config.label,
            "sourceImagePath": source_image_path,
            "sourceLabel": source_label,
            "sourceMessageId": source_message_id,
            "sourceMediaId": source_media_id,
            "message": format!(
                "当前视频服务（{}）仅支持 16:9 横屏与 9:16 竖屏，暂不支持 {}。请选择 16:9 或 9:16 后确认提交。",
                config.label, bad_ratio
            ),
            "threads": all_threads,
        }));
    }

    let (ratio, landscape) = resolve_video_ratio(
        trimmed,
        args.ratio.as_deref(),
        source_ratio_hint.as_deref(),
    );

    // 5. 遵循已启用的 Agent OS 监督/暂停/审批闸门（默认 Monitored 放行；Supervised/Manual 或已暂停时拦住并提示）
    if let Err(gate_err) =
        crate::saios_store::agent_os_gate(root, "video-agent", "dialogue_video_submit", true)
    {
        return Ok(json!({
            "handled": true,
            "needsApproval": true,
            "providerLabel": config.label,
            "sourceImagePath": source_image_path,
            "sourceLabel": source_label,
            "durationSecs": requested_duration,
            "ratio": ratio,
            "message": format!("视频生成已受监督策略保护：{gate_err}"),
            "threads": all_threads,
        }));
    }

    // 6. 权威写前幂等占位（防并发、回执丢失、重启重复下单）
    let idem_clean = args
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if let Some(ref idem) = idem_clean {
        if let Some(existing_msg) = thread
            .messages
            .iter()
            .find(|m| m.role == "assistant" && m.idempotency_key.as_deref() == Some(idem.as_str()))
        {
            return Ok(json!({
                "handled": true,
                "deduped": true,
                "threadId": args.thread_id,
                "messageId": existing_msg.id,
                "jobIds": existing_msg.media.iter().map(|it| it.id.clone()).collect::<Vec<_>>(),
                "upstreamJobIds": existing_msg.media.iter().filter_map(|it| it.upstream_job_id.clone()).collect::<Vec<_>>(),
                "threads": all_threads,
            }));
        }

        match claim_media_idempotency(root, &args.thread_id, idem, "video")? {
            IdempotencyClaim::Claimed => {}
            IdempotencyClaim::AlreadySubmitted(entry) => {
                let latest = crate::saios_store::dialogue_list(root).threads;
                return Ok(json!({
                    "handled": true,
                    "deduped": true,
                    "threadId": args.thread_id,
                    "messageId": entry.message_id,
                    "jobIds": entry.job_ids,
                    "upstreamJobIds": entry.upstream_job_ids,
                    "threads": latest,
                }));
            }
            IdempotencyClaim::InFlight(_) => {
                let waited = wait_for_inflight_idempotency(
                    root,
                    &args.thread_id,
                    idem,
                    Duration::from_millis(2000),
                );
                let latest = crate::saios_store::dialogue_list(root).threads;
                return Ok(json!({
                    "handled": true,
                    "deduped": true,
                    "inFlight": waited.as_ref().map(|e| e.status == "claiming").unwrap_or(true),
                    "threadId": args.thread_id,
                    "messageId": waited.as_ref().and_then(|e| e.message_id.clone()),
                    "jobIds": waited.as_ref().map(|e| e.job_ids.clone()).unwrap_or_default(),
                    "upstreamJobIds": waited.map(|e| e.upstream_job_ids).unwrap_or_default(),
                    "threads": latest,
                }));
            }
            IdempotencyClaim::ReconcileNeeded(entry) => {
                // 提交中途断线/崩溃：先查视频任务账本与会话，绝不重复提交
                let ledger = load_video_ledger(&video_ledger_path(root));
                if let Some(rec) = ledger
                    .jobs
                    .iter()
                    .find(|j| j.thread_id == args.thread_id && j.idempotency_key.as_deref() == Some(idem.as_str()))
                {
                    let _ = finish_media_idempotency_submitted(
                        root,
                        &args.thread_id,
                        idem,
                        &rec.message_id,
                        &[rec.local_job_id.clone()],
                        &[rec.upstream_job_id.clone()],
                    );
                    let latest = crate::saios_store::dialogue_list(root).threads;
                    return Ok(json!({
                        "handled": true,
                        "deduped": true,
                        "reconciled": true,
                        "threadId": args.thread_id,
                        "messageId": rec.message_id,
                        "jobIds": [rec.local_job_id],
                        "upstreamJobIds": [rec.upstream_job_id],
                        "threads": latest,
                    }));
                }
                let latest = crate::saios_store::dialogue_list(root).threads;
                return Ok(json!({
                    "handled": true,
                    "reconcilePending": true,
                    "deduped": true,
                    "threadId": args.thread_id,
                    "message": format!(
                        "检测到上次视频提交（{}）在等待上游回执时发生中断，已拦截自动重发以防重复计费。请先刷新/对账确认后再决定是否发起新任务。",
                        entry.idempotency_key
                    ),
                    "threads": latest,
                }));
            }
        }
    }

    // 7. 调用复用视频服务提交图生视频任务
    let upstream = match muse_video::submit(
        &config,
        &effective_prompt,
        requested_duration,
        landscape,
        Some(Path::new(&source_image_path)),
    ) {
        Ok(job) => job,
        Err(err) => {
            if let Some(ref idem) = idem_clean {
                finish_media_idempotency_failed(root, &args.thread_id, idem, &err);
            }
            if err.contains("HTTP 401") || err.contains("HTTP 403") {
                return Err(format!("PERMISSION_DENIED::{err}"));
            }
            return Err(err);
        }
    };

    let now = now_secs();
    let local_job_id = new_msg_id("vid");
    let assistant_msg_id = new_msg_id("msg-v");
    let batch_no = next_batch_no(&thread, "video");
    let initiated_rev = thread.target_revision;
    let initial_status = if matches!(upstream.status.as_str(), "running" | "in_progress") {
        "running"
    } else {
        "pending"
    };

    // 先持久化视频任务账本 + 幂等账本，再写入对话（即使会话写入异常也不丢失上游任务 ID）
    let job_record = DialogueVideoJobRecord {
        local_job_id: local_job_id.clone(),
        upstream_job_id: upstream.id.clone(),
        thread_id: args.thread_id.clone(),
        message_id: assistant_msg_id.clone(),
        media_id: local_job_id.clone(),
        source_image_path: source_image_path.clone(),
        source_label: Some(source_label.clone()),
        source_message_id: source_message_id.clone(),
        source_media_id: source_media_id.clone(),
        prompt: effective_prompt.clone(),
        duration_secs: requested_duration,
        ratio: ratio.clone(),
        landscape,
        provider_label: config.label.clone(),
        generation_mode: generation_mode.clone(),
        status: initial_status.to_owned(),
        file_path: None,
        progress: None,
        error: None,
        cancel_state: None,
        initiated_target_revision: initiated_rev,
        batch_no,
        idempotency_key: idem_clean.clone(),
        created_at: now,
        updated_at: now,
    };

    update_video_ledger(root, |ledger| {
        ledger.jobs.insert(0, job_record.clone());
        if ledger.jobs.len() > 300 {
            ledger.jobs.truncate(300);
        }
        Ok(())
    })?;

    if let Some(ref idem) = idem_clean {
        let _ = finish_media_idempotency_submitted(
            root,
            &args.thread_id,
            idem,
            &assistant_msg_id,
            &[local_job_id.clone()],
            &[upstream.id.clone()],
        );
    }

    let user_msg = DialogueMessage {
        id: new_msg_id("msg-u"),
        role: "user".to_owned(),
        content: trimmed.to_owned(),
        created_at: now,
        idempotency_key: idem_clean.clone(),
        attached_images: vec![source_image_path.clone()],
        ..Default::default()
    };

    let media_item = DialogueMediaItem {
        id: local_job_id.clone(),
        index: 1,
        kind: "video".to_owned(),
        status: initial_status.to_owned(),
        file_path: None,
        prompt: effective_prompt.clone(),
        ratio: ratio.clone(),
        long_edge: if landscape { 1280 } else { 720 },
        source_image_path: Some(source_image_path.clone()),
        source_label: Some(source_label.clone()),
        source_message_id: source_message_id.clone(),
        source_media_id: source_media_id.clone(),
        edit_instruction: Some(trimmed.to_owned()),
        batch_no,
        initiated_target_revision: initiated_rev,
        upstream_job_id: Some(upstream.id.clone()),
        provider_label: Some(config.label.clone()),
        duration_secs: Some(requested_duration),
        progress: None,
        mime_type: Some("video/mp4".to_owned()),
        cancel_state: None,
        generation_mode: Some(generation_mode.clone()),
        file_missing: false,
        error: None,
    };

    let reply_text = if generation_mode == "i2v_redo" {
        format!(
            "当前视频服务（{}）支持图生视频，已基于{}按新指令重做一版（{} 秒 · {}），原视频已保留；生成完成后会直接出现在下方播放。",
            config.label, source_label, requested_duration, ratio
        )
    } else {
        format!(
            "已使用{}发起 {} 秒视频生成（{} · {}），完成后会直接在这里播放。",
            source_label, requested_duration, ratio, config.label
        )
    };

    let assistant_msg = DialogueMessage {
        id: assistant_msg_id.clone(),
        role: "assistant".to_owned(),
        content: reply_text,
        model: config.label.clone(),
        created_at: now,
        intent: Some("chat_video_gen".to_owned()),
        delivery_status: Some("running".to_owned()),
        idempotency_key: idem_clean,
        media: vec![media_item],
        ..Default::default()
    };

    let updated_threads = update_dialogue_store(root, |store| {
        let Some(t) = store.threads.iter_mut().find(|t| t.id == args.thread_id) else {
            return Err(format!("THREAD_NOT_FOUND::找不到会话：{}", args.thread_id));
        };
        if t.title == "新对话" || t.title.contains("默认工作会话") {
            let short: String = trimmed.chars().take(22).collect();
            if !short.is_empty() {
                t.title = short;
            }
        }
        t.messages.push(user_msg);
        t.messages.push(assistant_msg);
        t.updated_at = now;
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "handled": true,
        "threadId": args.thread_id,
        "messageId": assistant_msg_id,
        "jobIds": [local_job_id],
        "upstreamJobIds": [upstream.id],
        "generationMode": generation_mode,
        "durationSecs": requested_duration,
        "ratio": ratio,
        "sourceLabel": source_label,
        "sourceImagePath": source_image_path,
        "threads": updated_threads,
    }))
}

// ── 轮询同步、跨重启恢复、取消与断点重新下载 ────────────────────────────────

/// 轮询所有未落定的对话视频任务（严格按 `rec.thread_id` 回填原会话，切会话/重启不串线）。
pub fn sync_dialogue_videos(root: &Path, thread_id: Option<&str>) -> Result<Value, String> {
    let ledger = load_video_ledger(&video_ledger_path(root));
    let active_jobs: Vec<DialogueVideoJobRecord> = ledger
        .jobs
        .iter()
        .filter(|j| {
            let in_scope = thread_id.map(|tid| j.thread_id == tid).unwrap_or(true);
            in_scope && matches!(j.status.as_str(), "pending" | "running" | "reconcile_pending")
        })
        .cloned()
        .collect();

    if active_jobs.is_empty() {
        return Ok(json!({
            "changed": false,
            "pendingCount": 0,
        }));
    }

    let config = crate::resolve_muse_video_config(root);
    let videos_dir = root.join("videos");
    let now = now_secs();
    let mut updates: HashMap<String, DialogueVideoJobRecord> = HashMap::new();
    let mut pending_count: usize = 0;

    for mut rec in active_jobs {
        let Some(ref cfg) = config else {
            rec.status = "reconcile_pending".to_owned();
            rec.error = Some("当前未检测到视频服务配置，恢复配置后可继续查询此任务，请勿重复提交。".to_owned());
            rec.updated_at = now;
            pending_count += 1;
            updates.insert(rec.local_job_id.clone(), rec);
            continue;
        };

        match muse_video::poll_detailed(cfg, &videos_dir, &rec.upstream_job_id) {
            Ok(MusePollOutcome::Queued) => {
                rec.status = "pending".to_owned();
                rec.error = None;
                rec.updated_at = now;
                pending_count += 1;
            }
            Ok(MusePollOutcome::Running(prog)) => {
                rec.status = "running".to_owned();
                rec.progress = prog;
                rec.error = None;
                rec.updated_at = now;
                pending_count += 1;
            }
            Ok(MusePollOutcome::Succeeded { path }) => {
                if Path::new(&path).is_file() {
                    rec.status = "done".to_owned();
                    rec.file_path = Some(path);
                    rec.progress = Some(100);
                    rec.error = None;
                } else {
                    rec.status = "download_failed".to_owned();
                    rec.file_path = None;
                    rec.error = Some("上游已完成但本地视频文件未就绪，请点击重新下载。".to_owned());
                }
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::DownloadFailed { error, .. }) => {
                rec.status = "download_failed".to_owned();
                rec.file_path = None;
                rec.error = Some(format!("成片下载失败（任务已在上游生成，可重试下载而无需重算）：{error}"));
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::Failed(reason)) => {
                rec.status = "failed".to_owned();
                rec.error = Some(reason);
                rec.updated_at = now;
            }
            Ok(MusePollOutcome::Cancelled) => {
                rec.status = "cancelled".to_owned();
                rec.cancel_state = Some("cancelled".to_owned());
                rec.error = None;
                rec.updated_at = now;
            }
            Err(err) => {
                if err.contains("HTTP 401") || err.contains("HTTP 403") {
                    rec.status = "reconcile_pending".to_owned();
                    rec.error = Some(format!("权限校验失败，暂无法查询上游状态：{err}"));
                } else {
                    rec.status = "reconcile_pending".to_owned();
                    rec.error = Some(format!("暂时无法查询上游状态（将稍后对账，请勿重复提交）：{err}"));
                }
                rec.updated_at = now;
                pending_count += 1;
            }
        }
        updates.insert(rec.local_job_id.clone(), rec);
    }

    // 写回视频任务账本
    update_video_ledger(root, |l| {
        for slot in &mut l.jobs {
            if let Some(updated) = updates.get(&slot.local_job_id) {
                *slot = updated.clone();
            }
        }
        Ok(())
    })?;

    // 严格按每个 rec.thread_id + rec.message_id + rec.media_id 回填 dialogues.json
    let mut changed = false;
    let threads = update_dialogue_store(root, |store| {
        for thread in &mut store.threads {
            let current_rev = thread.target_revision;
            let mut auto_target: Option<DialogueEditTarget> = None;

            for msg in &mut thread.messages {
                let mut touched_msg = false;
                for item in &mut msg.media {
                    if item.kind != "video" {
                        continue;
                    }
                    if let Some(rec) = updates.get(&item.id) {
                        if rec.thread_id != thread.id {
                            continue;
                        }
                        let prev_status = item.status.clone();
                        if item.status != rec.status {
                            item.status = rec.status.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.file_path != rec.file_path {
                            item.file_path = rec.file_path.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.progress != rec.progress {
                            item.progress = rec.progress;
                            changed = true;
                        }
                        if item.error != rec.error {
                            item.error = rec.error.clone();
                            changed = true;
                            touched_msg = true;
                        }
                        if item.cancel_state != rec.cancel_state {
                            item.cancel_state = rec.cancel_state.clone();
                            changed = true;
                        }
                        if rec.status == "done" {
                            item.file_missing = item
                                .file_path
                                .as_deref()
                                .map(|p| !Path::new(p).is_file())
                                .unwrap_or(true);
                            if prev_status != "done"
                                && !item.file_missing
                                && item.initiated_target_revision == current_rev
                            {
                                auto_target = Some(DialogueEditTarget {
                                    message_id: msg.id.clone(),
                                    media_id: item.id.clone(),
                                    kind: "video".to_owned(),
                                    index: item.index,
                                    label: format!("视频 v{}", item.batch_no.max(1)),
                                    file_path: item.file_path.clone(),
                                    revision: current_rev,
                                    updated_at: now,
                                });
                            }
                        }
                    }
                }
                if touched_msg {
                    let has_pending = msg.media.iter().any(|it| {
                        matches!(it.status.as_str(), "pending" | "running")
                    });
                    let has_reconcile = msg
                        .media
                        .iter()
                        .any(|it| it.status == "reconcile_pending");
                    let has_done = msg
                        .media
                        .iter()
                        .any(|it| it.status == "done" && it.file_path.is_some() && !it.file_missing);
                    let next_delivery = if has_pending {
                        "running"
                    } else if has_reconcile {
                        "reconcile_pending"
                    } else if has_done {
                        "artifact_saved"
                    } else {
                        "failed"
                    };
                    if msg.delivery_status.as_deref() != Some(next_delivery) {
                        msg.delivery_status = Some(next_delivery.to_owned());
                        changed = true;
                    }
                }
            }

            if let Some(next_tgt) = auto_target {
                if thread.target_revision == next_tgt.revision {
                    thread.active_edit_target = Some(next_tgt);
                    changed = true;
                }
            }
        }
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "changed": changed,
        "pendingCount": pending_count,
        "threads": threads,
    }))
}

/// 统一取消对话内的图片或视频任务，并诚实区分：
/// - `cancelled`（已取消）
/// - `cancel_requested`（已请求取消，等待上游落定）
/// - `unsupported`（当前视频服务不支持取消）
pub fn cancel_dialogue_media(
    app: &AppState,
    thread_id: &str,
    media_id: &str,
) -> Result<Value, String> {
    let root = app.data.root();
    let threads = crate::saios_store::dialogue_list(root).threads;
    let thread = threads
        .iter()
        .find(|t| t.id == thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{thread_id}"))?;

    let item = thread
        .messages
        .iter()
        .flat_map(|m| m.media.iter())
        .find(|it| it.id == media_id)
        .ok_or_else(|| "MEDIA_NOT_FOUND::当前会话中找不到该媒体任务。".to_owned())?
        .clone();

    if item.kind != "video" {
        crate::cancel_job_of(app, media_id)?;
        let synced = crate::dialogue_media::sync_dialogue_media(app, Some(thread_id))?;
        return Ok(json!({
            "cancelState": "cancelled",
            "message": "已取消生图任务",
            "threads": synced["threads"],
        }));
    }

    let Some(upstream_id) = item.upstream_job_id.as_deref() else {
        return Err("缺少上游视频任务 ID，无法发起取消。".to_owned());
    };
    let config = crate::resolve_muse_video_config(root)
        .ok_or_else(|| "还没有配置视频服务，无法联系上游取消任务。".to_owned())?;

    let outcome = muse_video::cancel(&config, upstream_id)?;
    let (cancel_state, new_status, msg_text) = match outcome {
        MuseVideoCancelOutcome::Cancelled => ("cancelled", Some("cancelled"), "已取消视频任务".to_owned()),
        MuseVideoCancelOutcome::CancelRequested => {
            ("cancel_requested", None, "已向上游请求取消，等待上游确认。".to_owned())
        }
        MuseVideoCancelOutcome::Unsupported(reason) => ("unsupported", None, reason),
    };

    let _ = update_video_ledger(root, |ledger| {
        if let Some(rec) = ledger
            .jobs
            .iter_mut()
            .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
        {
            rec.cancel_state = Some(cancel_state.to_owned());
            if let Some(st) = new_status {
                rec.status = st.to_owned();
            }
            rec.updated_at = now_secs();
        }
        Ok(())
    });

    let updated_threads = update_dialogue_store(root, |store| {
        if let Some(t) = store.threads.iter_mut().find(|t| t.id == thread_id) {
            for m in &mut t.messages {
                for it in &mut m.media {
                    if it.id == media_id {
                        it.cancel_state = Some(cancel_state.to_owned());
                        if let Some(st) = new_status {
                            it.status = st.to_owned();
                            m.delivery_status = Some("cancelled".to_owned());
                        } else if cancel_state == "cancel_requested" {
                            m.delivery_status = Some("cancel_requested".to_owned());
                        }
                    }
                }
            }
        }
        Ok(store.threads.clone())
    })?;

    Ok(json!({
        "cancelState": cancel_state,
        "message": msg_text,
        "threads": updated_threads,
    }))
}

/// 当视频已在上游生成成功但下载失败或本地文件丢失时，沿用原 `upstream_job_id` 重新下载，绝不重发新任务。
pub fn retry_dialogue_video_download(
    root: &Path,
    thread_id: &str,
    media_id: &str,
) -> Result<Value, String> {
    let threads = crate::saios_store::dialogue_list(root).threads;
    let thread = threads
        .iter()
        .find(|t| t.id == thread_id)
        .ok_or_else(|| format!("THREAD_NOT_FOUND::找不到会话：{thread_id}"))?;
    let item = thread
        .messages
        .iter()
        .flat_map(|m| m.media.iter())
        .find(|it| it.id == media_id && it.kind == "video")
        .ok_or_else(|| "MEDIA_NOT_FOUND::当前会话中找不到该视频记录。".to_owned())?
        .clone();

    let Some(upstream_id) = item.upstream_job_id.as_deref() else {
        return Err("缺少上游视频任务 ID，无法断点重新下载。".to_owned());
    };
    let config = crate::resolve_muse_video_config(root)
        .ok_or_else(|| "还没有配置视频服务，无法重新下载成片。".to_owned())?;
    let videos_dir = root.join("videos");

    match muse_video::poll_detailed(&config, &videos_dir, upstream_id)? {
        MusePollOutcome::Succeeded { path } if Path::new(&path).is_file() => {
            let now = now_secs();
            let _ = update_video_ledger(root, |ledger| {
                if let Some(rec) = ledger
                    .jobs
                    .iter_mut()
                    .find(|j| j.local_job_id == media_id && j.thread_id == thread_id)
                {
                    rec.status = "done".to_owned();
                    rec.file_path = Some(path.clone());
                    rec.error = None;
                    rec.progress = Some(100);
                    rec.updated_at = now;
                }
                Ok(())
            });
            let updated_threads = update_dialogue_store(root, |store| {
                if let Some(t) = store.threads.iter_mut().find(|t| t.id == thread_id) {
                    for m in &mut t.messages {
                        for it in &mut m.media {
                            if it.id == media_id {
                                it.status = "done".to_owned();
                                it.file_path = Some(path.clone());
                                it.file_missing = false;
                                it.error = None;
                                it.progress = Some(100);
                                m.delivery_status = Some("artifact_saved".to_owned());
                            }
                        }
                    }
                }
                Ok(store.threads.clone())
            })?;
            Ok(json!({
                "ok": true,
                "status": "done",
                "filePath": path,
                "threads": updated_threads,
            }))
        }
        MusePollOutcome::DownloadFailed { error, .. } => Err(format!("重新下载成片失败：{error}")),
        MusePollOutcome::Failed(reason) => Err(format!("上游任务已失败：{reason}")),
        MusePollOutcome::Cancelled => Err("上游任务已取消，无成片可下载。".to_owned()),
        MusePollOutcome::Queued | MusePollOutcome::Running(_) => {
            Err("上游仍在生成中，尚未出片，请稍候自动同步。".to_owned())
        }
        MusePollOutcome::Succeeded { .. } => Err("下载后本地文件校验失败。".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_durations_and_detects_unsupported_ratios() {
        assert_eq!(parse_requested_video_duration("把这张做成 5 秒视频，镜头慢慢推进", None), (5, true));
        assert_eq!(parse_requested_video_duration("做成十秒竖屏短视频", None), (10, true));
        assert_eq!(parse_requested_video_duration("做成 30 秒视频", None), (30, true));
        assert_eq!(parse_requested_video_duration("让它动起来", None), (5, false));
        assert_eq!(detect_unsupported_video_ratio("做成 21:9 电影宽屏视频", None).as_deref(), Some("21:9"));
        assert_eq!(detect_unsupported_video_ratio("做成 16:9 横屏视频", None), None);
    }

    #[test]
    fn video_followup_triggers_only_when_video_exists_and_skips_qa() {
        let mut thread = DialogueThread {
            id: "dlg-v".to_owned(),
            active_edit_target: Some(DialogueEditTarget {
                message_id: "msg-v1".to_owned(),
                media_id: "vid-1".to_owned(),
                kind: "video".to_owned(),
                index: 1,
                label: "视频 v1".to_owned(),
                file_path: Some("/tmp/v1.mp4".to_owned()),
                revision: 1,
                updated_at: 100,
            }),
            ..Default::default()
        };
        assert!(looks_like_video_followup("镜头再慢一点", &thread));
        assert!(looks_like_video_followup("换成拉远镜头", &thread));
        assert!(!looks_like_video_followup("慢镜头是什么原理？", &thread));

        thread.active_edit_target = None;
        assert!(!looks_like_video_followup("再暖一点", &thread));
    }
}
