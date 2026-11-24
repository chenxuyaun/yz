//! 模型服务（harness 用）的多组配置。
//!
//! 为什么单独一份：harness 本身只认 `--gateway`（OpenAI 兼容 base URL）+ `--model`
//! + 环境变量里的 key。云章要做的是「像 DSH 那样能管多组服务」——名字、地址、模型、密钥，
//! 选一个默认的，跑评测/下单时带上。
//!
//! 存储：
//! * 非机密（名字/地址/模型/默认项）→ `<dataDir>/model-providers.json`
//! * 密钥 → Windows 凭据管理器，目标名 `YunZhang/Model/<id>`；**不落任何文件**
//!
//! 启动/下单时把选中的一组以 `gateway / model / apiKey` 传给 harness（见 harness_order）。

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

static MODELS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn models_mutex() -> &'static Mutex<()> {
    MODELS_LOCK.get_or_init(|| Mutex::new(()))
}
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelProvider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    #[serde(default)]
    pub provider: String,
    /// "chat" = 对话模型（harness 用）；"image" = 图片模型（出图用）。
    #[serde(default = "default_kind")]
    pub kind: String,
    /// 语音服务的**朗读**模型（可选）：转写与朗读通常不是同一个模型（SenseVoice 只识别，
    /// CosyVoice/IndexTTS 才合成）。留空 = 与 `model` 相同（旧行为）。
    #[serde(default)]
    pub model_tts: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    providers: Vec<ModelProvider>,
    #[serde(default)]
    default_id: String,
    /// 出图用哪一组（文生图 / 图生图），空 = 自动取第一个有密钥的。
    #[serde(default)]
    image_id: String,
}

fn default_kind() -> String {
    "chat".to_owned()
}

fn store_path(root: &Path) -> PathBuf {
    root.join("model-providers.json")
}

fn key_target(id: &str) -> String {
    format!("YunZhang/Model/{id}")
}

fn load_store(root: &Path) -> Store {
    let Ok(text) = std::fs::read_to_string(store_path(root)) else {
        return Store::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_store(root: &Path, store: &Store) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|error| format!("创建数据目录失败：{error}"))?;
    let text = serde_json::to_string_pretty(store)
        .map_err(|error| format!("序列化模型服务失败：{error}"))?;
    crate::write_text_atomic(&store_path(root), &text).map_err(|error| format!("写入模型服务失败：{error}"))
}

/// 对外视图：带上「有没有密钥」，**不回密钥本身**。
fn view(store: &Store) -> Value {
    let providers: Vec<Value> = store
        .providers
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "name": p.name,
                "baseUrl": p.base_url,
                "model": p.model,
                "provider": p.provider,
                "kind": if p.kind.is_empty() { "chat" } else { p.kind.as_str() },
                // 朗读模型：让界面能看到并回填（语音服务专用，其它类型为空）。
                "modelTts": p.model_tts,
                "hasKey": yz_kernel::load_secret(&key_target(&p.id)).is_some(),
            })
        })
        .collect();
    json!({
        "providers": providers,
        "defaultId": store.default_id,
        "imageId": store.image_id,
    })
}

pub fn state(root: &Path) -> Value {
    view(&load_store(root))
}

pub fn save(
    root: &Path,
    id: Option<String>,
    name: String,
    base_url: String,
    model: String,
    provider: String,
    kind: String,
    key: Option<String>,
    make_default: bool,
    // 朗读模型（可选）：None = 保持原值（UI 未提供此字段）；Some("") = 显式清空。
    model_tts: Option<String>,
) -> Result<Value, String> {
    let name = name.trim().to_owned();
    let base_url = base_url.trim().trim_end_matches('/').to_owned();
    let model = model.trim().to_owned();
    if name.is_empty() {
        return Err("名称不能为空".to_owned());
    }
    if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
        return Err("地址要以 http:// 或 https:// 开头".to_owned());
    }
    // F3：模型地址会带 Authorization（catalog 拉目录 / harness 下单），
    // 非回环 http 会让密钥明文上网；回环（本地网关）按豁免矩阵放行。
    yz_kernel::validate_credential_url(&base_url, false)?;
    if model.is_empty() {
        return Err("模型 id 不能为空".to_owned());
    }
    let _guard = models_mutex().lock();
    let mut store = load_store(root);
    let pid = id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            format!(
                "m{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0)
            )
        });
    // 类别收束：image/edit 是图片服务，speech 是语音服务（M1 起有消费方），
    // 其余一律按对话处理。（早先 "edit" 会被静默改写成 "chat"，导致图生图服务掉出出图候选。）
    let kind = match kind.as_str() {
        "image" => "image",
        "edit" => "edit",
        "speech" => "speech",
        _ => "chat",
    }
    .to_owned();
    if make_default && kind != "chat" {
        return Err("默认服务是给 harness 对话用的，不能选出图服务；出图请用「出图用」选择器".to_owned());
    }
    if let Some(existing) = store.providers.iter_mut().find(|p| p.id == pid) {
        existing.name = name;
        existing.base_url = base_url;
        existing.model = model;
        existing.provider = provider;
        existing.kind = kind.clone();
        // 朗读模型不在表单必填项里：None 表示「保持原值」，不要因为编辑服务就清掉它。
        if let Some(tts) = model_tts.as_ref() {
            existing.model_tts = tts.trim().to_owned();
        }
    } else {
        store.providers.push(ModelProvider {
            id: pid.clone(),
            name,
            base_url,
            model,
            provider,
            kind: kind.clone(),
            model_tts: model_tts.unwrap_or_default().trim().to_owned(),
        });
    }
    if let Some(key) = key.map(|value| value.trim().to_owned()).filter(|v| !v.is_empty()) {
        yz_kernel::save_secret(&key_target(&pid), &key)?;
    }
    // 第一个图片类服务自动成为「出图用」
    if (kind == "image" || kind == "edit") && store.image_id.is_empty() {
        store.image_id = pid.clone();
    }
    // 自动补默认：只补对话类。默认服务空着时也不能把刚存的出图服务塞进去
    // （那等于下一单就往出图端点发对话请求）。
    if kind == "chat"
        && (make_default
            || store.default_id.is_empty()
            || !store
                .providers
                .iter()
                .any(|p| p.kind == "chat" && p.id == store.default_id))
    {
        store.default_id = pid;
    }
    save_store(root, &store)?;
    Ok(view(&store))
}

pub fn delete(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = models_mutex().lock();
    let mut store = load_store(root);
    store.providers.retain(|p| p.id != id);
    if store.default_id == id {
        store.default_id = store
            .providers
            .iter()
            .find(|p| is_chat(p))
            .map(|p| p.id.clone())
            .unwrap_or_default();
    }
    if store.image_id == id {
        store.image_id = store
            .providers
            .iter()
            .find(|p| is_image(p))
            .map(|p| p.id.clone())
            .unwrap_or_default();
    }
    let _ = yz_kernel::delete_secret(&key_target(id));
    save_store(root, &store)?;
    Ok(view(&store))
}

pub fn set_default(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = models_mutex().lock();
    let mut store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "没有这个模型服务".to_owned())?;
    // 默认服务是给 harness 对话用的：图片服务当默认会让每一单都往出图端点发对话请求。
    if !is_chat(provider) {
        return Err("默认服务必须是对话（chat）类模型；出图请在模型中心选「出图用」".to_owned());
    }
    store.default_id = id.to_owned();
    save_store(root, &store)?;
    Ok(view(&store))
}

/// 出图用哪一组：`imageId` 指定的那组（校验过后），否则第一个有密钥的图片类服务。
///
/// 返回 `(展示名, base_url, model, key)`；没有可用的就返回 None，
/// 调用方再回落到设置里的火山方舟 / 本地媒体桥。
pub fn image_service(root: &Path) -> Option<(String, String, String, String)> {
    image_service_for(root, None)
}

/// 按语义路由指定的 `preferred_id` 查找可用图片服务；未指定或不可用时回落默认 `image_service`。
pub fn image_service_for(
    root: &Path,
    preferred_id: Option<&str>,
) -> Option<(String, String, String, String)> {
    let store = load_store(root);
    let is_image = |p: &ModelProvider| p.kind == "image" || p.kind == "edit";
    if let Some(pid) = preferred_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((chosen, key)) = store
            .providers
            .iter()
            .find(|p| p.id == pid && is_image(p))
            .and_then(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)))
        {
            return Some((
                chosen.name.clone(),
                chosen.base_url.clone(),
                chosen.model.clone(),
                key,
            ));
        }
    }
    // 先看 imageId 指定的那组（必须图片类且真有密钥），否则退到第一个有密钥的图片类服务。
    // 注意：不能「选了但没有密钥就直接返回 None」——那样会把可用的其它服务也跳过。
    let preferred = store
        .providers
        .iter()
        .find(|p| p.id == store.image_id && is_image(p))
        .and_then(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)));
    let (chosen, key) = match preferred {
        Some(found) => found,
        None => store
            .providers
            .iter()
            .filter(|p| is_image(p))
            .find_map(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)))?,
    };
    Some((
        chosen.name.clone(),
        chosen.base_url.clone(),
        chosen.model.clone(),
        key,
    ))
}

/// 对话用哪一组：默认服务（chat 且真有密钥），否则第一个有密钥的 chat 服务。
///
/// 返回 `(展示名, base_url, model, key)`；没有就 None（调用方如实报错，不假装能对话）。
pub fn chat_service(root: &Path) -> Option<(String, String, String, String)> {
    let store = load_store(root);
    let preferred = store
        .providers
        .iter()
        .find(|p| p.id == store.default_id && is_chat(p))
        .and_then(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)));
    let (chosen, key) = match preferred {
        Some(found) => found,
        None => store
            .providers
            .iter()
            .filter(|p| is_chat(p))
            .find_map(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)))?,
    };
    Some((
        chosen.name.clone(),
        chosen.base_url.clone(),
        chosen.model.clone(),
        key,
    ))
}

/// 按 id 查找对话/通用服务及可选密钥，供多模型路由与 DSH 兜底使用。
pub fn chat_service_by_id(root: &Path, id: &str) -> Option<(String, String, String, Option<String>)> {
    let store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| p.id == id && is_chat(p))?;
    let key = yz_kernel::load_secret(&key_target(&provider.id));
    Some((
        provider.name.clone(),
        provider.base_url.clone(),
        provider.model.clone(),
        key,
    ))
}

/// 按模型 id 反查所属的对话服务（问题 3）：路由器的 fallback_chain 里存的是
/// 「模型 id」（如 `auto/glm-5.3-flash`），不是服务 id；要让回退链真正切到
/// 不同端点，需要按 model 在模型中心里找声明的服务，且必须有密钥才可用。
/// 找不到时返回 None，由调用方如实报错（不假装换过模型）。
pub fn chat_service_by_model(root: &Path, model_id: &str) -> Option<(String, String, String, Option<String>)> {
    let store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| is_chat(p) && p.model == model_id)?;
    let key = yz_kernel::load_secret(&key_target(&provider.id));
    Some((
        provider.name.clone(),
        provider.base_url.clone(),
        provider.model.clone(),
        key,
    ))
}

/// 视频用哪一组（R5 视频 provider）：模型中心里第一个「视频（video）」且真有密钥的服务。
///
/// 返回 `(展示名, base_url, model, key)`；没有就 None（视频面板如实显示未配置）。
pub fn video_service(root: &Path) -> Option<(String, String, String, String)> {
    let store = load_store(root);
    store
        .providers
        .iter()
        .filter(|p| p.kind == "video")
        .find_map(|p| {
            yz_kernel::load_secret(&key_target(&p.id))
                .map(|key| (p.name.clone(), p.base_url.clone(), p.model.clone(), key))
        })
}

/// 语音用哪一组（M1）：模型中心里第一个「语音（speech）」且真有密钥的服务。
///
/// 返回 `(展示名, base_url, model, key)`；没有就 None，调用方如实报错而不是假装能听/能说。
pub fn speech_service(root: &Path) -> Option<(String, String, String, String, String)> {
    let store = load_store(root);
    let (chosen, key) = store
        .providers
        .iter()
        .filter(|p| p.kind == "speech")
        .find_map(|p| yz_kernel::load_secret(&key_target(&p.id)).map(|key| (p, key)))?;
    Some((
        chosen.name.clone(),
        chosen.base_url.clone(),
        chosen.model.clone(),
        chosen.model_tts.clone(),
        key,
    ))
}

/// 指定出图用哪一组（必须是图片类服务）。
pub fn set_image_provider(root: &Path, id: &str) -> Result<Value, String> {
    let _guard = models_mutex().lock();
    let mut store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "没有这个模型服务".to_owned())?;
    if !is_image(provider) {
        return Err("「出图用」只能选图片类服务；对话模型请在「设为默认」里指定".to_owned());
    }
    store.image_id = id.to_owned();
    save_store(root, &store)?;
    Ok(view(&store))
}

/// 出图/图生图都算图片服务；其余（含旧数据里的空 kind）按对话处理。
fn is_image(p: &ModelProvider) -> bool {
    p.kind == "image" || p.kind == "edit"
}

fn is_chat(p: &ModelProvider) -> bool {
    // 只有 chat / 旧数据里的空 kind 才算对话服务；speech 等专用类型不能被选成默认对话。
    p.kind.is_empty() || p.kind == "chat"
}

/// 默认服务 + 密钥，供下单/评测使用。没有配置时返回 None（沿用 harness 默认）。
///
/// 只选对话类：图片服务当默认会让每一单都往出图端点发对话请求
/// （default_id 为空、或指向一个图片服务时，宁可不带模型配置，也不能选错）。
pub fn default_target(root: &Path) -> Option<(String, String, String, Option<String>, String)> {
    let store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| p.id == store.default_id && is_chat(p))
        .or_else(|| store.providers.iter().find(|p| is_chat(p)))?;
    let key = yz_kernel::load_secret(&key_target(&provider.id));
    Some((
        provider.id.clone(),
        provider.base_url.clone(),
        provider.model.clone(),
        key,
        provider.provider.clone(),
    ))
}

/// 测试连通性：`GET {baseUrl}/models`，Bearer 密钥。
pub fn test(root: &Path, id: &str) -> Result<Value, String> {
    let store = load_store(root);
    let provider = store
        .providers
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "没有这个模型服务".to_owned())?;
    let key = yz_kernel::load_secret(&key_target(id)).ok_or_else(|| "这组服务还没存密钥".to_owned())?;
    let url = format!("{}/models", provider.base_url.trim_end_matches('/'));
    let request = ureq::get(&url).timeout(std::time::Duration::from_secs(20));
    let response = request
        .set("Authorization", &format!("Bearer {key}"))
        .call()
        .map_err(|error| match error {
            ureq::Error::Status(code, response) => {
                let body = response.into_string().unwrap_or_default();
                let reason = yz_kernel::error_reason(&body);
                if reason.is_empty() {
                    format!("HTTP {code}（地址或密钥可能不对）")
                } else {
                    format!("HTTP {code}：{reason}")
                }
            }
            ureq::Error::Transport(transport) => format!("连不上：{transport}"),
        })?;
    let value: Value = response
        .into_json()
        .map_err(|error| format!("返回不是 JSON：{error}"))?;
    let models: Vec<String> = value
        .get("data")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({
        "ok": true,
        "count": models.len(),
        "models": models,
        "found": models.iter().any(|m| m == &provider.model),
    }))
}


/// 拉取某个 base URL 的模型目录（表单还没保存时也能用）。
/// `key` 为空时先找默认服务的密钥，再退回环境变量 `DEEPSEEK_API_KEY`。
pub fn catalog(base_url: &str, key: &str) -> Result<Value, String> {
    let base_url = base_url.trim().trim_end_matches('/');
    if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
        return Err("地址要以 http:// 或 https:// 开头".to_owned());
    }
    // F3：catalog 会带 Authorization: Bearer <key> 打 {base_url}/models，
    // 非回环 http 一律拒绝，避免密钥在链路上明文传输。
    yz_kernel::validate_credential_url(base_url, false)?;
    let key = if key.trim().is_empty() {
        std::env::var("DEEPSEEK_API_KEY").unwrap_or_default()
    } else {
        key.trim().to_owned()
    };
    let mut request = ureq::get(&format!("{base_url}/models")).timeout(std::time::Duration::from_secs(20));
    if !key.is_empty() {
        request = request.set("Authorization", &format!("Bearer {key}"));
    }
    let response = request.call().map_err(|error| match error {
        ureq::Error::Status(code, response) => {
            let body = response.into_string().unwrap_or_default();
            let reason = yz_kernel::error_reason(&body);
            if reason.is_empty() {
                format!("HTTP {code}（地址或密钥可能不对）")
            } else {
                format!("HTTP {code}：{reason}")
            }
        }
        ureq::Error::Transport(transport) => format!("连不上：{transport}"),
    })?;
    let value: Value = response
        .into_json()
        .map_err(|error| format!("返回不是 JSON：{error}"))?;
    let mut models: Vec<String> = value
        .get("data")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("id").and_then(|v| v.as_str()).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    models.sort();
    Ok(json!({ "count": models.len(), "models": models }))
}


#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("yz-models-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn write_store(root: &Path, json: &str) {
        std::fs::create_dir_all(root).unwrap();
        std::fs::write(root.join("model-providers.json"), json).unwrap();
    }

    /// 出图只挑图片类、且必须有密钥；聊天模型不能顶替。
    #[test]
    fn image_service_picks_image_provider_with_key() {
        let root = temp_root("image-pick");
        // 凭据管理器是进程外的全局存储（`YunZhang/Model/<id>`）：固定 id 会在两次运行
        // 之间残留密钥，一次 `let _ = delete` 失败就污染下次的挑选结果。
        // 用带 uuid 的 id，让每次运行的凭据目标天然唯一，互不串扰。
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let chat = format!("{tag}-chat");
        let img_a = format!("{tag}-a");
        let img_b = format!("{tag}-b");
        write_store(
            &root,
            &format!(
                r#"{{
              "providers": [
                {{"id":"{chat}","name":"对话","baseUrl":"http://127.0.0.1:8402/v1","model":"m","provider":"","kind":"chat"}},
                {{"id":"{img_a}","name":"出图甲","baseUrl":"http://127.0.0.1:9/v1","model":"paint","provider":"","kind":"image"}},
                {{"id":"{img_b}","name":"出图乙","baseUrl":"http://127.0.0.1:8/v1","model":"paint2","provider":"","kind":"edit"}}
              ],
              "defaultId": "{chat}",
              "imageId": "{img_b}"
            }}"#
            ),
        );
        // 只有 img_a 有密钥：imageId 指向 img_b 但没密钥 -> 退到 img_a
        yz_kernel::save_secret(&key_target(&img_a), "secret-1").unwrap();
        let store = load_store(&root);
        assert_eq!(store.providers.len(), 3, "JSON 应当解析出 3 组服务");
        assert_eq!(store.image_id, img_b);
        assert!(yz_kernel::load_secret(&key_target(&img_a)).is_some(), "密钥应当读回");
        let picked = image_service(&root).expect("应该挑到有密钥的图片服务");
        assert_eq!(picked.0, "出图甲");
        assert_eq!(picked.2, "paint");
        assert_eq!(picked.3, "secret-1");

        // 给 img_b 也配密钥后，imageId 优先
        yz_kernel::save_secret(&key_target(&img_b), "secret-2").unwrap();
        let picked = image_service(&root).expect("imageId 应该优先");
        assert_eq!(picked.0, "出图乙");

        // 全都没有密钥 -> None（调用方回落到火山/媒体桥）
        let _ = yz_kernel::delete_secret(&key_target(&img_a));
        let _ = yz_kernel::delete_secret(&key_target(&img_b));
        assert!(image_service(&root).is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 聊天模型不会因为 imageId 被误当成出图服务。
    #[test]
    fn image_service_ignores_chat_providers() {
        let root = temp_root("image-chat");
        write_store(
            &root,
            r#"{
              "providers": [
                {"id":"chat1","name":"对话","baseUrl":"http://127.0.0.1:8402/v1","model":"m","provider":"","kind":"chat"}
              ],
              "defaultId": "chat1",
              "imageId": "chat1"
            }"#,
        );
        yz_kernel::save_secret(&key_target("chat1"), "secret").unwrap();
        assert!(image_service(&root).is_none());
        let _ = yz_kernel::delete_secret(&key_target("chat1"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 图片服务永远不能当「默认（harness 对话）」：显式设、自动补、旧数据指向都要拦。
    #[test]
    fn chat_default_is_enforced_everywhere() {
        let root = temp_root("kind-guard");
        let _ = yz_kernel::delete_secret(&key_target("imgA"));
        write_store(
            &root,
            r#"{
              "providers": [
                {"id":"imgA","name":"出图A","baseUrl":"http://127.0.0.1:9/v1","model":"paint","provider":"","kind":"image"},
                {"id":"chatA","name":"对话A","baseUrl":"http://127.0.0.1:8402/v1","model":"m","provider":"","kind":"chat"}
              ],
              "defaultId": "imgA",
              "imageId": "imgA"
            }"#,
        );
        // 显式设为默认：拒绝
        assert!(set_default(&root, "imgA").is_err(), "图片服务不能设为默认");
        assert!(set_default(&root, "chatA").is_ok());
        // 旧数据 defaultId 指向图片服务：default_target 回落对话，不能把出图端点交给 harness
        write_store(
            &root,
            r#"{
              "providers": [
                {"id":"imgA","name":"出图A","baseUrl":"http://127.0.0.1:9/v1","model":"paint","provider":"","kind":"image"},
                {"id":"chatA","name":"对话A","baseUrl":"http://127.0.0.1:8402/v1","model":"m","provider":"","kind":"chat"}
              ],
              "defaultId": "imgA",
              "imageId": "imgA"
            }"#,
        );
        let target = default_target(&root).expect("要能回落到对话服务");
        assert_eq!(target.0, "chatA", "默认必须是对话服务，不能是指向图片的旧 id：{target:?}");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 「出图用」也不能被指到对话服务（和上一条对称的边界）。
    #[test]
    fn image_picker_rejects_chat_provider() {
        let root = temp_root("img-guard");
        write_store(
            &root,
            r#"{
              "providers": [
                {"id":"chatA","name":"对话A","baseUrl":"http://127.0.0.1:8402/v1","model":"m","provider":"","kind":"chat"}
              ],
              "defaultId": "chatA",
              "imageId": ""
            }"#,
        );
        assert!(set_image_provider(&root, "chatA").is_err());
        // edit 类要留在出图候选里（旧版会被静默改成 chat 掉出候选）
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 存一个 edit 服务：kind 必须原样保留为 edit，自动设 imageId，
    /// 且绝不能因此成为默认。
    #[test]
    fn save_keeps_edit_kind_and_never_defaults_to_it() {
        let root = temp_root("edit-kind");
        let _ = yz_kernel::delete_secret(&key_target("e1"));
        write_store(
            &root,
            r#"{ "providers": [], "defaultId": "", "imageId": "" }"#,
        );
        save(
            &root,
            None,
            "编辑服务".to_owned(),
            "http://127.0.0.1:9/v1".to_owned(),
            "paint2".to_owned(),
            String::new(),
            "edit".to_owned(),
            None,
            false,
            None,
        )
        .expect("存 edit 服务应当成功");
        let view = state(&root);
        assert_eq!(view["providers"][0]["kind"], "edit", "kind 必须原样保留");
        assert_eq!(view["imageId"], view["providers"][0]["id"], "edit 服务自动成为出图用");
        // 默认必须仍是空：不能把出图服务塞成对话默认
        assert_eq!(view["defaultId"], "");
        // make_default=true 也要拒绝（图片服务）
        let err = save(
            &root,
            Some("e2".to_owned()),
            "编辑服务2".to_owned(),
            "http://127.0.0.1:9/v1".to_owned(),
            "paint3".to_owned(),
            String::new(),
            "edit".to_owned(),
            None,
            true,
            None,
        );
        assert!(err.is_err(), "make_default + 图片类必须拒绝");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_reselects_default_within_same_kind() {
        let root = std::env::temp_dir().join(format!("yz-models-del-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&root).unwrap();
        let v1 = save(&root, Some("img1".into()), "Img".into(), "http://127.0.0.1:9/v1".into(), "paint".into(), String::new(), "image".into(), None, false, None).unwrap();
        assert_eq!(v1["imageId"], "img1");
        let v2 = save(&root, Some("chat1".into()), "Chat".into(), "http://127.0.0.1:9/v1".into(), "gpt".into(), String::new(), "chat".into(), None, true, None).unwrap();
        assert_eq!(v2["defaultId"], "chat1");

        // 删除唯一对话模型后，绝不能把 image 服务填进 defaultId
        let after_del_chat = delete(&root, "chat1").unwrap();
        assert_eq!(after_del_chat["defaultId"], "");
        assert_eq!(after_del_chat["imageId"], "img1");

        // 删除出图模型后，imageId 应清空而不是残留失效 id
        let after_del_img = delete(&root, "img1").unwrap();
        assert_eq!(after_del_img["imageId"], "");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 真调云端做一次图生图（手动跑：`cargo test -p yuncai-studio ark_edit_live -- --ignored`）。
    ///
    /// 用模型中心里当前「出图用」那组服务（需要有密钥），拿最近的 jpg 资产当参考图。
    #[test]
    #[ignore = "会真调云端出图并产生费用，手动执行"]
    fn ark_edit_live_via_model_center() {
        let root = std::path::PathBuf::from(std::env::var("LOCALAPPDATA").unwrap()).join("云章");
        let (label, base_url, model, key) = image_service(&root).expect("模型中心里要有可用的图片服务");
        eprintln!("provider={label} model={model} base={base_url}");
        let assets = root.join("assets");
        let source = std::fs::read_dir(&assets)
            .expect("读 assets 目录")
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.path())
            .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("jpg"))
            .max_by_key(|path| std::fs::metadata(path).and_then(|meta| meta.modified()).ok())
            .expect("至少要有一张 jpg 资产当参考图");
        eprintln!("source={}", source.display());
        use yz_kernel::ImageProvider as _;
        let provider = yz_kernel::OpenAiImageProvider::new(&label, &base_url, &model, &key);
        let request = yz_kernel::ImageJobRequest {
            operation: yz_kernel::ImageOperation::Edit,
            prompt: "把背景换成雪山，保留建筑与构图".to_owned(),
            negative_prompt: None,
            source_image: Some(source),
            source_images: Vec::new(),
            mask_image: None,
            preferred_provider_id: None,
            aspect_ratio: yz_kernel::AspectRatio::Landscape,
            width: 1920,
            height: 1280,
            count: 1,
        };
        let bytes = provider.edit(&request).expect("图生图应当成功");
        assert!(bytes.len() > 50_000, "输出太小：{} 字节", bytes.len());
        let out = std::env::temp_dir().join("yz-i2i-live.jpg");
        std::fs::write(&out, &bytes).unwrap();
        eprintln!("ok bytes={} saved={}", bytes.len(), out.display());
    }
}

