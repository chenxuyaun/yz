import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Download,
  Image as ImageIcon,
  Maximize2,
  MessageSquare,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import {
  consumePageContext,
  downloadTextFile,
  fetchVerifiedImageHistory,
  navigateSaios,
  navigateWithContext,
  parseAiJson,
  readPendingJobBindings,
  removePendingJobBinding,
  resumePendingJobBindings,
  saiosAssetUrl,
  savePendingJobBinding,
  saiosRpc,
  useSaiosInit,
  waitForImageJob,
  type CharacterCard,
  type HistoryRecord,
} from "../saios-api";
import { clearDraft, readDraftEnvelope, writeDraft } from "../draft-store";
import {
  audioExtensionFromMime,
  buildCharacterPromptHint,
  filterCharacterCards,
  mergeGeneratedCharacterAsset,
  resolveSelectionAfterSave,
  shouldRestoreCharacterDraft,
  verifyAssetBoundOnCard,
  type CharacterAssetKind,
} from "./character/character-workbench";

const CHARACTER_DRAFT_PREFIX = "yuncai:character:edit:";

const VOICE_PRESETS = [
  "FunAudioLLM/CosyVoice2-0.5B:bella",
  "FunAudioLLM/CosyVoice2-0.5B:alex",
  "FunAudioLLM/CosyVoice2-0.5B:anna",
  "alloy",
];

function characterInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "角";
}

export function SaiosCharacterPage() {
  const [items, setItems] = useState<CharacterCard[]>([]);
  const [assets, setAssets] = useState<HistoryRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [dirtyIds, setDirtyIds] = useState<Record<string, boolean>>({});
  const [seed, setSeed] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [assetQuery, setAssetQuery] = useState("");
  const [assetTarget, setAssetTarget] = useState<"avatar" | "turnaround">("avatar");
  const [showAllAssets, setShowAllAssets] = useState(false);
  const [lightbox, setLightbox] = useState<{ src: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [turnaroundBusy, setTurnaroundBusy] = useState(false);
  const [generatingTask, setGeneratingTask] = useState<{
    jobId?: string;
    targetId: string;
    targetName: string;
    kind: CharacterAssetKind;
  } | null>(null);
  const [failedBindings, setFailedBindings] = useState<
    Array<{
      jobId: string;
      targetId: string;
      targetName: string;
      kind: CharacterAssetKind;
      resultPath: string;
      reason: string;
    }>
  >([]);
  const [uploadingAsset, setUploadingAsset] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [audioState, setAudioState] = useState<{ url: string; mime: string; cardId: string } | null>(null);
  const [ttsNeedsSetup, setTtsNeedsSetup] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  const pendingProjectIdRef = useRef<string | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const itemsRef = useRef<CharacterCard[]>([]);
  const selectedIdRef = useRef("");
  const resumedOnceRef = useRef(false);
  const imageUploadRef = useRef<HTMLInputElement | null>(null);
  const jsonImportRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    return () => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
      }
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await saiosRpc<{ items: CharacterCard[] }>("saios_character_list");
      const restoredNames: string[] = [];
      const nextDirty: Record<string, boolean> = {};
      const mergedItems = (res.items ?? []).map((c) => {
        const env = readDraftEnvelope<CharacterCard>(CHARACTER_DRAFT_PREFIX + c.id);
        if (env?.data && shouldRestoreCharacterDraft(env.savedAt, c.updatedAt)) {
          restoredNames.push(c.name || c.id);
          nextDirty[c.id] = true;
          return { ...c, ...env.data, id: c.id, updatedAt: c.updatedAt };
        }
        if (env?.data) {
          // 服务端已有更新版本，清理过期本地草稿避免反复混淆
          clearDraft(CHARACTER_DRAFT_PREFIX + c.id);
        }
        return c;
      });
      setItems(mergedItems);
      setDirtyIds(nextDirty);
      if (restoredNames.length) {
        setStatusMsg(`已恢复「${restoredNames.join("、")}」的未保存编辑，请检查后保存`);
      }
      const ctx = consumePageContext<{ characterId?: string; workId?: string; projectId?: string }>("character");
      if (ctx?.projectId) pendingProjectIdRef.current = ctx.projectId;
      const targetCharId = ctx?.characterId || ctx?.workId;
      const foundTarget = targetCharId ? mergedItems.some((x) => x.id === targetCharId) : false;
      if (mergedItems.length) {
        setSelectedId((prev) => {
          if (targetCharId && foundTarget) {
            return targetCharId;
          }
          return mergedItems.some((x) => x.id === prev) ? prev : mergedItems[0].id;
        });
      }
      if (targetCharId && !foundTarget) {
        setError(`未找到目标角色卡（ID：${targetCharId}，可能已被删除）。请从左侧角色库选择其他角色或新建角色卡。`);
      } else if (targetCharId && !restoredNames.length) {
        setStatusMsg("已定位到所选角色卡");
      }
      void fetchVerifiedImageHistory(80)
        .then((imgs) => setAssets(imgs))
        .catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(load);

  const handleSave = useCallback(
    async (
      card?: CharacterCard,
      opts?: { preserveSelection?: boolean; silentStatus?: boolean },
    ): Promise<{ ok: true; card: CharacterCard } | { ok: false; error: string }> => {
      const target = card ?? itemsRef.current.find((c) => c.id === selectedIdRef.current) ?? itemsRef.current[0];
      if (!target) return { ok: false, error: "没有可保存的角色卡" };
      if (!target.name.trim()) {
        const msg = "角色名称不能为空";
        setError(msg);
        return { ok: false, error: msg };
      }
      setError("");
      try {
        const res = await saiosRpc<{ items: CharacterCard[] }>("saios_character_save", { card: target });
        const list = res.items ?? [];
        setItems(list);
        itemsRef.current = list;
        if (target.id) {
          clearDraft(CHARACTER_DRAFT_PREFIX + target.id);
          setDirtyIds((prev) => {
            const next = { ...prev };
            delete next[target.id];
            return next;
          });
        }
        const savedCard =
          (target.id ? list.find((c) => c.id === target.id) : list[0]) ?? null;
        if (!savedCard) {
          const msg = "保存后未能从后端读回该角色档案，请重试保存";
          setError(msg);
          return { ok: false, error: msg };
        }
        const nextSel = resolveSelectionAfterSave(
          savedCard.id,
          selectedIdRef.current,
          list.map((c) => c.id),
          Boolean(opts?.preserveSelection),
        );
        if (nextSel) setSelectedId(nextSel);
        if (savedCard.id && pendingProjectIdRef.current) {
          await bindWorkToPendingProject("character", savedCard.id, pendingProjectIdRef.current);
        }
        if (!opts?.silentStatus) {
          setStatusMsg(`角色「${savedCard.name}」已保存`);
        }
        return { ok: true, card: savedCard };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        return { ok: false, error: msg };
      }
    },
    [],
  );

  /** 将已生成的素材路径写入指定角色（仅改目标字段、不覆盖等待期编辑、保存读回核验后才移除挂起记录）。 */
  const bindGeneratedAssetToCharacter = useCallback(
    async (
      jobId: string,
      targetId: string,
      fallbackCard: CharacterCard,
      kind: CharacterAssetKind,
      resultPath: string,
    ): Promise<boolean> => {
      const latestCard = itemsRef.current.find((c) => c.id === targetId) ?? fallbackCard;
      const merged = mergeGeneratedCharacterAsset(latestCard, kind, resultPath);
      const saveResult = await handleSave(merged, { preserveSelection: true, silentStatus: true });
      const verified = saveResult.ok && verifyAssetBoundOnCard(saveResult.card, kind, resultPath);
      const kindLabel = kind === "turnaround" ? "三视图设定表" : "立绘头像";
      if (verified) {
        removePendingJobBinding(jobId);
        setFailedBindings((prev) => prev.filter((f) => f.jobId !== jobId));
        setStatusMsg(`「${saveResult.card.name}」${kindLabel}已生成并确认写入档案（其他编辑已保留）`);
        return true;
      }
      const reason = saveResult.ok
        ? "后端读回结果未包含目标素材路径"
        : saveResult.error;
      setFailedBindings((prev) => [
        ...prev.filter((f) => f.jobId !== jobId),
        {
          jobId,
          targetId,
          targetName: latestCard.name,
          kind,
          resultPath,
          reason,
        },
      ]);
      setError(`「${latestCard.name}」${kindLabel}图片已生成并保留，但绑定保存失败：${reason}。可点击下方「重试绑定」无需重新生图。`);
      return false;
    },
    [handleSave],
  );

  // 仅在首次加载完成后续查一次挂起的立绘 / 三视图任务，绝不随键盘输入反复触发
  useEffect(() => {
    if (loading || !items.length || resumedOnceRef.current) return;
    resumedOnceRef.current = true;
    const relevant = readPendingJobBindings().filter(
      (b) =>
        (b.kind === "character-avatar" || b.kind === "character-turnaround") &&
        itemsRef.current.some((c) => c.id === b.targetId),
    );
    if (!relevant.length) return;
    void resumePendingJobBindings(
      async (binding, resultPath) => {
        const card = itemsRef.current.find((c) => c.id === binding.targetId);
        if (!card) throw new Error("角色已被删除");
        const kind: CharacterAssetKind =
          binding.kind === "character-turnaround" ? "turnaround" : "avatar";
        const ok = await bindGeneratedAssetToCharacter(
          binding.jobId,
          binding.targetId,
          card,
          kind,
          resultPath,
        );
        if (!ok) {
          throw new Error("保存角色素材绑定失败");
        }
      },
      ["character-avatar", "character-turnaround"],
    ).then((notes) => {
      if (notes.length) setStatusMsg(notes[notes.length - 1]);
    });
  }, [bindGeneratedAssetToCharacter, loading, items.length]);

  const active = items.find((c) => c.id === selectedId) ?? items[0];

  // 切换角色时立刻清空上一位角色的试听音频，防止播错音或下载错文件名
  useEffect(() => {
    if (audioState && active && audioState.cardId !== active.id) {
      setAudioState(null);
    }
  }, [active?.id, audioState]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const c of items) {
      for (const t of c.tags ?? []) {
        if (t.trim()) set.add(t.trim());
      }
    }
    return Array.from(set);
  }, [items]);

  const filteredItems = useMemo(
    () => filterCharacterCards(items, searchQuery, tagFilter),
    [items, searchQuery, tagFilter],
  );

  const filteredAssets = useMemo(() => {
    const q = assetQuery.trim().toLowerCase();
    const list = q
      ? assets.filter(
          (a) =>
            (a.prompt ?? "").toLowerCase().includes(q) ||
            a.assetPath.toLowerCase().includes(q),
        )
      : assets;
    return showAllAssets ? list : list.slice(0, 12);
  }, [assets, assetQuery, showAllAssets]);

  const patchActive = (patch: Partial<CharacterCard>) => {
    if (!active) return;
    const nextCard: CharacterCard = { ...active, ...patch };
    setItems((prev) => prev.map((c) => (c.id === active.id ? nextCard : c)));
    if (active.id) {
      setDirtyIds((prev) => ({ ...prev, [active.id]: true }));
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
      }
      const targetId = active.id;
      draftTimerRef.current = window.setTimeout(() => {
        writeDraft<CharacterCard>(CHARACTER_DRAFT_PREFIX + targetId, nextCard);
        draftTimerRef.current = null;
      }, 400);
    }
  };

  const handleNew = async () => {
    const fresh: CharacterCard = {
      id: "",
      name: "新角色",
      role: "自定义角色",
      archetype: "冷静果敢",
      personality: "",
      backstory: "",
      catchphrase: "一切行动以真实数据为准。",
      voiceId: VOICE_PRESETS[0],
      avatarPath: null,
      turnaroundPath: null,
      outfitNotes: "",
      stylePrompt: "",
      tags: ["自定义"],
      updatedAt: 0,
    };
    await handleSave(fresh);
  };

  const handleDelete = async (id: string) => {
    try {
      const res = await saiosRpc<{ items: CharacterCard[] }>("saios_character_delete", { id });
      setItems(res.items);
      clearDraft(CHARACTER_DRAFT_PREFIX + id);
      setDirtyIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (res.items.length) setSelectedId(res.items[0].id);
      setStatusMsg("已删除该角色卡");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAiPersona = async () => {
    if (!seed.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await saiosRpc<{ raw: string }>("saios_character_ai_persona", { seed });
      const parsed = parseAiJson<Partial<CharacterCard>>(res.raw);
      const generated: CharacterCard = {
        id: "",
        name: parsed.name || "AI 角色",
        role: parsed.role || "主角",
        archetype: parsed.archetype || "独立思考者",
        personality: parsed.personality || "",
        backstory: parsed.backstory || "",
        catchphrase: parsed.catchphrase || "",
        voiceId: VOICE_PRESETS[0],
        avatarPath: null,
        turnaroundPath: null,
        outfitNotes: parsed.outfitNotes || "",
        stylePrompt: parsed.stylePrompt || "",
        tags: ["AI生成"],
        updatedAt: 0,
      };
      await handleSave(generated);
      setSeed("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateAvatar = async () => {
    if (!active || avatarBusy) return;
    const targetCard = active;
    setAvatarBusy(true);
    setGeneratingTask({ targetId: targetCard.id, targetName: targetCard.name, kind: "avatar" });
    setError("");
    setStatusMsg(`正在为「${targetCard.name}」生成立绘头像…（生成期间可自由切换浏览其他角色）`);
    try {
      const outfit = targetCard.outfitNotes?.trim() ? `，服装外貌：${targetCard.outfitNotes.trim()}` : "";
      const style = targetCard.stylePrompt?.trim() ? `，画风：${targetCard.stylePrompt.trim()}` : "";
      const res = await saiosRpc<{ ids: string[] }>("submit_job", {
        payload: {
          prompt: `精品角色半身像立绘，${targetCard.name}，${targetCard.role}，${targetCard.archetype}，${targetCard.personality}${outfit}${style}，精致光影`,
          ratio: "1:1",
          longEdge: 1024,
          count: 1,
          sourceImage: null,
          sourceImages: null,
        },
      });
      const jobId = res.ids[0];
      if (!jobId) throw new Error("提交生图任务未返回任务 ID");
      setGeneratingTask({ jobId, targetId: targetCard.id, targetName: targetCard.name, kind: "avatar" });
      if (targetCard.id) {
        savePendingJobBinding({ jobId, kind: "character-avatar", targetId: targetCard.id, createdAt: Date.now() });
      }
      const wait = await waitForImageJob(jobId);
      if (!wait.settled || !wait.resultPath) {
        setStatusMsg(`「${targetCard.name}」立绘仍在后台生成：已记录任务绑定（${jobId}），切页或重启后将自动回填`);
        return;
      }
      await bindGeneratedAssetToCharacter(jobId, targetCard.id, targetCard, "avatar", wait.resultPath);
      void fetchVerifiedImageHistory(80).then(setAssets).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAvatarBusy(false);
      setGeneratingTask((prev) => (prev?.targetId === targetCard.id && prev?.kind === "avatar" ? null : prev));
    }
  };

  const handleGenerateTurnaround = async () => {
    if (!active || turnaroundBusy) return;
    const targetCard = active;
    setTurnaroundBusy(true);
    setGeneratingTask({ targetId: targetCard.id, targetName: targetCard.name, kind: "turnaround" });
    setError("");
    setStatusMsg(`正在为「${targetCard.name}」生成三视图设定表（整张设定表参考，生成期间可自由切换其他角色）…`);
    try {
      const refImgs = targetCard.avatarPath ? [targetCard.avatarPath] : null;
      const outfit = targetCard.outfitNotes?.trim() ? `，服装约束：${targetCard.outfitNotes.trim()}` : "";
      const style = targetCard.stylePrompt?.trim() ? `，画风锚点：${targetCard.stylePrompt.trim()}` : "";
      const res = await saiosRpc<{ ids: string[] }>("submit_job", {
        payload: {
          prompt: `角色三视图设定表（front view, side profile, back view），纯白干净背景，无文字水印，${targetCard.name}，${targetCard.role}，${targetCard.archetype}${outfit}${style}`,
          ratio: "16:9",
          longEdge: 1280,
          count: 1,
          sourceImage: targetCard.avatarPath ?? null,
          sourceImages: refImgs,
        },
      });
      const jobId = res.ids[0];
      if (!jobId) throw new Error("提交三视图任务未返回任务 ID");
      setGeneratingTask({ jobId, targetId: targetCard.id, targetName: targetCard.name, kind: "turnaround" });
      if (targetCard.id) {
        savePendingJobBinding({ jobId, kind: "character-turnaround", targetId: targetCard.id, createdAt: Date.now() });
      }
      const wait = await waitForImageJob(jobId);
      if (!wait.settled || !wait.resultPath) {
        setStatusMsg(`「${targetCard.name}」三视图仍在后台生成：已记录任务绑定（${jobId}），切页或重启后将自动回填`);
        return;
      }
      await bindGeneratedAssetToCharacter(jobId, targetCard.id, targetCard, "turnaround", wait.resultPath);
      void fetchVerifiedImageHistory(80).then(setAssets).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setTurnaroundBusy(false);
      setGeneratingTask((prev) => (prev?.targetId === targetCard.id && prev?.kind === "turnaround" ? null : prev));
    }
  };

  const handleRetryFailedBinding = async (fb: {
    jobId: string;
    targetId: string;
    targetName: string;
    kind: CharacterAssetKind;
    resultPath: string;
  }) => {
    const latest = itemsRef.current.find((c) => c.id === fb.targetId);
    if (!latest) {
      setError(`目标角色「${fb.targetName}」已不存在，成图仍保留在生图历史中`);
      return;
    }
    await bindGeneratedAssetToCharacter(fb.jobId, fb.targetId, latest, fb.kind, fb.resultPath);
  };

  const handleUploadLocalImage = async (file?: File) => {
    if (!file || !active || uploadingAsset) return;
    setUploadingAsset(true);
    setError("");
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(new Error("读取本地图片失败"));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      const uploaded = await saiosRpc<{ path: string }>("upload_source_image", {
        name: file.name,
        base64,
      });
      if (!uploaded?.path) throw new Error("上传图片未返回本地路径");
      if (assetTarget === "turnaround") {
        patchActive({ turnaroundPath: uploaded.path });
        setStatusMsg(`已为「${active.name}」绑定本地三视图（请点击保存落盘）`);
      } else {
        patchActive({ avatarPath: uploaded.path });
        setStatusMsg(`已为「${active.name}」绑定本地立绘（请点击保存落盘）`);
      }
      void fetchVerifiedImageHistory(80).then(setAssets).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploadingAsset(false);
    }
  };

  const handleExportCardJson = () => {
    if (!active) return;
    downloadTextFile(
      `${active.name || active.id}-character.json`,
      JSON.stringify(active, null, 2),
      "application/json",
    );
    setStatusMsg(`已导出角色卡「${active.name}」JSON`);
  };

  const handleImportCardJson = async (file?: File) => {
    if (!file) return;
    setError("");
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as Partial<CharacterCard>;
      if (!parsed?.name?.trim()) throw new Error("角色卡 JSON 缺少 name 字段");
      const imported: CharacterCard = {
        id: "",
        name: parsed.name.trim(),
        role: parsed.role || "导入角色",
        archetype: parsed.archetype || "",
        personality: parsed.personality || "",
        backstory: parsed.backstory || "",
        catchphrase: parsed.catchphrase || "",
        voiceId: parsed.voiceId || VOICE_PRESETS[0],
        avatarPath: parsed.avatarPath ?? null,
        turnaroundPath: parsed.turnaroundPath ?? null,
        outfitNotes: parsed.outfitNotes || "",
        stylePrompt: parsed.stylePrompt || "",
        tags: Array.isArray(parsed.tags) && parsed.tags.length ? parsed.tags : ["导入"],
        updatedAt: 0,
      };
      await handleSave(imported);
      setStatusMsg(`已导入角色卡「${imported.name}」`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleHandoffCharacter = (target: "video" | "comic" | "image" | "novel" | "dialogue") => {
    if (!active) return;
    const refPath = active.turnaroundPath || active.avatarPath || "";
    const promptHint = buildCharacterPromptHint(active);
    const projectId = pendingProjectIdRef.current ?? undefined;
    if (target === "dialogue") {
      navigateWithContext("dialogue", {
        projectId,
        workKey: `character:${active.id}`,
        prompt: `请基于角色卡「${active.name}（${active.role}）」完善人物弧光与跨媒介设定：${promptHint}`,
      });
      return;
    }
    if (target === "video") {
      navigateWithContext("video", {
        projectId,
        characterId: active.id,
        title: `${active.name} 角色短片`,
        imagePaths: refPath ? [refPath] : [],
      });
      return;
    }
    if (target === "comic") {
      navigateWithContext("comic", {
        projectId,
        characterId: active.id,
        storyIdea: promptHint,
        preserveIdea: true,
      });
      return;
    }
    if (target === "novel") {
      navigateWithContext("novel", {
        projectId,
        characterId: active.id,
        characterCard: active,
      });
      return;
    }
    navigateWithContext("image", {
      projectId,
      prompt: promptHint,
      sourceImagePath: refPath || undefined,
    });
  };

  const handleSpeak = async () => {
    if (!active || !active.catchphrase.trim() || speaking) return;
    setSpeaking(true);
    setError("");
    setTtsNeedsSetup(false);
    try {
      const audio = await saiosRpc<{ base64: string; mime: string }>("voice_speak", {
        text: active.catchphrase,
        voice: active.voiceId || null,
      });
      setAudioState({
        url: `data:${audio.mime};base64,${audio.base64}`,
        mime: audio.mime || "audio/mpeg",
        cardId: active.id,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      if (/语音|TTS|speech|服务|未配置|provider/i.test(msg)) {
        setTtsNeedsSetup(true);
      }
    } finally {
      setSpeaking(false);
    }
  };

  const isActiveDirty = Boolean(active?.id && dirtyIds[active.id]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">角色卡工坊</h1>
          <p className="saios-page-subtitle">角色设定持久化账本 · 立绘与三视图锚点 · 跨小说/漫画/视频/生图一键复用</p>
        </div>
        <div className="saios-head-actions">
          <input
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            placeholder="输入灵感关键词生成角色…"
            className="saios-input"
            style={{ width: 210, height: 32 }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleAiPersona();
            }}
          />
          <button type="button" disabled={busy} onClick={() => void handleAiPersona()} className="saios-btn-ghost">
            <Sparkles size={13} /> {busy ? "生成中…" : "AI 创建角色"}
          </button>
          <button type="button" onClick={() => jsonImportRef.current?.click()} className="saios-btn-ghost">
            <Upload size={13} /> 导入 JSON
          </button>
          <input
            ref={jsonImportRef}
            type="file"
            accept=".json"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleImportCardJson(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button type="button" onClick={() => void handleNew()} className="saios-btn-primary">
            <Plus size={14} /> 新建角色卡
          </button>
        </div>
      </div>

      {generatingTask && (
        <div
          className="saios-subcard"
          style={{
            borderColor: "rgb(56 189 248 / 50%)",
            padding: "8px 12px",
            fontSize: 12,
            color: "#bae6fd",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span>
            ⏳ 正在为角色「{generatingTask.targetName}」生成
            {generatingTask.kind === "turnaround" ? "三视图设定表" : "立绘头像"}
            {generatingTask.jobId ? `（任务 ${generatingTask.jobId}）` : ""}… 你可自由切换浏览其他角色，完成后仅更新原角色素材字段
          </span>
        </div>
      )}

      {failedBindings.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {failedBindings.map((fb) => (
            <div
              key={fb.jobId}
              className="saios-subcard"
              style={{
                borderColor: "rgb(251 191 36 / 55%)",
                padding: "10px 12px",
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                fontSize: 12,
              }}
            >
              <img
                src={saiosAssetUrl(fb.resultPath)}
                alt={`${fb.targetName} 待重试绑定成图`}
                onClick={() => setLightbox({ src: saiosAssetUrl(fb.resultPath), title: `${fb.targetName} · 待重试绑定成图` })}
                style={{ width: 54, height: 54, objectFit: "cover", borderRadius: 6, cursor: "zoom-in" }}
              />
              <div style={{ flex: 1, minWidth: 200 }}>
                <div style={{ color: "#fde68a", fontWeight: 700 }}>
                  「{fb.targetName}」{fb.kind === "turnaround" ? "三视图设定表" : "立绘"}已生成，但写入档案失败（任务 {fb.jobId}）
                </div>
                <div style={{ fontSize: 11, color: "var(--saios-muted)", marginTop: 2 }}>
                  原因：{fb.reason} · 图片已安全保留在本地，重试不会重复生图
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRetryFailedBinding(fb)}
                className="saios-btn-primary is-sm"
              >
                <RefreshCw size={11} /> 重试绑定
              </button>
              <button
                type="button"
                onClick={() => setFailedBindings((prev) => prev.filter((item) => item.jobId !== fb.jobId))}
                className="saios-btn-ghost is-sm"
              >
                暂存图库并忽略
              </button>
            </div>
          ))}
        </div>
      )}

      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {statusMsg}
        </div>
      )}
      {error && (
        <div
          className="saios-subcard"
          style={{
            borderColor: "rgb(255 91 121 / 55%)",
            padding: "8px 12px",
            fontSize: 12,
            color: "#ffd1dc",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span>⚠ {error}</span>
          {ttsNeedsSetup && (
            <button type="button" onClick={() => navigateSaios("model-router")} className="saios-btn-ghost is-sm">
              前往模型路由配置语音服务 →
            </button>
          )}
        </div>
      )}

      <div className="saios-cols-3-char">
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 6 }}>
            <h2 className="saios-panel-title">
              角色库 ({loading && items.length === 0 ? "…" : `${filteredItems.length}/${items.length}`})
            </h2>
          </div>
          <div style={{ display: "flex", gap: 6 }}>
            <div style={{ position: "relative", flex: 1 }}>
              <Search
                size={12}
                style={{
                  position: "absolute",
                  left: 9,
                  top: "50%",
                  transform: "translateY(-50%)",
                  color: "var(--saios-muted)",
                }}
              />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜角色名、定位、标签…"
                className="saios-input"
                style={{ paddingLeft: 26, height: 30, fontSize: 12 }}
              />
            </div>
            {allTags.length > 0 && (
              <select
                aria-label="按标签筛选角色"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                className="saios-select"
                style={{ width: 92, height: 30, fontSize: 11.5 }}
              >
                <option value="">全部标签</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="saios-grid-3" style={{ gap: 10 }}>
            {filteredItems.map((c) => {
              const isDirty = Boolean(dirtyIds[c.id]);
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedId(c.id)}
                  className={`saios-subcard is-clickable ${active?.id === c.id ? "is-active" : ""}`}
                  style={{ padding: 0, gap: 0, overflow: "hidden", textAlign: "left" }}
                >
                  <div
                    className="saios-thumb"
                    style={{
                      height: 102,
                      borderRadius: 0,
                      border: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      background: "linear-gradient(145deg, rgb(24 44 82 / 75%), rgb(10 18 36 / 90%))",
                    }}
                  >
                    {c.avatarPath ? (
                      <img src={saiosAssetUrl(c.avatarPath)} alt={c.name} />
                    ) : (
                      <span style={{ fontSize: 28, fontWeight: 800, color: "rgb(147 197 253 / 78%)" }}>
                        {characterInitial(c.name)}
                      </span>
                    )}
                  </div>
                  <div style={{ padding: "8px 10px" }}>
                    <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff", display: "flex", alignItems: "center", gap: 4 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
                      {isDirty && <span style={{ color: "#fbbf24", fontSize: 10 }}>●</span>}
                    </div>
                    <div style={{ marginTop: 4, display: "flex", gap: 4, flexWrap: "wrap" }}>
                      <span className="saios-tag">{c.role}</span>
                      {c.turnaroundPath && <span className="saios-tag is-green">三视图</span>}
                    </div>
                  </div>
                </button>
              );
            })}
            {filteredItems.length === 0 && (
              <div style={{ gridColumn: "1 / -1", fontSize: 12, color: "var(--saios-muted)", padding: "16px 4px" }}>
                没有匹配当前筛选条件的角色卡。
              </div>
            )}
          </div>
        </section>

        {active && (
          <section className="saios-panel" style={{ justifyContent: "space-between", gap: 10 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <h2 className="saios-panel-title">角色档案编辑</h2>
                  <span className={`saios-tag ${isActiveDirty ? "is-amber" : "is-green"}`}>
                    {isActiveDirty ? "有未保存修改" : "已保存"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button type="button" disabled={avatarBusy} onClick={() => void handleGenerateAvatar()} className="saios-btn-ghost is-sm">
                    <ImageIcon size={12} /> {avatarBusy ? "绘制立绘中…" : "AI 生成立绘"}
                  </button>
                  <button type="button" disabled={turnaroundBusy} onClick={() => void handleGenerateTurnaround()} className="saios-btn-ghost is-sm">
                    <Sparkles size={12} /> {turnaroundBusy ? "生成三视图中…" : "生成三视图锚点"}
                  </button>
                  <button type="button" onClick={handleExportCardJson} className="saios-btn-ghost is-sm">
                    <Download size={12} /> 导出 JSON
                  </button>
                  {items.length > 1 && (
                    <button type="button" onClick={() => void handleDelete(active.id)} className="saios-btn-ghost is-sm is-danger">
                      <Trash2 size={12} /> 删除
                    </button>
                  )}
                </div>
              </div>

              <div className="saios-grid-2" style={{ gap: 8 }}>
                <input value={active.name} onChange={(e) => patchActive({ name: e.target.value })} placeholder="角色名" className="saios-input" />
                <input value={active.role} onChange={(e) => patchActive({ role: e.target.value })} placeholder="定位 / 身份" className="saios-input" />
              </div>
              <input value={active.archetype} onChange={(e) => patchActive({ archetype: e.target.value })} placeholder="原型特征" className="saios-input" />
              <textarea rows={2} value={active.personality} onChange={(e) => patchActive({ personality: e.target.value })} placeholder="性格特征…" className="saios-textarea" />
              <textarea rows={3} value={active.backstory} onChange={(e) => patchActive({ backstory: e.target.value })} placeholder="人物背景故事…" className="saios-textarea" />
              <input value={active.catchphrase} onChange={(e) => patchActive({ catchphrase: e.target.value })} placeholder="经典台词（可点击下方语音朗读）" className="saios-input" />
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div>
                  <div className="saios-field-label"><span>服装与外貌固定约束</span></div>
                  <input
                    value={active.outfitNotes ?? ""}
                    onChange={(e) => patchActive({ outfitNotes: e.target.value })}
                    placeholder="如：银白机能风衣、左眼星纹、黑色长靴"
                    className="saios-input"
                  />
                </div>
                <div>
                  <div className="saios-field-label"><span>跨媒介画风锚点</span></div>
                  <input
                    value={active.stylePrompt ?? ""}
                    onChange={(e) => patchActive({ stylePrompt: e.target.value })}
                    placeholder="如：赛博电影级厚涂、冷暖对比光"
                    className="saios-input"
                  />
                </div>
              </div>

              {active.turnaroundPath && (
                <div className="saios-subcard" style={{ padding: 10, gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <span style={{ fontSize: 11.5, color: "#9cf7d1" }}>✓ 已绑定角色三视图设定表（整张设定表参考，完整比例展示）</span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setLightbox({
                            src: saiosAssetUrl(active.turnaroundPath!),
                            title: `${active.name} · 角色三视图设定表`,
                          })
                        }
                        className="saios-btn-ghost is-sm"
                      >
                        <Maximize2 size={11} /> 放大查看
                      </button>
                      <button
                        type="button"
                        onClick={() => patchActive({ turnaroundPath: null })}
                        className="saios-btn-ghost is-sm is-danger"
                      >
                        解绑
                      </button>
                    </div>
                  </div>
                  <img
                    src={saiosAssetUrl(active.turnaroundPath)}
                    alt={`${active.name} 三视图`}
                    onClick={() =>
                      setLightbox({
                        src: saiosAssetUrl(active.turnaroundPath!),
                        title: `${active.name} · 角色三视图设定表`,
                      })
                    }
                    style={{
                      width: "100%",
                      maxHeight: 220,
                      objectFit: "contain",
                      borderRadius: 8,
                      background: "rgb(4 10 22 / 75%)",
                      cursor: "zoom-in",
                    }}
                  />
                </div>
              )}

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button type="button" onClick={() => handleHandoffCharacter("dialogue")} className="saios-btn-ghost is-sm">
                  <MessageSquare size={12} /> 交给对话 →
                </button>
                <button type="button" onClick={() => handleHandoffCharacter("novel")} className="saios-btn-ghost is-sm">
                  <BookOpen size={12} /> 送入小说设定 →
                </button>
                <button type="button" onClick={() => handleHandoffCharacter("comic")} className="saios-btn-ghost is-sm">
                  送入漫画参考 →
                </button>
                <button type="button" onClick={() => handleHandoffCharacter("video")} className="saios-btn-ghost is-sm">
                  送入视频分镜 →
                </button>
                <button type="button" onClick={() => handleHandoffCharacter("image")} className="saios-btn-ghost is-sm">
                  送入生图参考 →
                </button>
              </div>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="saios-grid-2" style={{ gap: 10 }}>
                <button type="button" disabled={speaking} onClick={() => void handleSpeak()} className="saios-btn-ghost">
                  <Volume2 size={13} /> {speaking ? "合成语音中…" : "试听台词 TTS"}
                </button>
                <button type="button" onClick={() => void handleSave()} className="saios-btn-primary">
                  <Save size={13} /> {isActiveDirty ? "保存未落盘修改" : "保存档案"}
                </button>
              </div>
              {audioState && audioState.cardId === active.id && (
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <audio src={audioState.url} controls autoPlay style={{ flex: 1, height: 34 }} />
                  <a
                    href={audioState.url}
                    download={`${active.name || active.id}-voice.${audioExtensionFromMime(audioState.mime)}`}
                    className="saios-btn-ghost is-sm"
                    style={{ textDecoration: "none" }}
                  >
                    <Download size={12} /> 下载
                  </a>
                </div>
              )}
            </div>
          </section>
        )}

        <aside className="saios-panel" style={{ gap: 12 }}>
          <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 6 }}>
            <h2 className="saios-panel-title">立绘、音色与资产绑定</h2>
            <span className="saios-tag is-green">CosyVoice / OpenAI</span>
          </div>
          {active && (
            <>
              <div className="saios-subcard" style={{ padding: 10, gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: "#dbeafe" }}>角色主立绘</span>
                  {active.avatarPath && (
                    <div style={{ display: "flex", gap: 4 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setLightbox({
                            src: saiosAssetUrl(active.avatarPath!),
                            title: `${active.name} · 角色主立绘`,
                          })
                        }
                        className="saios-btn-ghost is-sm"
                      >
                        <Maximize2 size={11} /> 放大
                      </button>
                      <button
                        type="button"
                        onClick={() => patchActive({ avatarPath: null })}
                        className="saios-btn-ghost is-sm is-danger"
                      >
                        清除
                      </button>
                    </div>
                  )}
                </div>
                <div
                  style={{
                    width: "100%",
                    height: 200,
                    borderRadius: 10,
                    overflow: "hidden",
                    background: "linear-gradient(145deg, rgb(24 44 82 / 75%), rgb(10 18 36 / 90%))",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {active.avatarPath ? (
                    <img
                      src={saiosAssetUrl(active.avatarPath)}
                      alt={`${active.name} 主立绘`}
                      onClick={() =>
                        setLightbox({
                          src: saiosAssetUrl(active.avatarPath!),
                          title: `${active.name} · 角色主立绘`,
                        })
                      }
                      style={{ width: "100%", height: "100%", objectFit: "contain", cursor: "zoom-in" }}
                    />
                  ) : (
                    <div style={{ textAlign: "center", color: "var(--saios-muted)", fontSize: 12 }}>
                      <div style={{ fontSize: 38, fontWeight: 800, color: "rgb(147 197 253 / 75%)" }}>
                        {characterInitial(active.name)}
                      </div>
                      <div>尚未绑定立绘，可 AI 生成或从下方选取</div>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="saios-field-label"><span>音色预设</span></div>
                <select
                  value={VOICE_PRESETS.includes(active.voiceId) ? active.voiceId : ""}
                  onChange={(e) => e.target.value && patchActive({ voiceId: e.target.value })}
                  className="saios-select"
                  style={{ marginBottom: 8 }}
                >
                  <option value="">自定义音色 ID…</option>
                  {VOICE_PRESETS.map((v) => (
                    <option key={v} value={v}>
                      {v.split("/").pop() || v}
                    </option>
                  ))}
                </select>
                <div className="saios-field-label"><span>音色 ID（可自定义）</span></div>
                <input
                  value={active.voiceId}
                  onChange={(e) => patchActive({ voiceId: e.target.value })}
                  className="saios-input"
                  style={{ fontFamily: "var(--font-mono)", fontSize: 11.5 }}
                />
              </div>

              <div>
                <div className="saios-field-label"><span>标签（逗号分隔）</span></div>
                <input
                  value={(active.tags ?? []).join(", ")}
                  onChange={(e) =>
                    patchActive({
                      tags: e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="saios-input"
                />
              </div>

              <div className="saios-subcard" style={{ padding: 10, gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: "#dbeafe" }}>绑定本地图片</span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button
                      type="button"
                      onClick={() => setAssetTarget("avatar")}
                      className={assetTarget === "avatar" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                    >
                      设为立绘
                    </button>
                    <button
                      type="button"
                      onClick={() => setAssetTarget("turnaround")}
                      className={assetTarget === "turnaround" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                    >
                      设为三视图
                    </button>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    value={assetQuery}
                    onChange={(e) => setAssetQuery(e.target.value)}
                    placeholder="按提示词/文件名筛选…"
                    className="saios-input"
                    style={{ flex: 1, height: 30, fontSize: 11.5 }}
                  />
                  <button
                    type="button"
                    disabled={uploadingAsset}
                    onClick={() => imageUploadRef.current?.click()}
                    className="saios-btn-ghost is-sm"
                  >
                    <Upload size={11} /> {uploadingAsset ? "上传中…" : "上传"}
                  </button>
                  <input
                    ref={imageUploadRef}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      void handleUploadLocalImage(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </div>
                {filteredAssets.length > 0 ? (
                  <>
                    <div className="saios-grid-3" style={{ gap: 6 }}>
                      {filteredAssets.map((a) => {
                        const isSelected =
                          assetTarget === "turnaround"
                            ? active.turnaroundPath === a.assetPath
                            : active.avatarPath === a.assetPath;
                        return (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => {
                              if (assetTarget === "turnaround") {
                                patchActive({ turnaroundPath: a.assetPath });
                                setStatusMsg(`已将素材设为「${active.name}」三视图（点击保存落盘）`);
                              } else {
                                patchActive({ avatarPath: a.assetPath });
                                setStatusMsg(`已将素材设为「${active.name}」立绘（点击保存落盘）`);
                              }
                            }}
                            className="saios-thumb"
                            title={a.prompt || a.assetPath}
                            style={{
                              height: 56,
                              cursor: "pointer",
                              borderColor: isSelected ? "var(--saios-cyan)" : undefined,
                            }}
                          >
                            <img src={saiosAssetUrl(a.assetPath)} alt={a.prompt || "本地资产"} />
                          </button>
                        );
                      })}
                    </div>
                    {assets.length > 12 && (
                      <button
                        type="button"
                        onClick={() => setShowAllAssets((v) => !v)}
                        className="saios-btn-ghost is-sm"
                        style={{ alignSelf: "flex-start" }}
                      >
                        {showAllAssets ? "收起资产列表" : `展开全部 ${assets.length} 张资产`}
                      </button>
                    )}
                  </>
                ) : (
                  <div style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                    暂无匹配的本地图片，可直接点击「上传」或用上方「AI 生成立绘 / 三视图」。
                  </div>
                )}
              </div>
            </>
          )}
        </aside>
      </div>

      {lightbox && (
        <div
          role="dialog"
          aria-label={lightbox.title}
          onClick={() => setLightbox(null)}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgb(4 8 18 / 84%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          <div
            className="saios-card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: "90vw",
              maxHeight: "90vh",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <strong style={{ fontSize: 13.5, color: "#fff" }}>{lightbox.title}</strong>
              <button type="button" onClick={() => setLightbox(null)} className="saios-btn-ghost is-sm" aria-label="关闭大图">
                <X size={13} /> 关闭
              </button>
            </div>
            <img
              src={lightbox.src}
              alt={lightbox.title}
              style={{ maxWidth: "82vw", maxHeight: "76vh", objectFit: "contain", borderRadius: 8 }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
