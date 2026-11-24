//! DSH runtime client: spawn the runtime, JSON-RPC 2.0 over stdio.
//!
//! Ported from the Python SDK (`deepseek_harness/client.py`), which is the
//! reference for the wire format:
//!
//! * one JSON object per line on stdin/stdout (no Content-Length framing);
//! * launch: `<exe> --profile <profile> [--patch <abs path> ...]`;
//! * env: `DSH_HOME` (required), `DEEPSEEK_BASE_URL`, `DEEPSEEK_API_KEY`;
//! * methods used by the harness: `initialize`, `session/prompt`,
//!   `session/resume`, `shutdown`; everything else arrives as notifications.
//!
//! No tokio: the runtime is a single child process, so one reader thread and a
//! channel is the whole concurrency this needs.
//!
//! ## 运行边界（2026-11-13 订正：这个模块不是沙箱）
//!
//! 本模块只是 **JSON-RPC over stdio 的客户端**：`start()` 按
//! `<exe> --profile <profile> [--patch <abs path> ...]` 起一个 DSH 子进程，
//! 之后转发请求、收通知。它**不在工具调用路径上**，不提供、也不声称提供
//! 「调用前拒绝 / 网络隔离 / 系统级隔离」能力：
//!
//! * 工具白名单（`allowed_tools`）是**事后检测和停止**：`main.rs` 每轮结束时用
//!   `policy::violations` 扫本轮 `tool/call` 事件，命中白名单外工具就把该轮判
//!   `fail` 并写 `state.halted`（`reason=tool-not-allowed`），然后停机。越界的
//!   那一次调用**已经发生**，副作用不回滚；这不是调用前拒绝。
//! * per-run patch 里的 `disabled: true` 试图做能力移除，但在本机 DSH 构建上
//!   **未生效**（工具仍可见、可调用），保留备用但不能当防线。
//! * 网络隔离依赖上游沙箱能力，harness **当前未实现**；DSH `workspace-write`
//!   只约束文件写范围，不隔离读、进程或网络。上游能力不可用时，上层必须
//!   **明确拒绝声称具备隔离保证**，不得对外声称网络已断开、禁网是默认行为或系统已隔离。
//! * 不可信任务的隔离由运行环境提供：隔离工作区（独立目录，乃至独立机器 /
//!   容器 / 一次性 VM）+ 受限运行环境（OS 级沙箱、最小权限凭据、按需断网），
//!   不能指望轮末判负兜住已经发生的外泄。
//!
//! 下面的 `pre_call_policy()` 是留给出上层的调用前策略检查钩子；当前它
//! **恒定返回 `Unsupported`**，让「没有调用前拦截」在代码里有一个可调用的、
//! 不会被误读成放行的返回值。行为口径与 `docs/TOOLS-MULTIAGENT.md` 第 0 节一致。

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// 调用前策略检查的答复。当前**只有 `Unsupported`** 一种取值。
///
/// 故意不提供 `Allow` / `Deny` 变体：现在没有任何能力可以在工具调用发生前
/// 做出判定，放出这两个变体会让调用方以为「已经有结论」。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreCallDecision {
    /// 上游沙箱 / 审批能力不可用，harness 无法在调用前拒绝，也不构成隔离保证。
    Unsupported { reason: &'static str },
}

/// 「调用前策略检查」钩子：**如实返回不支持，不假装有拦截能力**。
///
/// 上层在派发工具调用前可以调它拿一个可判定的答复；当前实现不做检查、不读
/// 配置、不碰网络，恒定返回 [`PreCallDecision::Unsupported`]。原因见本文件
/// 顶部「运行边界」：本模块只是 stdio JSON-RPC 客户端，工具由 DSH 子进程自行
/// 执行；`patch disabled` 在本机 DSH 未生效，网络隔离也未实现。
///
/// 调用方必须把 `Unsupported` 按「没有隔离保证」处理：需要保证时明确报错、
/// 拒绝声称具备隔离能力，或改用隔离工作区 + 受限运行环境；**不得**把它当作
/// 放行。白名单的实际约束发生在轮末（`crate::policy::violations` → 判负 +
/// `state.halted`），是「事后检测和停止」，不是这里。
pub fn pre_call_policy(_tool: &str, _allowed_tools: &[String]) -> PreCallDecision {
    PreCallDecision::Unsupported {
        reason: "调用前拒绝依赖上游沙箱/审批能力，harness 未接入；网络隔离亦未实现",
    }
}

pub struct RuntimeConfig {
    pub exe: String,
    pub profile: String,
    pub patches: Vec<String>,
    pub dsh_home: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub cwd: String,
    pub provider: String,
    pub model: String,
    pub init_timeout: Duration,
    pub prompt_timeout: Duration,
}

pub struct Runtime {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next_id: u64,
}

impl Runtime {
    /// Spawn the runtime and start the reader thread.
    pub fn start(cfg: &RuntimeConfig) -> Result<Self, String> {
        let mut cmd = Command::new(&cfg.exe);
        cmd.arg("--profile").arg(&cfg.profile);
        for patch in &cfg.patches {
            cmd.arg("--patch").arg(patch);
        }
        cmd.current_dir(&cfg.cwd)
            .env("DSH_HOME", &cfg.dsh_home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(url) = &cfg.base_url {
            cmd.env("DEEPSEEK_BASE_URL", url);
        }
        if let Some(key) = &cfg.api_key {
            cmd.env("DEEPSEEK_API_KEY", key);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // 子进程不需要抢焦点；云章里跑的时候更不能弹控制台
            cmd.creation_flags(0x0800_0000);
        }

        let mut child = cmd.spawn().map_err(|e| format!("无法启动 runtime: {e}"))?;
        let stdin = child.stdin.take().ok_or("runtime 没有 stdin")?;
        let stdout = child.stdout.take().ok_or("runtime 没有 stdout")?;

        let (tx, rx) = channel::<Value>();
        let tx_err = tx.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                let Ok(line) = line else { break };
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(value) => {
                        if tx.send(value).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx_err.send(json!({
                            "jsonrpc": "2.0",
                            "method": "client/parse_error",
                            "params": {"error": err.to_string(), "line": trimmed.chars().take(200).collect::<String>()}
                        }));
                    }
                }
            }
        });

        // stderr 单独读走，避免管道写满把 runtime 卡死；只保留最后几行给报错用。
        if let Some(stderr) = child.stderr.take() {
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    eprintln!("[runtime] {line}");
                }
            });
        }

        Ok(Self {
            child,
            stdin,
            rx,
            next_id: 1,
        })
    }

    fn write_message(&mut self, message: &Value) -> Result<(), String> {
        let mut text = serde_json::to_string(message).map_err(|e| e.to_string())?;
        text.push('\n');
        self.stdin
            .write_all(text.as_bytes())
            .and_then(|_| self.stdin.flush())
            .map_err(|e| format!("写入 runtime 失败: {e}"))
    }

    /// Send a request and wait for the matching response, collecting notifications.
    pub fn request(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<(Value, Vec<Value>), String> {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.write_message(&request)?;

        let deadline = Instant::now() + timeout;
        let mut notifications = Vec::new();
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!(
                    "{method} 超过 {}s 没有结果（runtime 可能卡住）",
                    timeout.as_secs()
                ));
            }
            let value = match self.rx.recv_timeout(left) {
                Ok(v) => v,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    return Err(format!("{method} 等待响应超时"))
                }
                // 通道断开 = runtime 的 stdout 关了 = 它已经退出。等一下再报，
                // 让 stderr 线程把真实原因打出来。
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(200));
                    let code = self.child.try_wait().ok().flatten().map(|s| s.to_string());
                    return Err(format!(
                        "{method} 失败：runtime 已退出（{}）",
                        code.unwrap_or_else(|| "退出码未知".to_owned())
                    ));
                }
            };

            // 响应：有 id 且没有 method
            if value.get("method").is_none() {
                if value.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = value.get("error") {
                        return Err(format!("{method} 失败: {err}"));
                    }
                    return Ok((value.get("result").cloned().unwrap_or(Value::Null), notifications));
                }
                // 别的 id（不该发生，但别吞掉）
                notifications.push(value);
                continue;
            }

            // runtime 发来的请求（例如审批）——目前直接拒绝，harness 的策略是
            // approval=never，不应有这类请求；记下来让上层能看到。
            if value.get("id").is_some() {
                let reply = json!({
                    "jsonrpc": "2.0",
                    "id": value.get("id").cloned().unwrap_or(Value::Null),
                    "error": {"code": -32601, "message": "harness 未实现该 request"}
                });
                let _ = self.write_message(&reply);
                notifications.push(value);
                continue;
            }

            notifications.push(value);
        }
    }

    #[allow(dead_code)] // 保留：主动通知接口，当前流程用轮询
    pub fn notify(&mut self, method: &str, params: Value) -> Result<(), String> {
        self.write_message(&json!({"jsonrpc": "2.0", "method": method, "params": params}))
    }

    /// 关闭 runtime：先 shutdown，再给一个有限窗口，最后强杀。
    pub fn shutdown(&mut self) {
        let _ = self.request("shutdown", json!({}), Duration::from_secs(10));
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        // 不走 shutdown 的路径（panic/提前返回）也不能留下孤儿进程
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}
/// 通知里的事件类型。
///
/// 真实形状：`{"params": {"event": {"type": "turn/end", "data": {...}},"sessionId":"..."}}`
/// 类型在 `params.event.type` —— 第一版读的是 `params.type`，于是 `turn/end` 永远匹配不到。
pub fn event_type(notification: &Value) -> &str {
    let Some(params) = notification.get("params") else {
        return "";
    };
    params
        .get("event")
        .and_then(|e| e.get("type"))
        .or_else(|| params.get("type"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
}

/// 事件里的 data（usage、message 等都在这里）。
pub fn event_data(notification: &Value) -> Value {
    notification
        .get("params")
        .and_then(|p| p.get("event"))
        .and_then(|e| e.get("data"))
        .cloned()
        .unwrap_or(Value::Null)
}

/// 事件类型；不是 `session.event` 的通知（如 `session.status`）退回方法名，
/// 否则轨迹里会出现空 type 的行。
pub fn notification_kind(notification: &Value) -> String {
    let kind = event_type(notification);
    if !kind.is_empty() {
        return kind.to_owned();
    }
    notification
        .get("method")
        .and_then(|m| m.as_str())
        .unwrap_or("unknown")
        .to_owned()
}
impl Runtime {
    /// 发一个请求，然后一直读通知，直到出现 `stop_type` 事件（例如 `turn/end`）。
    ///
    /// 为什么需要它：`session/prompt` 的响应只是「已受理」（实测 26ms 就返回），
    /// 真正的这一轮结束是 `session.event` 里的 `turn/end`。
    pub fn request_until_event(
        &mut self,
        method: &str,
        params: Value,
        timeout: Duration,
        stop_type: &str,
    ) -> Result<(Value, Vec<Value>), String> {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        self.write_message(&request)?;

        let deadline = Instant::now() + timeout;
        let mut notifications: Vec<Value> = Vec::new();
        let mut response: Option<Value> = None;
        loop {
            if let Some(response) = response.clone() {
                if notifications
                    .iter()
                    .any(|n| event_type(n) == stop_type)
                {
                    return Ok((response, notifications));
                }
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(format!(
                    "{method} 超过 {}s 没有等到 {stop_type}（收到 {} 个通知）",
                    timeout.as_secs(),
                    notifications.len()
                ));
            }
            let value = match self.rx.recv_timeout(left) {
                Ok(v) => v,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    thread::sleep(Duration::from_millis(200));
                    let code = self.child.try_wait().ok().flatten().map(|s| s.to_string());
                    return Err(format!(
                        "{method} 失败：runtime 已退出（{}）",
                        code.unwrap_or_else(|| "退出码未知".to_owned())
                    ));
                }
            };
            if value.get("method").is_none() {
                if value.get("id").and_then(|v| v.as_u64()) == Some(id) {
                    if let Some(err) = value.get("error") {
                        return Err(format!("{method} 失败: {err}"));
                    }
                    response = Some(value.get("result").cloned().unwrap_or(Value::Null));
                    continue;
                }
            } else if value.get("id").is_some() {
                let reply = json!({
                    "jsonrpc": "2.0",
                    "id": value.get("id").cloned().unwrap_or(Value::Null),
                    "error": {"code": -32601, "message": "harness 未实现该 request"}
                });
                let _ = self.write_message(&reply);
            }
            if std::env::var("HARNESS_RS_DEBUG").is_ok() {
                eprintln!(
                    "[debug] method={} type={}",
                    value.get("method").and_then(|m| m.as_str()).unwrap_or("?"),
                    event_type(&value)
                );
            }
            notifications.push(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 当前没有上游拦截能力：钩子对任何工具 / 任何白名单都必须回 Unsupported，
    /// 不能被误读成「检查过、可以调用」。
    #[test]
    fn pre_call_policy_never_claims_enforcement() {
        for (tool, allowed) in [
            ("pwsh", vec![]),
            ("pwsh", vec!["read".to_owned(), "write".to_owned()]),
            ("read", vec!["read".to_owned()]),
        ] {
            let decision = pre_call_policy(tool, &allowed);
            assert_eq!(
                decision,
                PreCallDecision::Unsupported {
                    reason: "调用前拒绝依赖上游沙箱/审批能力，harness 未接入；网络隔离亦未实现",
                },
                "tool={tool} 不该被当成调用前放行或拒绝"
            );
            assert!(
                format!("{decision:?}").contains("Unsupported"),
                "返回值必须让上层明确看出「不支持」"
            );
        }
    }
}


