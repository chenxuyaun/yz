import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import { DragDropProvider } from "@dnd-kit/react";
import {
  AlertTriangle,
  ArrowLeft,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Command,
  Download,
  EyeOff,
  Film,
  GitBranch,
  History,
  Layers,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Palette,
  Pause,
  Play,
  Plus,
  Replace,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Wand2,
  Workflow,
  X,
} from "lucide-react";
import {
  consumePageContext,
  formatUnixTime,
  navigateSaios,
  navigateWithContext,
  novelRuntime,
  parseAiJson,
  saiosRpc,
  useSaiosInit,
  type CharacterCard,
  type NovelBook,
  type NovelChapter,
  type NovelCollabMember,
  type NovelContinueBranch,
  type NovelRevision,
  type NovelWorkflowGraph,
} from "../saios-api";
import { useCloseProtection } from "../close-protection";
import { OPENING_INSPIRATIONS } from "./novel/quick-openings";
import { creativeRuntime, type KernelMemoryRecord } from "../../runtime/contracts/creative-runtime";
import type * as Y from "yjs";
import { NovelCanonView } from "./novel/NovelCanonView";
import { NovelCockpitPanel } from "./novel/NovelCockpitPanel";
import { NovelCollabPanel } from "./novel/NovelCollabPanel";
import { NovelCommandPalette, type NovelCommandItem } from "./novel/NovelCommandPalette";
import { NovelDeconstructModal } from "./novel/NovelDeconstructModal";
import { NovelDiffReview } from "./novel/NovelDiffReview";
import { NovelOutlinePlannerView } from "./novel/NovelOutlinePlannerView";
import { NovelScriptPanel } from "./novel/NovelScriptPanel";
import { NovelTiptapEditor } from "./novel/NovelTiptapEditor";
import { NovelWorkflowEditor } from "./novel/NovelWorkflowEditor";
import { filterSelectedCanonSync, parseNovelBranches } from "./novel/novel-agi-helpers";
import { SortableChapterItem } from "./novel/SortableChapterItem";
import { VirtualizedChapterList } from "./novel/VirtualizedChapterList";
import {
  canEditChapter,
  createNovelCollabSession,
  loadCollabConfig,
  saveCollabConfig,
  type CollabConnectionState,
  type CollabPeerPresence,
  type NovelCollabConfig,
} from "./novel/novel-collab";
import {
  loadSyncConfig,
  runBidirectionalSync,
  saveSyncConfig,
  type NovelSyncConfig,
} from "./novel/novel-sync";
import {
  exportNovelBundle,
  exportNovelDocx,
  exportNovelMarkdown,
  exportNovelTxt,
  pickAndReadNovelBundle,
} from "./novel/novel-export";
import { useNovelUiStore } from "./novel/novel-ui-store";
import {
  parseCanonSyncSafe,
  parseCriticReportSafe,
  parseImpactReportSafe,
} from "./novel/novel-schemas";
import {
  countNovelWords,
  mergeCharacterCardIntoCanon,
  normalizeChapterStatus,
  novelUid,
  pickDefaultNovelChapterId,
  reorderNovelChapters,
  type AiProposal,
  type NovelCanonSyncResult,
  type NovelCriticIssue,
  type NovelCriticReport,
  type NovelDepthMode,
  type NovelImpactReport,
  type NovelLoopStepStatus,
  type NovelWorkflowLifecycle,
} from "./novel/novel-types";

const AUTOSAVE_PREFIX = "yuncai:novel:autosave:";
const novelQueryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 1 } },
});

function severityMeta(sev: NovelCriticIssue["severity"]): { label: string; cls: string } {
  if (sev === "critical" || sev === "high") return { label: "严重冲突", cls: "is-rose" };
  if (sev === "logic_risk" || sev === "medium") return { label: "逻辑风险", cls: "is-amber" };
  if (sev === "author_judgment") return { label: "待作者判断", cls: "" };
  return { label: "风格建议", cls: "is-emerald" };
}

export function SaiosNovelPage() {
  return (
    <QueryClientProvider client={novelQueryClient}>
      <SaiosNovelPageInner />
    </QueryClientProvider>
  );
}

function SaiosNovelPageInner() {
  const queryClient = useQueryClient();
  const [books, setBooks] = useState<NovelBook[]>([]);
  const [bookId, setBookId] = useState("");
  const bookIdRef = useRef("");
  const [chapterId, setChapterId] = useState("");
  const linkedRevisionRef = useRef("");
  const [revisionEditor, setRevisionEditor] = useState<{ revision: NovelRevision; content: string } | null>(null);
  const chapterVersionRef = useRef(0);

  const {
    depthMode,
    workspaceMode,
    layoutMode,
    rightTab,
    leftWidth,
    rightWidth,
    showCmdPalette,
    showCockpit,
    showStylePrefs,
    showFindReplace,
    showOutlinePanel,
    showAdvancedAi,
    setDepthMode,
    setWorkspaceMode,
    setLayoutMode,
    setRightTab,
    setLeftWidth,
    setRightWidth,
    setShowCmdPalette,
    setShowCockpit,
    setShowStylePrefs,
    setShowFindReplace,
    setShowOutlinePanel,
    setShowAdvancedAi,
  } = useNovelUiStore();

  const [chapterQuery, setChapterQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "draft" | "review" | "canon">("all");
  const [collapsedVols, setCollapsedVols] = useState<Record<string, boolean>>({});
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [newBeatText, setNewBeatText] = useState("");
  const [newStyleMem, setNewStyleMem] = useState("");
  // P0-2 作者高频词库（用户级，跨所有作品）
  const [userWords, setUserWords] = useState<string[]>([]);
  const [newUserWord, setNewUserWord] = useState("");
  // P1-3 一键开篇
  const [openingInspId, setOpeningInspId] = useState<string | null>(null);
  const [openingBusy, setOpeningBusy] = useState(false);
  // P1-4 写作线长期记忆（domain=novel，用户确认事实优先于 AI 推断）
  const [novelMemories, setNovelMemories] = useState<KernelMemoryRecord[]>([]);
  const [newMemoryKey, setNewMemoryKey] = useState("");
  const [newMemoryValue, setNewMemoryValue] = useState("");

  const [saveState, setSaveState] = useState<"synced" | "dirty" | "autosaved">("synced");
  // P0-1 关窗保护：把脏状态与保存动作登记给 Shell 的关窗监听器。
  // 注意 autosaved 只是「草稿进了 localStorage」，关窗前仍要正式落库，故不等于 synced 就算脏。
  const { setDirty, registerSaveHandler } = useCloseProtection();
  useEffect(() => {
    setDirty(saveState !== "synced");
  }, [saveState, setDirty]);
  const handleSaveBookRef = useRef<(nextBook?: NovelBook) => Promise<boolean>>(async () => false);
  const [aiNote, setAiNote] = useState("");
  const [injectCanon, setInjectCanon] = useState(true);
  const [proposal, setProposal] = useState<AiProposal | null>(null);
  const [criticReport, setCriticReport] = useState<NovelCriticReport | null>(null);
  const [impactReport, setImpactReport] = useState<NovelImpactReport | null>(null);
  const [pendingCanonSync, setPendingCanonSync] = useState<NovelCanonSyncResult | null>(null);
  const [loopSteps, setLoopSteps] = useState<[NovelLoopStepStatus, NovelLoopStepStatus, NovelLoopStepStatus]>([
    "idle",
    "idle",
    "idle",
  ]);
  const [workflowLifecycle, setWorkflowLifecycle] = useState<NovelWorkflowLifecycle>("idle");
  const taskCtrlRef = useRef<{ taskId: string; paused: boolean; cancelled: boolean }>({
    taskId: "",
    paused: false,
    cancelled: false,
  });

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedText, setSelectedText] = useState("");

  const [newBookTitle, setNewBookTitle] = useState("");
  const [newBookGenre, setNewBookGenre] = useState("科幻冒险");
  const [showNewBook, setShowNewBook] = useState(false);
  const [returnThreadId, setReturnThreadId] = useState<string | undefined>(undefined);
  const [showDeconstructModal, setShowDeconstructModal] = useState(false);
  const [showScriptPanel, setShowScriptPanel] = useState(false);
  const [branchOptions, setBranchOptions] = useState<NovelContinueBranch[]>([]);
  const [selectedCanonChars, setSelectedCanonChars] = useState<Set<string>>(new Set());
  const [selectedCanonFs, setSelectedCanonFs] = useState<Set<string>>(new Set());
  const [includeCanonTimeline, setIncludeCanonTimeline] = useState(true);
  const [aiBusy, setAiBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");

  // ── 跨设备云端同步与实时多人协作 ──
  const [showCollabPanel, setShowCollabPanel] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [syncConfig, setSyncConfig] = useState<NovelSyncConfig>(() => loadSyncConfig());
  const [syncBusy, setSyncBusy] = useState(false);
  const [collabConfig, setCollabConfig] = useState<NovelCollabConfig>(() => loadCollabConfig());
  const [collabStatus, setCollabStatus] = useState<CollabConnectionState>("local");
  const [collabDetail, setCollabDetail] = useState("");
  const [collabPeers, setCollabPeers] = useState<CollabPeerPresence[]>([]);
  const [collabDoc, setCollabDoc] = useState<Y.Doc | null>(null);
  const canEditCurrentChapter = !collabConfig.enabled || canEditChapter(collabConfig.role);

  const loadBooks = useCallback(async () => {
    try {
      const res = await queryClient.fetchQuery({
        queryKey: ["novel", "books"],
        queryFn: () => novelRuntime.listBooks(),
      });
      setError("");
      const loaded = res.books ?? [];
      // 问题 6：自动暂存此前只写不读，切页/重启后草稿从未恢复。
      // 这里按书 id 找回本地未保存草稿：本地 savedAt 不早于服务端 updatedAt 才应用，
      // 防止旧快照覆盖刚保存过的正式数据。
      const restored: string[] = [];
      const withDrafts = loaded.map((b) => {
        try {
          const raw = localStorage.getItem(`${AUTOSAVE_PREFIX}${b.id}`);
          if (!raw) return b;
          const parsed = JSON.parse(raw) as { savedAt?: number; book?: NovelBook };
          // savedAt 是毫秒，服务端 updatedAt 是秒；统一到毫秒再比较，
          // 否则旧本地草稿会永远压过对话刚写入的正式正文。
          const serverMs = (b.updatedAt ?? 0) < 1_000_000_000_000 ? (b.updatedAt ?? 0) * 1000 : (b.updatedAt ?? 0);
          if (parsed?.book && (parsed.savedAt ?? 0) >= serverMs) {
            restored.push(b.title || b.id);
            // 对话中枢可能已在别处改写某一章：该章以服务端 updatedAt 更新者为准，
            // 只把本地草稿里未被服务端改过的章节合并回来，避免旧正文压掉确认版本。
            const draft = parsed.book;
            const chapters = (draft.chapters ?? []).map((chapter) => {
              const stored = (b.chapters ?? []).find((item) => item.id === chapter.id);
              return stored && (stored.updatedAt ?? 0) > (chapter.updatedAt ?? 0) ? stored : chapter;
            });
            return { ...b, ...draft, chapters };
          }
        } catch {
          // 草稿损坏就忽略，用服务端版本
        }
        return b;
      });
      setBooks(withDrafts);
      if (restored.length) {
        setStatusMsg(`已恢复未保存草稿：${restored.join("、")}，请检查后点「保存」落盘`);
        setSaveState("autosaved");
      }
      const ctx = consumePageContext<{
        prompt?: string;
        bookId?: string;
        projectId?: string;
        sourceVersion?: string;
        chapterId?: string;
        revisionId?: string;
        characterId?: string;
        characterCard?: CharacterCard;
        returnThreadId?: string;
      }>("novel");
      if (ctx?.returnThreadId) setReturnThreadId(ctx.returnThreadId);
      if (ctx?.revisionId) linkedRevisionRef.current = ctx.revisionId;
      if (ctx?.prompt) setAiNote(ctx.prompt);
      if (ctx?.projectId) {
        const targetId = ctx.bookId || bookIdRef.current || withDrafts[0]?.id;
        if (targetId) void bindWorkToPendingProject("novel", targetId, ctx.projectId);
      }
      if (withDrafts.length) {
        const params = new URLSearchParams(window.location.search);
        const urlMode = params.get("novelMode");
        if (
          urlMode === "planner" ||
          urlMode === "canon" ||
          urlMode === "studio" ||
          urlMode === "workflow"
        ) {
          setWorkspaceMode(urlMode);
        }
        const urlBookId = params.get("bookId");
        const urlChapterId = params.get("chapterId");
        const targetBookId = ctx?.bookId || bookIdRef.current || urlBookId;
        const foundBook = targetBookId ? withDrafts.find((b) => b.id === targetBookId) : undefined;
        const pickedBook = foundBook ?? withDrafts[0];
        if (ctx?.bookId && !foundBook) {
          setError(`未找到目标书目（ID：${ctx.bookId}，可能已被删除）。已打开默认书目，可从上方选择或新建小说。`);
        }
        bookIdRef.current = pickedBook.id;
        setBookId(pickedBook.id);
        if (pickedBook.chapters?.length) {
          const explicitChapterId = ctx?.chapterId || urlChapterId || "";
          if (ctx?.chapterId && !pickedBook.chapters.some((c) => c.id === ctx.chapterId)) {
            setStatusMsg(`已打开所属书目《${pickedBook.title}》，但原目标章节已不存在，已恢复最近写作章节`);
          }
          setChapterId((prev) => {
            const preferred = explicitChapterId || (ctx?.bookId ? "" : prev || "");
            return pickDefaultNovelChapterId(pickedBook.chapters, preferred);
          });
        }
        // 从角色卡工坊送入：将角色合并到当前书目正史设定，避免静默丢弃
        const incomingCard = ctx?.characterCard;
        const incomingCharId = ctx?.characterId;
        if (incomingCard || incomingCharId) {
          const resolveCard = async (): Promise<CharacterCard | null> => {
            if (incomingCard) return incomingCard;
            try {
              const charRes = await saiosRpc<{ items: CharacterCard[] }>("saios_character_list");
              return (charRes.items ?? []).find((c) => c.id === incomingCharId) ?? null;
            } catch {
              return null;
            }
          };
          void resolveCard().then((card) => {
            if (!card) return;
            setBooks((prevBooks) =>
              prevBooks.map((b) => {
                if (b.id !== pickedBook.id) return b;
                const merged = mergeCharacterCardIntoCanon(
                  b.characterStates ?? [],
                  card,
                  "角色工坊导入",
                );
                return { ...b, characterStates: merged.list };
              }),
            );
            setSaveState("dirty");
            setWorkspaceMode("canon");
            setStatusMsg(`已将角色「${card.name}」导入《${pickedBook.title}》故事设定（点击「保存」落盘）`);
          });
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useSaiosInit(loadBooks);

  const activeBook = books.find((b) => b.id === bookId) ?? books[0];
  const activeChapter =
    activeBook?.chapters.find((c) => c.id === chapterId) ?? activeBook?.chapters[0];

  // 从对话卡打开时带 revisionId：直接在章节版本里定位并打开修订稿编辑。
  useEffect(() => {
    if (!activeChapter) return;
    const rid = linkedRevisionRef.current || new URLSearchParams(window.location.search).get("revisionId") || "";
    if (!rid) return;
    const rev = (activeChapter.revisions ?? []).find((r) => r.id === rid);
    if (rev) {
      linkedRevisionRef.current = rid;
      setRevisionEditor({ revision: rev, content: rev.content });
    } else if (linkedRevisionRef.current) {
      linkedRevisionRef.current = "";
      setStatusMsg(`已打开《${activeChapter.title}》，但目标修订版本（${rid}）不存在；当前正文与历史版本均已保留`);
    }
  }, [activeChapter?.id, activeChapter?.revisions?.length]);

  // P0-2 作者高频词库：进入小说页时加载一次（用户级词表，跨作品共享）
  useEffect(() => {
    novelRuntime
      .userWords()
      .then((res) => setUserWords(res.words))
      .catch(() => {
        // 词表加载失败不阻塞创作（如 Web 模式下 RPC 不可用时）
      });
    // P1-4 加载写作线长期记忆（domain=novel）
    creativeRuntime.memory
      .query("novel")
      .then(setNovelMemories)
      .catch(() => {
        // 记忆加载失败不阻塞创作
      });
  }, []);
  const refreshNovelMemories = () => {
    creativeRuntime.memory.query("novel").then(setNovelMemories).catch(() => {});
  };
  const handleAddNovelMemory = async () => {
    const key = newMemoryKey.trim();
    const value = newMemoryValue.trim();
    if (!key || !value) return;
    try {
      await creativeRuntime.memory.upsert({
        id: `novel-manual-${Date.now()}`,
        domain: "novel",
        kind: "preference",
        key,
        value,
        confidence: 1.0,
        source: "user_confirmed",
        expiresAt: null,
      });
      setNewMemoryKey("");
      setNewMemoryValue("");
      refreshNovelMemories();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const handleForgetNovelMemory = async (id: string) => {
    try {
      await creativeRuntime.memory.forget(id);
      refreshNovelMemories();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const handleAddUserWord = async () => {
    const trimmed = newUserWord.trim();
    if (!trimmed) return;
    try {
      const res = await novelRuntime.addUserWord(trimmed);
      setUserWords(res.words);
      setNewUserWord("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const handleRemoveUserWord = async (word: string) => {
    try {
      const res = await novelRuntime.removeUserWord(word);
      setUserWords(res.words);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // 路由参数同步：刷新或浏览器前进后退时保留当前工作空间、书目与章节
  useEffect(() => {
    if (!activeBook?.id) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("novelMode", workspaceMode);
      url.searchParams.set("bookId", activeBook.id);
      if (activeChapter?.id) url.searchParams.set("chapterId", activeChapter.id);
      window.history.replaceState(null, "", url.toString());
    } catch {
      // ignore
    }
  }, [workspaceMode, activeBook?.id, activeChapter?.id]);

  const handleRunSyncNow = useCallback(async () => {
    if (syncBusy) return;
    setSyncBusy(true);
    setError("");
    try {
      const res = await runBidirectionalSync(syncConfig.endpointUrl, syncConfig.authToken, books);
      if (res.books?.length) {
        setBooks(res.books);
        queryClient.setQueryData(["novel", "books"], { books: res.books });
      }
      const summary = `拉取 ${res.pulledCount} · 合并 ${res.mergedCount} · 推送 ${res.pushedCount}`;
      const nextCfg: NovelSyncConfig = {
        ...syncConfig,
        lastSyncedAt: res.syncedAt || Math.floor(Date.now() / 1000),
        lastSummary: summary,
      };
      setSyncConfig(nextCfg);
      saveSyncConfig(nextCfg);
      setStatusMsg(`跨设备双向同步完成（${summary}）`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncBusy(false);
    }
  }, [syncBusy, syncConfig, books, queryClient]);

  useEffect(() => {
    if (!syncConfig.enabled || syncConfig.intervalSec <= 0) return;
    const timer = window.setInterval(() => {
      void handleRunSyncNow();
    }, syncConfig.intervalSec * 1000);
    return () => window.clearInterval(timer);
  }, [syncConfig.enabled, syncConfig.intervalSec, handleRunSyncNow]);

  useEffect(() => {
    if (!collabConfig.enabled || !activeBook?.id || !activeChapter?.id) {
      setCollabDoc(null);
      setCollabStatus("local");
      setCollabDetail("");
      setCollabPeers([]);
      return;
    }
    const session = createNovelCollabSession({
      bookId: activeBook.id,
      chapterId: activeChapter.id,
      config: collabConfig,
      onStatus: (state, detail) => {
        setCollabStatus(state);
        setCollabDetail(detail ?? "");
      },
      onPeers: (peers) => setCollabPeers(peers),
    });
    setCollabDoc(session.ydoc);
    return () => {
      session.destroy();
      setCollabDoc(null);
    };
  }, [collabConfig, activeBook?.id, activeChapter?.id]);

  // 防抖自动暂存到 localStorage（防崩溃/断网丢稿）
  useEffect(() => {
    if (!activeBook?.id || saveState !== "dirty") return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          `${AUTOSAVE_PREFIX}${activeBook.id}`,
          JSON.stringify({ savedAt: Date.now(), book: activeBook }),
        );
        setSaveState("autosaved");
      } catch {
        // 忽略存储配额错误
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [activeBook, saveState]);

  // 全局快捷键：Ctrl+K / Ctrl+Shift+P 打开命令面板；Esc 退出临时面板或专注模式
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || (e.shiftKey && e.key.toLowerCase() === "p"))) {
        e.preventDefault();
        setShowCmdPalette((v) => !v);
      } else if (e.key === "Escape") {
        if (showCmdPalette) setShowCmdPalette(false);
        else if (showCockpit) setShowCockpit(false);
        else if (showStylePrefs) setShowStylePrefs(false);
        else if (showFindReplace) setShowFindReplace(false);
        else if (layoutMode === "zen") setLayoutMode("standard");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    showCmdPalette,
    showCockpit,
    showStylePrefs,
    showFindReplace,
    layoutMode,
    setShowCmdPalette,
    setShowCockpit,
    setShowStylePrefs,
    setShowFindReplace,
    setLayoutMode,
  ]);

  const startResize = (side: "left" | "right", startX: number) => {
    const initWidth = side === "left" ? leftWidth : rightWidth;
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (side === "left") setLeftWidth(initWidth + dx);
      else setRightWidth(initWidth - dx);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const updateActiveBook = (patch: Partial<NovelBook>) => {
    if (!activeBook) return;
    setSaveState("dirty");
    setBooks((prev) => prev.map((b) => (b.id !== activeBook.id ? b : { ...b, ...patch })));
  };

  const updateChapterDraft = (patch: Partial<NovelChapter>) => {
    if (!activeBook || !activeChapter) return;
    chapterVersionRef.current += 1;
    setSaveState("dirty");
    setBooks((prev) =>
      prev.map((b) =>
        b.id !== activeBook.id
          ? b
          : {
              ...b,
              chapters: b.chapters.map((c) =>
                c.id !== activeChapter.id ? c : { ...c, ...patch },
              ),
            },
      ),
    );
  };

  const handleSaveBook = async (nextBook?: NovelBook): Promise<boolean> => {
    const target = nextBook ?? activeBook;
    if (!target) return false;
    setSaving(true);
    setError("");
    try {
      const res = await novelRuntime.saveBook(target);
      queryClient.setQueryData(["novel", "books"], res);
      setBooks(res.books);
      if (!target.id && res.books.length) {
        bookIdRef.current = res.books[0].id;
        setBookId(res.books[0].id);
        setChapterId(res.books[0].chapters[0]?.id ?? "");
      }
      if (target.id) {
        try {
          localStorage.removeItem(`${AUTOSAVE_PREFIX}${target.id}`);
        } catch {
          // ignore
        }
      }
      setSaveState("synced");
      setStatusMsg(`《${target.title}》已保存`);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };
  handleSaveBookRef.current = handleSaveBook;
  useEffect(() => {
    return registerSaveHandler(() => handleSaveBookRef.current());
  }, [registerSaveHandler]);

  const handleCreateBook = async () => {
    if (!newBookTitle.trim()) {
      setError("请填写新书书名");
      return;
    }
    const freshBook: NovelBook = {
      id: "",
      title: newBookTitle.trim(),
      genre: newBookGenre.trim() || "都市幻想",
      summary: "新创作小说项目",
      targetWords: 100_000,
      updatedAt: 0,
      chapters: [
        {
          id: "",
          title: "第 1 章 序幕",
          outline: "开篇交代核心冲突与主角处境",
          content: "",
          words: 0,
          updatedAt: 0,
          volume: "第一卷",
          status: "draft",
          pov: "",
          summary: "",
          sceneBeats: [],
          revisions: [],
        },
      ],
      worldRules: [],
      characterStates: [],
      foreshadows: [],
      timeline: [],
      styleMemory: [],
      ignoredCriticKeys: [],
    };
    await handleSaveBook(freshBook);
    setNewBookTitle("");
    setShowNewBook(false);
  };

  // P1-3 一键开篇：灵感卡 → 全书方案 + 第一章开篇正文，直接建书并跳转
  const handleQuickOpening = async () => {
    const card = OPENING_INSPIRATIONS.find((c) => c.id === openingInspId);
    if (!card) {
      setError("请先选择一个灵感卡");
      return;
    }
    setOpeningBusy(true);
    setError("");
    try {
      const res = await novelRuntime.quickOpening({
        inspiration: `${card.genre}｜${card.premise}\n开篇钩子建议：${card.hook}`,
        title: newBookTitle.trim() || undefined,
        model: activeBook?.modelRouting?.creativeModel || undefined,
      });
      queryClient.setQueryData(["novel", "books"], { books: res.books });
      setBooks(res.books);
      setShowNewBook(false);
      setOpeningInspId(null);
      setNewBookTitle("");
      setBookId(res.book.id);
      setChapterId(res.chapterId);
      setWorkspaceMode("studio");
      setStatusMsg(`一键开篇完成：《${res.book.title}》第一章已生成，可直接阅读和续写`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setOpeningBusy(false);
    }
  };

  const handleDeleteBook = async () => {
    if (!activeBook || books.length <= 1) return;
    try {
      const res = await novelRuntime.deleteBook(activeBook.id);
      queryClient.setQueryData(["novel", "books"], res);
      setBooks(res.books);
      if (res.books.length) {
        bookIdRef.current = res.books[0].id;
        setBookId(res.books[0].id);
        setChapterId(res.books[0].chapters[0]?.id ?? "");
      }
      setProposal(null);
      setCriticReport(null);
      setPendingCanonSync(null);
      setSaveState("synced");
      setStatusMsg(`已删除《${activeBook.title}》`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleNewChapter = async () => {
    if (!activeBook || saving) return;
    const num = activeBook.chapters.length + 1;
    const lastVol = activeChapter?.volume || activeBook.chapters[activeBook.chapters.length - 1]?.volume || "第一卷";
    const ch: NovelChapter = {
      id: "",
      title: `第 ${num} 章 未命名章节`,
      outline: "",
      content: "",
      words: 0,
      updatedAt: 0,
      volume: lastVol,
      status: "draft",
      pov: activeChapter?.pov || "",
      summary: "",
      sceneBeats: [],
      revisions: [],
    };
    const nextBook: NovelBook = { ...activeBook, chapters: [...activeBook.chapters, ch] };
    setSaving(true);
    setError("");
    try {
      const res = await novelRuntime.saveBook(nextBook);
      queryClient.setQueryData(["novel", "books"], res);
      setBooks(res.books);
      try {
        localStorage.removeItem(`${AUTOSAVE_PREFIX}${activeBook.id}`);
      } catch {
        // ignore
      }
      const updated = res.books.find((b) => b.id === activeBook.id);
      if (updated?.chapters.length) {
        setChapterId(updated.chapters[updated.chapters.length - 1].id);
      }
      setProposal(null);
      setPendingCanonSync(null);
      setSaveState("synced");
      setStatusMsg(`已新建《${ch.title}》并保存`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteChapter = async (cid: string) => {
    if (!activeBook || activeBook.chapters.length <= 1) return;
    const nextBook: NovelBook = {
      ...activeBook,
      chapters: activeBook.chapters.filter((c) => c.id !== cid),
    };
    await handleSaveBook(nextBook);
    if (chapterId === cid && nextBook.chapters.length) {
      setChapterId(nextBook.chapters[0].id);
    }
  };

  const handleSaveRevision = async () => {
    if (!revisionEditor || !activeBook || !activeChapter) return;
    setSaving(true);
    setError("");
    try {
      const res = await saiosRpc<{ books: NovelBook[] }>("saios_novel_revision_save", {
        bookId: activeBook.id,
        chapterId: activeChapter.id,
        revisionId: revisionEditor.revision.id,
        content: revisionEditor.content,
        label: revisionEditor.revision.label,
      });
      setBooks(res.books ?? []);
      setStatusMsg(`修订稿「${revisionEditor.revision.label}」已保存；当前正文未改动`);
      setRevisionEditor(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSnapshot = () => {
    if (!activeChapter) return;
    const snap: NovelRevision = {
      id: novelUid("rev"),
      label: `手动快照 · ${countNovelWords(activeChapter.content)}字`,
      content: activeChapter.content,
      createdAt: Math.floor(Date.now() / 1000),
    };
    const nextRevs = [...(activeChapter.revisions ?? []), snap].slice(-15);
    updateChapterDraft({ revisions: nextRevs });
    setStatusMsg("已创建当前章节版本快照（保存后持久化）");
  };

  const runNovelAi = async (
    mode: string,
    overrideText?: string,
    overrideInstruction?: string,
  ) => {
    if (!activeBook || !activeChapter) return null;
    const beatPrefix = (activeChapter.sceneBeats ?? []).length
      ? `剧情节拍：${(activeChapter.sceneBeats ?? []).join(" → ")}\n`
      : "";
    const isLightTask =
      mode === "critic" || mode === "canon_sync" || mode === "impact_analysis" || mode === "outline";
    const routedModel = isLightTask
      ? activeBook.modelRouting?.lightModel?.trim() || null
      : activeBook.modelRouting?.creativeModel?.trim() || null;
    try {
      const res = await novelRuntime.aiAssist({
        mode,
        bookId: injectCanon ? activeBook.id : null,
        bookTitle: activeBook.title,
        chapterTitle: activeChapter.title,
        outline: `${beatPrefix}${activeChapter.outline}`,
        currentText: overrideText ?? activeChapter.content,
        instruction: overrideInstruction ?? (aiNote || null),
        model: routedModel,
      });
      const prevStats = activeBook.aiStats ?? { totalTokens: 0, taskSuccess: 0, taskFailed: 0, lastModel: "" };
      updateActiveBook({
        aiStats: {
          totalTokens: prevStats.totalTokens + (res.totalTokens ?? 0),
          taskSuccess: prevStats.taskSuccess + 1,
          taskFailed: prevStats.taskFailed,
          lastModel: res.model || prevStats.lastModel,
        },
      });
      return res;
    } catch (err) {
      const prevStats = activeBook.aiStats ?? { totalTokens: 0, taskSuccess: 0, taskFailed: 0, lastModel: "" };
      updateActiveBook({
        aiStats: {
          ...prevStats,
          taskFailed: prevStats.taskFailed + 1,
        },
      });
      throw err;
    }
  };

  const handleSelectionHandoff = async (text: string) => {
    const selected = text.trim();
    if (!activeBook || !activeChapter) return;
    if (!selected) {
      setStatusMsg("请先选中要交给对话的正文");
      return;
    }
    try {
      const links = await saiosRpc<Array<{ workKey: string; projectId?: string | null }>>(
        "project_work_link_list",
      );
      const projectId = links.find((l) => l.workKey === `novel:${activeBook.id}`)?.projectId;
      if (!projectId) {
        setStatusMsg("这本书还没有归入项目：先在作品里选择项目，再把选区交给对话");
        return;
      }
      const list = await saiosRpc<{
        threads: Array<{ id: string; projectId?: string | null; updatedAt: number }>;
      }>("saios_dialogue_list");
      const sameProject = (list.threads ?? [])
        .filter((t) => (t.projectId ?? null) === projectId)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      let threadId = sameProject[0]?.id;
      if (!threadId) {
        const created = await saiosRpc<{ createdId: string }>("saios_dialogue_create", {
          title: "小说选区改写",
        });
        threadId = created.createdId;
      }
      const workKey = `novel:${activeBook.id}`;
      await saiosRpc("saios_dialogue_bind_context", { threadId, projectId, workKey });
      await saiosRpc("saios_dialogue_bind_novel_selection", {
        threadId,
        projectId,
        workKey,
        bookId: activeBook.id,
        chapterId: activeChapter.id,
        selectedText: selected,
      });
      setStatusMsg("选中段落已交给对话，可在对话里说「把选中的这一段改得更紧凑」");
      navigateWithContext("dialogue", { sessionId: threadId, projectId });
      navigateSaios("dialogue");
    } catch (e) {
      setStatusMsg(e instanceof Error ? e.message : `交给对话失败：${String(e)}`);
    }
  };

  const handleAiAssist = async (
    mode: "continue" | "deslop" | "outline" | "rewrite_selection" | "character_sim",
    overrideSelection?: string,
    extraInstruction?: string,
  ) => {
    if (!activeBook || !activeChapter || aiBusy) return;
    const targetChapterId = activeChapter.id;
    const targetVersion = chapterVersionRef.current;
    const sliceText = (overrideSelection ?? selectedText).trim();

    if (mode === "rewrite_selection" && !sliceText) {
      setError("请先在正文编辑器中选中需要局部改写的段落");
      return;
    }

    setAiBusy(true);
    setError("");
    try {
      const res = await runNovelAi(
        mode,
        mode === "rewrite_selection" ? sliceText : undefined,
        extraInstruction,
      );
      if (!res) return;

      if (chapterId !== targetChapterId || chapterVersionRef.current !== targetVersion) {
        setStatusMsg("检测到你在 AI 生成期间修改或切换了章节，结果未自动覆盖正文，请查看最新章节后重试");
        return;
      }

      if (mode === "outline") {
        updateChapterDraft({ outline: res.generated.trim() });
        setShowOutlinePanel(true);
        setStatusMsg(`AI 因果细纲生成完成 (${res.model} · ${res.latencyMs}ms)`);
      } else if (mode === "rewrite_selection") {
        const idx = activeChapter.content.indexOf(sliceText);
        const proposedFull =
          idx >= 0
            ? `${activeChapter.content.slice(0, idx)}${res.generated.trim()}${activeChapter.content.slice(idx + sliceText.length)}`
            : `${activeChapter.content.trimEnd()}\n\n${res.generated.trim()}`;
        setProposal({
          mode: "selection",
          label: "选中段落局部改写提案",
          original: activeChapter.content,
          proposed: proposedFull,
          model: res.model,
          latencyMs: res.latencyMs,
          usedContextSources: res.usedContextSources,
        });
        setStatusMsg("局部改写已生成，请在中栏 Diff 审阅后采纳");
      } else if (mode === "continue") {
        const merged = activeChapter.content.trim()
          ? `${activeChapter.content.trimEnd()}\n\n${res.generated.trim()}`
          : res.generated.trim();
        setProposal({
          mode: "continue",
          label: "AI 续写提案",
          original: activeChapter.content,
          proposed: merged,
          model: res.model,
          latencyMs: res.latencyMs,
          usedContextSources: res.usedContextSources,
        });
        setStatusMsg("AI 续写已生成，请在中栏 Diff 审阅后采纳或驳回");
      } else if (mode === "character_sim") {
        const merged = activeChapter.content.trim()
          ? `${activeChapter.content.trimEnd()}\n\n${res.generated.trim()}`
          : res.generated.trim();
        setProposal({
          mode: "character_sim",
          label: "多角色认知模拟推演提案",
          original: activeChapter.content,
          proposed: merged,
          model: res.model,
          latencyMs: res.latencyMs,
          usedContextSources: res.usedContextSources,
        });
        setStatusMsg("多角色模拟推演已生成，请在中栏 Diff 审阅后采纳或驳回");
      } else {
        setProposal({
          mode: "deslop",
          label: "DSH 去 AI 味精修提案",
          original: activeChapter.content,
          proposed: res.generated.trim(),
          model: res.model,
          latencyMs: res.latencyMs,
          usedContextSources: res.usedContextSources,
        });
        setStatusMsg("DSH 润色提案已生成，请在中栏 Diff 审阅后采纳或驳回");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleRunCritic = async () => {
    if (!activeBook || !activeChapter || aiBusy) return;
    setAiBusy(true);
    setError("");
    setRightTab("critic");
    try {
      const res = await runNovelAi("critic");
      if (!res) return;
      const parsed = parseCriticReportSafe(res.generated);
      const ignored = new Set(activeBook.ignoredCriticKeys ?? []);
      const filteredIssues = parsed.issues.filter(
        (iss) => !ignored.has(`${iss.chapter || activeChapter.title}::${iss.title}`),
      );
      setCriticReport({
        score: parsed.score,
        summary: parsed.summary,
        issues: filteredIssues,
        model: res.model,
        latencyMs: res.latencyMs,
        usedContextSources: res.usedContextSources,
      });
      setStatusMsg(`四级连续性体检完成 (${res.model} · ${res.latencyMs}ms)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleRunImpactAnalysis = async () => {
    if (!activeBook || !activeChapter || aiBusy) return;
    setAiBusy(true);
    setError("");
    setRightTab("critic");
    try {
      const res = await runNovelAi("impact_analysis");
      if (!res) return;
      const parsed = parseImpactReportSafe(res.generated);
      setImpactReport({
        summary: parsed.summary,
        affectedChapters: parsed.affectedChapters,
        model: res.model,
        latencyMs: res.latencyMs,
      });
      setStatusMsg(`剧情变更影响分析完成 (${res.model} · ${res.latencyMs}ms)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleIgnoreCriticIssue = (iss: NovelCriticIssue) => {
    if (!activeBook || !activeChapter) return;
    const key = `${iss.chapter || activeChapter.title}::${iss.title}`;
    const nextKeys = Array.from(new Set([...(activeBook.ignoredCriticKeys ?? []), key]));
    updateActiveBook({ ignoredCriticKeys: nextKeys });
    if (criticReport) {
      setCriticReport({
        ...criticReport,
        issues: criticReport.issues.filter(
          (x) => `${x.chapter || activeChapter.title}::${x.title}` !== key,
        ),
      });
    }
    setStatusMsg(`已标记「${iss.title}」为作者刻意安排，后续体检不再重复提示`);
  };

  const waitWhilePaused = async (tid: string): Promise<boolean> => {
    while (taskCtrlRef.current.taskId === tid && taskCtrlRef.current.paused) {
      if (taskCtrlRef.current.cancelled) return false;
      await new Promise((r) => window.setTimeout(r, 250));
    }
    return taskCtrlRef.current.taskId === tid && !taskCtrlRef.current.cancelled;
  };

  const handleRunLoopPipeline = async () => {
    if (!activeBook || !activeChapter || aiBusy) return;
    const tid = novelUid("task");
    const targetChapterId = activeChapter.id;
    const targetVersion = chapterVersionRef.current;
    taskCtrlRef.current = { taskId: tid, paused: false, cancelled: false };

    setAiBusy(true);
    setError("");
    setShowAdvancedAi(true);
    setWorkflowLifecycle("running");
    setLoopSteps(["running", "idle", "idle"]);

    try {
      const step1 = await runNovelAi("continue");
      if (!step1) return;
      if (!(await waitWhilePaused(tid))) {
        setWorkflowLifecycle("cancelled");
        setStatusMsg("闭环任务已取消，原正文未受影响");
        return;
      }

      const draftedText = activeChapter.content.trim()
        ? `${activeChapter.content.trimEnd()}\n\n${step1.generated.trim()}`
        : step1.generated.trim();
      setLoopSteps(["done", "running", "idle"]);

      let criticNote = "";
      try {
        const step2 = await runNovelAi("critic", draftedText);
        if (step2) {
          const parsed = parseAiJson<NovelCriticReport>(step2.generated);
          setCriticReport({
            score: typeof parsed.score === "number" ? parsed.score : 82,
            summary: parsed.summary || "闭环自动审查完成",
            issues: Array.isArray(parsed.issues) ? parsed.issues : [],
            model: step2.model,
            latencyMs: step2.latencyMs,
            usedContextSources: step2.usedContextSources,
          });
          const topIssues = (parsed.issues ?? [])
            .slice(0, 3)
            .map((i) => `[${i.category}] ${i.title}：${i.suggestion}`)
            .join("；");
          if (topIssues) criticNote = topIssues;
        }
      } catch {
        // 审查解析失败时不阻塞精修
      }
      if (!(await waitWhilePaused(tid))) {
        setWorkflowLifecycle("cancelled");
        setStatusMsg("闭环任务已在审查后取消，原正文保留未改动");
        return;
      }
      setLoopSteps(["done", "done", "running"]);

      const polishInst = [
        aiNote.trim(),
        criticNote ? `请同步修复以下连续性/逻辑审查问题：${criticNote}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      const step3 = await runNovelAi("deslop", draftedText, polishInst || undefined);
      if (!step3) return;
      if (taskCtrlRef.current.cancelled) {
        setWorkflowLifecycle("cancelled");
        setStatusMsg("闭环任务已取消，原正文保留未改动");
        return;
      }
      if (chapterId !== targetChapterId || chapterVersionRef.current !== targetVersion) {
        setWorkflowLifecycle("failed");
        setError("生成期间你手动修改或切换了章节，为防止覆盖新内容，本次闭环结果已拦截");
        return;
      }

      setLoopSteps(["done", "done", "done"]);
      setWorkflowLifecycle("waiting_review");
      setProposal({
        mode: "loop",
        label: "3 步闭环创作提案（续写 → 审查 → 精修）",
        original: activeChapter.content,
        proposed: step3.generated.trim(),
        model: step3.model,
        latencyMs: step1.latencyMs + step3.latencyMs,
        criticNote: criticNote || undefined,
        usedContextSources: step3.usedContextSources,
      });
      setStatusMsg("3 步创作闭环已完成，请在中栏 Diff 审阅后决定是否采纳");
    } catch (e) {
      setWorkflowLifecycle("failed");
      setLoopSteps(
        (prev) =>
          prev.map((s) => (s === "running" ? "error" : s)) as [
            NovelLoopStepStatus,
            NovelLoopStepStatus,
            NovelLoopStepStatus,
          ],
      );
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleTogglePauseTask = () => {
    if (!aiBusy) return;
    const nextPaused = !taskCtrlRef.current.paused;
    taskCtrlRef.current.paused = nextPaused;
    setWorkflowLifecycle(nextPaused ? "paused" : "running");
    setStatusMsg(nextPaused ? "任务将在当前步骤完成后暂停…" : "已恢复执行闭环任务");
  };

  const handleCancelTask = () => {
    taskCtrlRef.current.cancelled = true;
    taskCtrlRef.current.paused = false;
    setWorkflowLifecycle("cancelled");
    setStatusMsg("正在安全取消任务，已完成的正文不会被覆盖");
  };

  const handleGenerateBranches = async () => {
    if (!activeBook || !activeChapter || aiBusy) return;
    setAiBusy(true);
    setError("");
    setBranchOptions([]);
    try {
      const res = await runNovelAi("continue_branches");
      if (!res) return;
      const parsed = parseNovelBranches(res.generated);
      setBranchOptions(parsed);
      setStatusMsg(`已生成 ${parsed.length} 条剧情后续走向（${res.model} · ${res.latencyMs}ms），择一采纳即可写入`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleAdoptBranch = (br: NovelContinueBranch) => {
    if (!activeChapter) return;
    const nextRevs = activeChapter.content.trim()
      ? [
          ...(activeChapter.revisions ?? []),
          {
            id: novelUid("rev"),
            label: `采纳分支「${br.tag}」前快照`,
            content: activeChapter.content,
            createdAt: Math.floor(Date.now() / 1000),
          },
        ].slice(-15)
      : activeChapter.revisions ?? [];
    const nextContent = activeChapter.content.trim()
      ? `${activeChapter.content.trimEnd()}\n\n${br.prose.trim()}`
      : br.prose.trim();
    updateChapterDraft({ content: nextContent, revisions: nextRevs });
    setBranchOptions([]);
    setStatusMsg(`已采纳「${br.tag}」走向续写（原稿已自动存为快照）`);
  };

  const handleDetectCanonUpdates = async (stayInStudio = false) => {
    if (!activeBook || !activeChapter || aiBusy) return;
    setAiBusy(true);
    setError("");
    if (!stayInStudio) setRightTab("canon");
    try {
      const res = await runNovelAi("canon_sync");
      if (!res) return;
      const parsed = parseCanonSyncSafe(res.generated);
      setPendingCanonSync(parsed);
      setSelectedCanonChars(new Set((parsed.characterUpdates ?? []).map((u) => u.name)));
      setSelectedCanonFs(new Set((parsed.newForeshadows ?? []).map((f) => f.title)));
      setIncludeCanonTimeline(Boolean(parsed.timelineEvent?.event));
      setStatusMsg("已识别本章新增事实（含可信度与原文依据），勾选确认后一键入正史");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const handleConfirmCanonUpdates = async () => {
    if (!activeBook || !activeChapter || !pendingCanonSync) return;
    const filteredSync = filterSelectedCanonSync(
      pendingCanonSync,
      selectedCanonChars,
      selectedCanonFs,
      includeCanonTimeline,
    );
    const nextChars = [...(activeBook.characterStates ?? [])];
    for (const upd of filteredSync.characterUpdates ?? []) {
      if (!upd.name) continue;
      const idx = nextChars.findIndex((c) => c.name === upd.name);
      const slice = {
        id: novelUid("cts"),
        chapterTitle: activeChapter.title,
        timeLabel: filteredSync.timelineEvent?.timeLabel || "本章节点",
        stateChange: upd.currentState || "",
        knowledgeChange: upd.knowledgeBoundary || "",
      };
      if (idx >= 0) {
        nextChars[idx] = {
          ...nextChars[idx],
          currentState: upd.currentState || nextChars[idx].currentState,
          knowledgeBoundary: upd.knowledgeBoundary || nextChars[idx].knowledgeBoundary,
          sourceChapter: activeChapter.title,
          sourceExcerpt: upd.evidence || nextChars[idx].sourceExcerpt,
          confidence: upd.confidence || "fact",
          canonStatus: "confirmed",
          version: (nextChars[idx].version ?? 1) + 1,
          stateTimeline: [...(nextChars[idx].stateTimeline ?? []), slice],
        };
      } else {
        nextChars.unshift({
          id: novelUid("cs"),
          name: upd.name,
          role: upd.role || "本章角色",
          desire: "",
          fear: "",
          belief: "",
          secret: "",
          currentState: upd.currentState || "",
          knowledgeBoundary: upd.knowledgeBoundary || "",
          relationships: "",
          sourceChapter: activeChapter.title,
          sourceExcerpt: upd.evidence || "",
          confidence: upd.confidence || "fact",
          canonStatus: "confirmed",
          effectiveFrom: activeChapter.title,
          version: 1,
          stateTimeline: [slice],
        });
      }
    }

    const nextForeshadows = [...(activeBook.foreshadows ?? [])];
    for (const fs of filteredSync.newForeshadows ?? []) {
      if (!fs.title) continue;
      if (!nextForeshadows.some((x) => x.title === fs.title)) {
        nextForeshadows.unshift({
          id: novelUid("fs"),
          title: fs.title,
          setupChapter: activeChapter.title,
          status: "planted",
          note: fs.note || "",
          sourceChapter: activeChapter.title,
          sourceExcerpt: fs.evidence || "",
          confidence: fs.confidence || "fact",
          canonStatus: "confirmed",
          effectiveFrom: activeChapter.title,
          version: 1,
        });
      }
    }

    const nextTimeline = [...(activeBook.timeline ?? [])];
    if (filteredSync.timelineEvent?.event) {
      nextTimeline.push({
        id: novelUid("tl"),
        timeLabel: filteredSync.timelineEvent.timeLabel || "本章时间",
        chapterTitle: activeChapter.title,
        event: filteredSync.timelineEvent.event,
        consequence: filteredSync.timelineEvent.consequence || "",
        sourceChapter: activeChapter.title,
        sourceExcerpt: filteredSync.timelineEvent.evidence || "",
        confidence: filteredSync.timelineEvent.confidence || "fact",
        canonStatus: "confirmed",
        effectiveFrom: activeChapter.title,
        version: 1,
      });
    }

    const nextBook: NovelBook = {
      ...activeBook,
      characterStates: nextChars,
      foreshadows: nextForeshadows,
      timeline: nextTimeline,
      chapters: activeBook.chapters.map((c) =>
        c.id !== activeChapter.id
          ? c
          : {
              ...c,
              summary: filteredSync.chapterSummary || c.summary,
              status: "canon",
            },
      ),
    };
    setPendingCanonSync(null);
    await handleSaveBook(nextBook);
    setStatusMsg("已确认所选设定并写入作品正史");
  };

  const handleAcceptProposal = (saveSnapshot: boolean) => {
    if (!proposal || !activeChapter) return;
    let nextRevs = activeChapter.revisions ?? [];
    if (saveSnapshot) {
      nextRevs = [
        ...nextRevs,
        {
          id: novelUid("rev"),
          label: `采纳前快照 · ${proposal.mode}`,
          content: activeChapter.content,
          createdAt: Math.floor(Date.now() / 1000),
        },
      ].slice(-15);
    }
    updateChapterDraft({ content: proposal.proposed, revisions: nextRevs });
    setProposal(null);
    setWorkflowLifecycle("completed");
    setStatusMsg("已采纳 AI 修改（可随时通过历史版本回退）");
  };

  const handleRejectProposal = (rememberReason?: string) => {
    if (rememberReason && activeBook) {
      updateActiveBook({
        styleMemory: [rememberReason, ...(activeBook.styleMemory ?? [])],
      });
      setStatusMsg(`已驳回提案，并将「${rememberReason}」记入创作偏好`);
    } else {
      setStatusMsg("已放弃本次 AI 提案，保留原正文");
    }
    setProposal(null);
    setWorkflowLifecycle("idle");
  };

  const handleReplaceAllInBook = () => {
    if (!activeBook || !findQuery.trim()) return;
    let count = 0;
    const nextChapters = activeBook.chapters.map((c) => {
      if (!c.content.includes(findQuery)) return c;
      const parts = c.content.split(findQuery);
      count += parts.length - 1;
      return { ...c, content: parts.join(replaceText) };
    });
    if (count === 0) {
      setStatusMsg(`全书未找到「${findQuery}」`);
      return;
    }
    updateActiveBook({ chapters: nextChapters });
    setStatusMsg(`已在全书替换 ${count} 处「${findQuery}」→「${replaceText}」`);
  };

  const handleExportMd = async () => {
    if (!activeBook) return;
    try {
      const saved = await exportNovelMarkdown(activeBook);
      if (saved) setStatusMsg(`已导出《${activeBook.title}.md》`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportTxt = async () => {
    if (!activeBook) return;
    try {
      const saved = await exportNovelTxt(activeBook);
      if (saved) setStatusMsg(`已导出《${activeBook.title}.txt》`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportDocx = async () => {
    if (!activeBook) return;
    try {
      const saved = await exportNovelDocx(activeBook);
      if (saved) setStatusMsg(`已导出《${activeBook.title}.docx》`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportProjectBundle = async () => {
    if (!activeBook) return;
    try {
      const saved = await exportNovelBundle(activeBook);
      if (saved) {
        setStatusMsg(`已导出《${activeBook.title}》完整项目包（含正文、正史、快照与创作偏好）`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const importNovelBundleRaw = async (raw: string) => {
    const parsed = JSON.parse(raw) as { book?: NovelBook } | NovelBook;
    const imported = "book" in parsed && parsed.book ? parsed.book : (parsed as NovelBook);
    if (!imported?.title || !Array.isArray(imported.chapters)) {
      throw new Error("无效的项目包格式");
    }
    await handleSaveBook({ ...imported, id: "" });
    setStatusMsg(`已导入完整项目《${imported.title}》（${imported.chapters.length} 章）`);
  };

  const handleImportProjectBundle = async (file?: File) => {
    if (!file) return;
    try {
      await importNovelBundleRaw(await file.text());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleImportBundleClick = async () => {
    try {
      const raw = await pickAndReadNovelBundle(() => importInputRef.current?.click());
      if (raw) {
        await importNovelBundleRaw(raw);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExtractCharacter = async () => {
    if (!activeChapter || aiBusy) return;
    setAiBusy(true);
    setError("");
    try {
      const seedText = `${activeChapter.title}：${(activeChapter.content || activeChapter.outline).slice(0, 260)}`;
      const res = await saiosRpc<{ raw: string }>("saios_character_ai_persona", { seed: seedText });
      const parsed = parseAiJson<Partial<CharacterCard>>(res.raw);
      await saiosRpc("saios_character_save", {
        card: {
          id: "",
          name: parsed.name || "本章新角色",
          role: parsed.role || "主角",
          archetype: parsed.archetype || "独立思考者",
          personality: parsed.personality || "",
          backstory: parsed.backstory || "",
          catchphrase: parsed.catchphrase || "",
          voiceId: "FunAudioLLM/CosyVoice2-0.5B:bella",
          avatarPath: null,
          tags: [activeBook?.title || "小说", "AI提取"],
          updatedAt: 0,
        },
      });
      setStatusMsg(`已从本章提取角色卡「${parsed.name || "新角色"}」并存入角色工坊`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAiBusy(false);
    }
  };

  const totalBookWords = (activeBook?.chapters ?? []).reduce(
    (sum, c) => sum + countNovelWords(c.content),
    0,
  );
  const progressPct = activeBook?.targetWords
    ? Math.min(100, Math.round((totalBookWords / activeBook.targetWords) * 100))
    : 0;

  const groupedChapters = useMemo(() => {
    const q = chapterQuery.trim().toLowerCase();
    const list = (activeBook?.chapters ?? []).filter((c) => {
      const st = normalizeChapterStatus(c.status);
      if (statusFilter !== "all" && st !== statusFilter) return false;
      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.outline.toLowerCase().includes(q) ||
        c.content.toLowerCase().includes(q) ||
        (c.pov ?? "").toLowerCase().includes(q)
      );
    });
    const groups = new Map<string, NovelChapter[]>();
    for (const ch of list) {
      const vol = ch.volume?.trim() || "第一卷";
      if (!groups.has(vol)) groups.set(vol, []);
      groups.get(vol)?.push(ch);
    }
    return Array.from(groups.entries());
  }, [activeBook?.chapters, chapterQuery, statusFilter]);

  const activeChapterWords = activeChapter ? countNovelWords(activeChapter.content) : 0;
  const readingMinutes = Math.max(1, Math.ceil(activeChapterWords / 450));

  const commandItems: NovelCommandItem[] = [
    {
      id: "cmd_continue",
      group: "AI 创作",
      label: "续写当前章节",
      keywords: "continue ai xuxie",
      run: () => {
        setWorkspaceMode("studio");
        void handleAiAssist("continue");
      },
    },
    {
      id: "cmd_deslop",
      group: "AI 创作",
      label: "去 AI 味润色当前章节",
      keywords: "deslop polish runse",
      run: () => {
        setWorkspaceMode("studio");
        void handleAiAssist("deslop");
      },
    },
    {
      id: "cmd_charsim",
      group: "多智能体",
      label: "多角色认知模拟推演",
      keywords: "character simulation duojuese",
      run: () => {
        setWorkspaceMode("studio");
        void handleAiAssist("character_sim");
      },
    },
    {
      id: "cmd_critic",
      group: "审校",
      label: "运行四级连续性体检",
      keywords: "critic shenjiao jiancha",
      run: () => {
        setWorkspaceMode("studio");
        setRightTab("critic");
        void handleRunCritic();
      },
    },
    {
      id: "cmd_impact",
      group: "审校",
      label: "运行剧情变更影响分析",
      keywords: "impact yingxiang",
      run: () => {
        setWorkspaceMode("studio");
        setRightTab("critic");
        void handleRunImpactAnalysis();
      },
    },
    {
      id: "cmd_canon",
      group: "工作空间",
      label: "打开故事资产（人物 / 世界观 / 伏笔 / 正史）",
      keywords: "canon renwu zhengshi",
      run: () => setWorkspaceMode("canon"),
    },
    {
      id: "cmd_planner",
      group: "工作空间",
      label: "打开故事规划（大纲与卷章）",
      keywords: "planner dagang guihua",
      run: () => setWorkspaceMode("planner"),
    },
    {
      id: "cmd_zen",
      group: "布局",
      label: layoutMode === "zen" ? "退出专注模式" : "切换专注模式",
      hint: "Esc 退出",
      keywords: "zen zhuanzhu",
      run: () => {
        setWorkspaceMode("studio");
        setLayoutMode((m) => (m === "zen" ? "standard" : "zen"));
      },
    },
    {
      id: "cmd_cockpit",
      group: "项目",
      label: "打开 / 收起作品驾驶舱",
      keywords: "cockpit jiashicang",
      run: () => setShowCockpit((v) => !v),
    },
    {
      id: "cmd_snapshot",
      group: "版本",
      label: "保存当前章节版本快照",
      keywords: "snapshot banben kuaizhao",
      run: () => handleSaveSnapshot(),
    },
    {
      id: "cmd_find",
      group: "编辑",
      label: "跨章节查找与替换",
      keywords: "find replace chazhao",
      run: () => setShowFindReplace((v) => !v),
    },
    ...(activeBook?.chapters ?? []).map((c) => ({
      id: `jump_${c.id}`,
      group: "跳转章节",
      label: c.title,
      hint: c.volume || "第一卷",
      keywords: `${c.title} ${c.pov ?? ""}`,
      run: () => {
        setChapterId(c.id);
        setProposal(null);
        setWorkspaceMode("studio");
      },
    })),
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, flex: 1, minHeight: 0 }}>
      <NovelCommandPalette
        open={showCmdPalette}
        items={commandItems}
        onClose={() => setShowCmdPalette(false)}
      />
      {/* 顶部总控栏：书目选择 + 主工作空间 + 保存状态 + 更多工具与导出菜单 */}
      <header className="saios-novel-toolbar" style={{ position: "relative" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            aria-label="选择书目"
            value={activeBook?.id ?? ""}
            onChange={(e) => {
              const nb = books.find((b) => b.id === e.target.value);
              if (nb) {
                // 切书前如当前书有未保存修改，立刻落一次本地草稿，避免静默丢失
                if (activeBook?.id && saveState === "dirty") {
                  try {
                    localStorage.setItem(
                      `${AUTOSAVE_PREFIX}${activeBook.id}`,
                      JSON.stringify({ savedAt: Date.now(), book: activeBook }),
                    );
                  } catch {
                    // ignore
                  }
                }
                bookIdRef.current = nb.id;
                setBookId(nb.id);
                if (nb.chapters.length) setChapterId(pickDefaultNovelChapterId(nb.chapters));
                setProposal(null);
                setCriticReport(null);
                setPendingCanonSync(null);
                setShowToolsMenu(false);
                let hasTargetDraft = false;
                try {
                  hasTargetDraft = Boolean(localStorage.getItem(`${AUTOSAVE_PREFIX}${nb.id}`));
                } catch {
                  hasTargetDraft = false;
                }
                setSaveState(hasTargetDraft ? "autosaved" : "synced");
              }
            }}
            className="saios-select"
            style={{ minWidth: 185 }}
          >
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                《{b.title}》 · {b.genre}
              </option>
            ))}
          </select>
          {returnThreadId && (
            <button
              type="button"
              onClick={() => navigateWithContext("dialogue", { sessionId: returnThreadId })}
              className="saios-btn-ghost is-sm"
              title="返回刚才的小说对话"
            >
              <ArrowLeft size={12} /> 返回对话
            </button>
          )}
          <button type="button" onClick={() => setShowNewBook((v) => !v)} className="saios-btn-ghost is-sm">
            <Plus size={12} /> 开新书
          </button>
          <button
            type="button"
            onClick={() => setShowDeconstructModal(true)}
            className="saios-btn-ghost is-sm"
            title="导入参考小说/剧本提炼可复用骨架，并按骨架开 100% 原创新书"
          >
            <Layers size={12} /> 智能拆书
          </button>
          <button
            type="button"
            disabled={!activeBook || !activeChapter}
            onClick={() => setShowScriptPanel(true)}
            className="saios-btn-ghost is-sm"
            title="将当前章节改编为标准漫剧分镜剧本，直通生图与 5 秒视频"
          >
            <Film size={12} /> 转漫剧剧本
          </button>
          {books.length > 1 && (
            <button
              type="button"
              aria-label="删除当前书籍"
              onClick={() => void handleDeleteBook()}
              className="saios-btn-ghost is-icon is-danger"
            >
              <Trash2 size={12} />
            </button>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: 4 }}>
            <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
              全书 {totalBookWords.toLocaleString()} / {(activeBook?.targetWords ?? 100000).toLocaleString()} 字 ({progressPct}%)
            </span>
            <div className="saios-progress-track" style={{ width: 68 }}>
              <div className="saios-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div className="saios-novel-tabs">
            <button
              type="button"
              onClick={() => setWorkspaceMode("studio")}
              className={`saios-novel-tab ${workspaceMode === "studio" ? "is-active" : ""}`}
            >
              <BookOpen size={12} /> 写作工作台
            </button>
            {depthMode !== "light" && (
              <button
                type="button"
                onClick={() => setWorkspaceMode("planner")}
                className={`saios-novel-tab ${workspaceMode === "planner" ? "is-active" : ""}`}
              >
                <GitBranch size={12} /> 故事规划
              </button>
            )}
            {depthMode !== "light" && (
              <button
                type="button"
                onClick={() => setWorkspaceMode("canon")}
                className={`saios-novel-tab ${workspaceMode === "canon" ? "is-active" : ""}`}
              >
                <BookMarked size={12} /> 故事设定
              </button>
            )}
            {depthMode !== "light" && (
              <button
                type="button"
                onClick={() => setWorkspaceMode("workflow")}
                className={`saios-novel-tab ${workspaceMode === "workflow" ? "is-active" : ""}`}
              >
                <Workflow size={12} /> 章节工作流
              </button>
            )}
          </div>

          <span
            className={`saios-novel-badge ${
              saveState === "synced" ? "is-emerald" : "is-amber"
            }`}
            title={
              saveState === "synced"
                ? "当前修改已写入本地数据库"
                : saveState === "autosaved"
                  ? "已自动暂存草稿，点击保存正式落盘"
                  : "存在未保存修改"
            }
          >
            {saveState === "synced" ? "已保存" : saveState === "autosaved" ? "草稿待保存" : "未保存"}
          </span>

          <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setShowToolsMenu((v) => !v)}
              className="saios-btn-ghost is-sm"
              aria-expanded={showToolsMenu}
              title="工具、导出、备份与协作设置"
            >
              <MoreHorizontal size={13} /> 工具与导出
            </button>
            {showToolsMenu && (
              <div
                className="saios-card"
                style={{
                  position: "absolute",
                  right: 0,
                  top: "calc(100% + 6px)",
                  zIndex: 55,
                  width: 248,
                  padding: 10,
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  boxShadow: "0 16px 40px rgb(0 0 0 / 55%)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontSize: 11, color: "var(--saios-muted)" }}>创作深度</span>
                  <select
                    aria-label="创作深度"
                    value={depthMode}
                    onChange={(e) => {
                      const next = e.target.value as NovelDepthMode;
                      setDepthMode(next);
                      if (next === "light") setWorkspaceMode("studio");
                    }}
                    className="saios-select"
                    style={{ width: 96, fontSize: 11.5 }}
                  >
                    <option value="light">轻量</option>
                    <option value="standard">标准</option>
                    <option value="pro">专业</option>
                  </select>
                </div>
                <div style={{ borderTop: "1px solid var(--saios-border)", margin: "2px 0" }} />
                <button
                  type="button"
                  onClick={() => {
                    setShowCockpit((v) => !v);
                    setShowToolsMenu(false);
                  }}
                  className="saios-btn-ghost is-sm"
                  style={{ justifyContent: "flex-start" }}
                >
                  进度与用量驾驶舱
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowStylePrefs((v) => !v);
                    setShowToolsMenu(false);
                  }}
                  className="saios-btn-ghost is-sm"
                  style={{ justifyContent: "flex-start" }}
                >
                  <Settings2 size={12} /> 创作偏好与模型路由
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowFindReplace((v) => !v);
                    setShowToolsMenu(false);
                  }}
                  className="saios-btn-ghost is-sm"
                  style={{ justifyContent: "flex-start" }}
                >
                  <Replace size={12} /> 全书查找与替换
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCmdPalette(true);
                    setShowToolsMenu(false);
                  }}
                  className="saios-btn-ghost is-sm"
                  style={{ justifyContent: "flex-start" }}
                >
                  <Command size={12} /> 命令面板 (Ctrl+K)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowCollabPanel(true);
                    setShowToolsMenu(false);
                  }}
                  className="saios-btn-ghost is-sm"
                  style={{ justifyContent: "flex-start" }}
                >
                  <Cloud size={12} /> 多端同步与多人协作
                </button>
                <div style={{ borderTop: "1px solid var(--saios-border)", margin: "2px 0" }} />
                <div style={{ fontSize: 11, color: "var(--saios-muted)", padding: "0 4px" }}>导出与备份</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      void handleExportMd();
                    }}
                    className="saios-btn-ghost is-sm"
                    title="导出 Markdown"
                  >
                    <Download size={11} /> .md
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      void handleExportTxt();
                    }}
                    className="saios-btn-ghost is-sm"
                    title="导出纯文本 .txt"
                  >
                    .txt
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      void handleExportDocx();
                    }}
                    className="saios-btn-ghost is-sm"
                    title="导出 Word .docx"
                  >
                    .docx
                  </button>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      void handleExportProjectBundle();
                    }}
                    className="saios-btn-ghost is-sm"
                    title="导出完整项目包（正文+设定+快照）"
                  >
                    备份项目包
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowToolsMenu(false);
                      void handleImportBundleClick();
                    }}
                    className="saios-btn-ghost is-sm"
                    title="导入项目包"
                  >
                    <Upload size={11} /> 导入包
                  </button>
                </div>
              </div>
            )}
          </div>

          <input
            ref={importInputRef}
            type="file"
            accept=".json,.yuncai-novel.json"
            style={{ display: "none" }}
            onChange={(e) => {
              void handleImportProjectBundle(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveBook()}
            className="saios-btn-primary is-sm"
          >
            <Save size={12} /> {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </header>

      {error && (
        <div className="saios-subcard" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}
      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {statusMsg}
        </div>
      )}

      {showCockpit && activeBook && (
        <NovelCockpitPanel
          book={activeBook}
          onClose={() => setShowCockpit(false)}
          onContinueWriting={(cid) => {
            setChapterId(cid);
            setWorkspaceMode("studio");
            setShowCockpit(false);
          }}
          onOpenCanon={() => {
            setWorkspaceMode("canon");
            setShowCockpit(false);
          }}
        />
      )}

      {showNewBook && (
        <section className="saios-panel" style={{ gap: 8, padding: "12px 16px" }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">创建新小说项目</h2>
            <button type="button" onClick={() => setShowNewBook(false)} className="saios-btn-ghost is-sm">
              收起
            </button>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              value={newBookTitle}
              onChange={(e) => setNewBookTitle(e.target.value)}
              placeholder="书名（如《深空纪元》）"
              className="saios-input"
              style={{ flex: 1, minWidth: 180 }}
            />
            <input
              value={newBookGenre}
              onChange={(e) => setNewBookGenre(e.target.value)}
              placeholder="题材类型"
              className="saios-input"
              style={{ width: 150 }}
            />
            <button type="button" onClick={() => void handleCreateBook()} className="saios-btn-primary is-sm">
              确认开书
            </button>
          </div>

          {/* P1-3 一键开篇：选一张灵感卡，AI 直接生成带开篇正文的第一章 */}
          <div style={{ borderTop: "1px solid rgb(104 148 228 / 18%)", paddingTop: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <span style={{ fontSize: 12, color: "rgb(148 170 220)" }}>
                一键开篇 · 灵感卡（选中后可另填书名，留空由 AI 起名）
              </span>
              {openingInspId && (
                <button
                  type="button"
                  onClick={() => void handleQuickOpening()}
                  disabled={openingBusy}
                  className="saios-btn-primary is-sm"
                >
                  {openingBusy ? "开篇生成中…" : "生成开篇并建书"}
                </button>
              )}
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))",
                gap: 8,
                maxHeight: 220,
                overflowY: "auto",
              }}
            >
              {OPENING_INSPIRATIONS.map((card) => {
                const selected = card.id === openingInspId;
                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => setOpeningInspId(selected ? null : card.id)}
                    className="saios-btn-ghost"
                    style={{
                      display: "block",
                      textAlign: "left",
                      padding: "8px 10px",
                      fontSize: 11.5,
                      lineHeight: 1.6,
                      borderColor: selected ? "rgb(99 102 241)" : undefined,
                      background: selected ? "rgb(99 102 241 / 14%)" : undefined,
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "rgb(165 180 252)" }}>{card.genre}</span>
                    <div style={{ marginTop: 2 }}>{card.premise}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {showFindReplace && (
        <section className="saios-panel" style={{ gap: 8, padding: "10px 14px" }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input
              value={findQuery}
              onChange={(e) => setFindQuery(e.target.value)}
              placeholder="全书查找关键词（如角色旧名、地名）"
              className="saios-input"
              style={{ flex: 1, minWidth: 180, fontSize: 12 }}
            />
            <input
              value={replaceText}
              onChange={(e) => setReplaceText(e.target.value)}
              placeholder="替换为…"
              className="saios-input"
              style={{ flex: 1, minWidth: 160, fontSize: 12 }}
            />
            <button type="button" onClick={handleReplaceAllInBook} className="saios-btn-primary is-sm">
              全书替换
            </button>
            <button type="button" onClick={() => setShowFindReplace(false)} className="saios-btn-ghost is-sm">
              关闭
            </button>
          </div>
        </section>
      )}

      {showStylePrefs && activeBook && (
        <section className="saios-panel" style={{ gap: 10, padding: "12px 16px" }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title" style={{ fontSize: 14 }}>
              <Settings2 size={14} /> 《{activeBook.title}》项目创作偏好（文风记忆）
            </h2>
            <button type="button" onClick={() => setShowStylePrefs(false)} className="saios-btn-ghost is-sm">
              收起
            </button>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              value={newStyleMem}
              onChange={(e) => setNewStyleMem(e.target.value)}
              placeholder="新增一条个人文风要求或创作红线（如：少用抽象心理形容，对话保持克制冷峻）"
              className="saios-input"
              style={{ flex: 1, fontSize: 12 }}
            />
            <button
              type="button"
              onClick={() => {
                if (!newStyleMem.trim()) return;
                updateActiveBook({
                  styleMemory: [newStyleMem.trim(), ...(activeBook.styleMemory ?? [])],
                });
                setNewStyleMem("");
              }}
              className="saios-btn-primary is-sm"
            >
              <Plus size={12} /> 添加偏好
            </button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(activeBook.styleMemory ?? []).map((m, idx) => (
              <span key={`${idx}_${m.slice(0, 10)}`} className="saios-novel-badge">
                {m}
                <button
                  type="button"
                  onClick={() =>
                    updateActiveBook({
                      styleMemory: (activeBook.styleMemory ?? []).filter((_, i) => i !== idx),
                    })
                  }
                  style={{ background: "transparent", border: 0, color: "inherit", cursor: "pointer", padding: 0, marginLeft: 4 }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>

          {/* P0-2 作者高频词库：续写/改写/去 AI 味时注入提示词，让输出贴近作者本人用词 */}
          <div style={{ borderTop: "1px solid rgb(104 148 228 / 18%)", paddingTop: 8 }}>
            <div style={{ fontSize: 12, color: "rgb(148 170 220)", marginBottom: 6 }}>
              作者高频词库（所有作品通用，AI 续写与改写时会自然贴入）
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                value={newUserWord}
                onChange={(e) => setNewUserWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddUserWord();
                }}
                placeholder="新增一个你的常用词（如：霎时、佝偻、星辉）"
                className="saios-input"
                style={{ flex: 1, fontSize: 12 }}
              />
              <button
                type="button"
                onClick={() => void handleAddUserWord()}
                className="saios-btn-primary is-sm"
              >
                <Plus size={12} /> 添加
              </button>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
              {userWords.map((w) => (
                <span key={w} className="saios-novel-badge">
                  {w}
                  <button
                    type="button"
                    onClick={() => void handleRemoveUserWord(w)}
                    style={{ background: "transparent", border: 0, color: "inherit", cursor: "pointer", padding: 0, marginLeft: 4 }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>

            {/* P1-4 作者长期记忆：续写时注入，用户确认事实优先于 AI 推断 */}
            <div style={{ borderTop: "1px solid rgb(104 148 228 / 18%)", paddingTop: 8, marginTop: 8 }}>
              <div style={{ fontSize: 12, color: "rgb(148 170 220)", marginBottom: 6 }}>
                作者长期记忆（所有作品通用，续写时会注入；「作者确认」优先于 AI 推断）
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  value={newMemoryKey}
                  onChange={(e) => setNewMemoryKey(e.target.value)}
                  placeholder="记忆标题（如：结局必须BE、不用倒叙）"
                  className="saios-input"
                  style={{ flex: 1, fontSize: 12 }}
                />
                <input
                  value={newMemoryValue}
                  onChange={(e) => setNewMemoryValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleAddNovelMemory();
                  }}
                  placeholder="具体内容"
                  className="saios-input"
                  style={{ flex: 2, fontSize: 12 }}
                />
                <button
                  type="button"
                  onClick={() => void handleAddNovelMemory()}
                  className="saios-btn-primary is-sm"
                >
                  <Plus size={12} /> 记下
                </button>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                {novelMemories.map((m) => (
                  <div
                    key={m.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      fontSize: 12,
                      padding: "4px 8px",
                      borderRadius: 6,
                      background: "rgb(104 148 228 / 8%)",
                    }}
                  >
                    <span style={{ fontWeight: 600, color: "rgb(165 180 252)", flexShrink: 0 }}>
                      {m.key}
                    </span>
                    <span style={{ flex: 1 }}>{m.value}</span>
                    {m.source === "user_confirmed" && (
                      <span style={{ fontSize: 10, color: "rgb(52 211 153)", flexShrink: 0 }}>作者确认</span>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleForgetNovelMemory(m.id)}
                      style={{ background: "transparent", border: 0, color: "inherit", cursor: "pointer", padding: 0, fontSize: 13 }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="saios-grid-3" style={{ gap: 8, borderTop: "1px solid rgb(104 148 228 / 18%)", paddingTop: 8 }}>
            <input
              value={activeBook.modelRouting?.creativeModel ?? ""}
              onChange={(e) =>
                updateActiveBook({
                  modelRouting: {
                    creativeModel: e.target.value,
                    lightModel: activeBook.modelRouting?.lightModel ?? "",
                    tokenBudget: activeBook.modelRouting?.tokenBudget ?? 0,
                  },
                })
              }
              placeholder="创作模型（留空用默认，如 deepseek-chat）"
              className="saios-input"
              style={{ fontSize: 11.5 }}
            />
            <input
              value={activeBook.modelRouting?.lightModel ?? ""}
              onChange={(e) =>
                updateActiveBook({
                  modelRouting: {
                    creativeModel: activeBook.modelRouting?.creativeModel ?? "",
                    lightModel: e.target.value,
                    tokenBudget: activeBook.modelRouting?.tokenBudget ?? 0,
                  },
                })
              }
              placeholder="轻量分析模型（用于体检/影响分析）"
              className="saios-input"
              style={{ fontSize: 11.5 }}
            />
            <input
              type="number"
              min={0}
              value={activeBook.modelRouting?.tokenBudget || ""}
              onChange={(e) =>
                updateActiveBook({
                  modelRouting: {
                    creativeModel: activeBook.modelRouting?.creativeModel ?? "",
                    lightModel: activeBook.modelRouting?.lightModel ?? "",
                    tokenBudget: Number(e.target.value) || 0,
                  },
                })
              }
              placeholder="单书 Token 预算上限（0 为不限）"
              className="saios-input"
              style={{ fontSize: 11.5 }}
            />
          </div>
        </section>
      )}

      {workspaceMode === "planner" && activeBook ? (
        <NovelOutlinePlannerView
          book={activeBook}
          aiBusy={aiBusy}
          setAiBusy={setAiBusy}
          onUpdateBook={updateActiveBook}
          onSaveBook={handleSaveBook}
          onOpenChapter={(cid) => {
            setChapterId(cid);
            setProposal(null);
            setPendingCanonSync(null);
            setWorkspaceMode("studio");
          }}
          onStatus={setStatusMsg}
          onError={setError}
        />
      ) : workspaceMode === "canon" && activeBook ? (
        <NovelCanonView
          book={activeBook}
          activeChapterTitle={activeChapter?.title ?? ""}
          onUpdateBook={updateActiveBook}
          onSaveBook={() => void handleSaveBook()}
        />
      ) : workspaceMode === "workflow" && activeBook && activeChapter ? (
        <NovelWorkflowEditor
          book={activeBook}
          chapter={activeChapter}
          canWrite={canEditCurrentChapter}
          aiBusy={aiBusy}
          onSaveWorkflow={(graph: NovelWorkflowGraph) => {
            const others = (activeBook.customWorkflows ?? []).filter((w) => w.id !== graph.id);
            updateActiveBook({ customWorkflows: [graph, ...others] });
            setStatusMsg(`已保存工作流「${graph.name}」至本书（点击「保存」落盘）`);
          }}
          onExecuteStep={async ({ mode, instruction, currentText, outline }) => {
            setAiBusy(true);
            try {
              return await novelRuntime.aiAssist({
                mode,
                bookId: activeBook.id,
                bookTitle: activeBook.title,
                chapterTitle: activeChapter.title,
                outline,
                currentText,
                instruction: instruction || undefined,
              });
            } finally {
              setAiBusy(false);
            }
          }}
          onFinishWorkflow={({ finalText, outlineText, logs, stepOutputs }) => {
            if (outlineText) {
              updateChapterDraft({ outline: outlineText });
            }
            const analysisCount = (stepOutputs ?? []).filter(
              (o) => !["outline", "continue", "deslop"].includes(o.mode),
            ).length;
            if (finalText) {
              setProposal({
                mode: "loop",
                label: "自定义工作流生成",
                original: activeChapter.content,
                proposed: finalText,
                model: "自定义工作流",
                latencyMs: 0,
                usedContextSources: logs,
              });
              setWorkspaceMode("studio");
              setStatusMsg(`自定义工作流执行完成（${logs.length} 步），请审阅 Diff 提案`);
            } else if (analysisCount > 0) {
              setStatusMsg(
                `自定义工作流执行完成（${logs.length} 步，含 ${analysisCount} 项分析产出，可在右侧「各节点生成产出」展开查看）`,
              );
            } else {
              setStatusMsg(`自定义工作流执行完成（${logs.length} 步）`);
            }
          }}
          onSendToExternalOrchestrator={() =>
            navigateWithContext("orchestrator", {
              goal: `围绕《${activeBook.title}》「${activeChapter.title}」执行多智能体创作任务`,
            })
          }
        />
      ) : (
        <div
          className={layoutMode === "zen" ? "saios-novel-zen" : "saios-novel-cols"}
          style={
            layoutMode === "standard"
              ? { gridTemplateColumns: `${leftWidth}px minmax(0, 1fr) ${rightWidth}px` }
              : layoutMode === "compact"
                ? { gridTemplateColumns: `minmax(0, 1fr) ${rightWidth}px` }
                : undefined
          }
        >
          {/* 左栏：卷章目录 */}
          {layoutMode === "standard" && (
            <section className="saios-panel" style={{ padding: "14px", position: "relative" }}>
              <div
                onMouseDown={(e) => startResize("left", e.clientX)}
                title="拖动调整目录栏宽度"
                style={{
                  position: "absolute",
                  top: 12,
                  bottom: 12,
                  right: -8,
                  width: 6,
                  cursor: "col-resize",
                  zIndex: 10,
                }}
              />
              <div className="saios-panel-head">
                <h2 className="saios-panel-title" style={{ fontSize: 14 }}>
                  <BookOpen size={14} /> 卷章目录
                </h2>
                <button type="button" onClick={() => void handleNewChapter()} className="saios-btn-primary is-sm">
                  <Plus size={12} /> 新建章
                </button>
              </div>

              <div style={{ position: "relative" }}>
                <Search
                  size={13}
                  style={{
                    position: "absolute",
                    left: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--saios-muted)",
                  }}
                />
                <input
                  value={chapterQuery}
                  onChange={(e) => setChapterQuery(e.target.value)}
                  placeholder="搜索章节、正文、POV…"
                  className="saios-input"
                  style={{ paddingLeft: 28, fontSize: 12 }}
                />
              </div>

              <div className="saios-novel-tabs" style={{ justifyContent: "space-between" }}>
                {(
                  [
                    ["all", "全部"],
                    ["draft", "草稿"],
                    ["review", "待审校"],
                    ["canon", "已入正史"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`saios-novel-tab ${statusFilter === key ? "is-active" : ""}`}
                    style={{ flex: 1, padding: "4px 4px", fontSize: 11 }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {(activeBook?.chapters.length ?? 0) > 100 ? (
                <VirtualizedChapterList
                  chapters={groupedChapters.flatMap(([, chs]) => chs)}
                  activeChapterId={activeChapter?.id}
                  canDelete={(activeBook?.chapters.length ?? 0) > 1}
                  onSelect={(cid) => {
                    setChapterId(cid);
                    setProposal(null);
                    setPendingCanonSync(null);
                  }}
                  onDelete={(cid) => void handleDeleteChapter(cid)}
                />
              ) : (
                <DragDropProvider
                  onDragEnd={(event) => {
                    if (event.canceled || !activeBook) return;
                    const sourceId = String(event.operation.source?.id ?? "");
                    const targetId = String(event.operation.target?.id ?? "");
                    const nextChapters = reorderNovelChapters(activeBook.chapters, sourceId, targetId);
                    if (nextChapters === activeBook.chapters) return;
                    updateActiveBook({ chapters: nextChapters });
                    setStatusMsg("已调整章节顺序（点击保存生效）");
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, overflowY: "auto", flex: 1 }}>
                    {groupedChapters.map(([volName, chs]) => {
                      const collapsed = Boolean(collapsedVols[volName]);
                      return (
                        <div key={volName} style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                          <button
                            type="button"
                            onClick={() =>
                              setCollapsedVols((prev) => ({ ...prev, [volName]: !prev[volName] }))
                            }
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 5,
                              background: "transparent",
                              border: 0,
                              color: "#9db9ea",
                              fontSize: 11.5,
                              fontWeight: 700,
                              cursor: "pointer",
                              padding: "2px 4px",
                            }}
                          >
                            {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                            <span>{volName}</span>
                            <span style={{ marginLeft: "auto", opacity: 0.7 }}>{chs.length}</span>
                          </button>

                          {!collapsed &&
                            chs.map((c, idx) => (
                              <SortableChapterItem
                                key={c.id}
                                chapter={c}
                                index={idx}
                                volumeName={volName}
                                active={activeChapter?.id === c.id}
                                canDelete={(activeBook?.chapters.length ?? 0) > 1}
                                onSelect={() => {
                                  setChapterId(c.id);
                                  setProposal(null);
                                  setPendingCanonSync(null);
                                }}
                                onDelete={() => void handleDeleteChapter(c.id)}
                              />
                            ))}
                        </div>
                      );
                    })}
                  </div>
                </DragDropProvider>
              )}
            </section>
          )}

          {/* 中栏：正文编辑器（专注模式作为内部沉浸式开关） */}
          <section className="saios-panel" style={{ justifyContent: "space-between", padding: "16px 20px" }}>
            {activeChapter && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, minHeight: 0 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <input
                    value={activeChapter.title}
                    onChange={(e) => updateChapterDraft({ title: e.target.value })}
                    className="saios-input"
                    style={{ fontSize: 16, fontWeight: 750, flex: 1, minWidth: 180 }}
                  />
                  {depthMode !== "light" && (
                    <>
                      <input
                        value={activeChapter.volume ?? ""}
                        onChange={(e) => updateChapterDraft({ volume: e.target.value })}
                        placeholder="卷名"
                        className="saios-input"
                        style={{ width: 112, fontSize: 12 }}
                      />
                      <input
                        value={activeChapter.pov ?? ""}
                        onChange={(e) => updateChapterDraft({ pov: e.target.value })}
                        placeholder="POV"
                        className="saios-input"
                        style={{ width: 88, fontSize: 12 }}
                      />
                      <select
                        aria-label="章节状态"
                        value={normalizeChapterStatus(activeChapter.status)}
                        onChange={(e) => updateChapterDraft({ status: e.target.value })}
                        className="saios-select"
                        style={{ width: 98, fontSize: 12 }}
                      >
                        <option value="draft">草稿</option>
                        <option value="review">待审校</option>
                        <option value="canon">已入正史</option>
                      </select>
                    </>
                  )}
                  <div className="saios-novel-tabs" title="切换编辑器布局（Esc 退出专注）">
                    <button
                      type="button"
                      onClick={() => setLayoutMode("standard")}
                      className={`saios-novel-tab ${layoutMode === "standard" ? "is-active" : ""}`}
                      style={{ padding: "4px 7px", fontSize: 11 }}
                    >
                      标准
                    </button>
                    <button
                      type="button"
                      onClick={() => setLayoutMode("compact")}
                      className={`saios-novel-tab ${layoutMode === "compact" ? "is-active" : ""}`}
                      style={{ padding: "4px 7px", fontSize: 11 }}
                    >
                      精简
                    </button>
                    <button
                      type="button"
                      onClick={() => setLayoutMode((m) => (m === "zen" ? "standard" : "zen"))}
                      className={`saios-novel-tab ${layoutMode === "zen" ? "is-active" : ""}`}
                      style={{ padding: "4px 7px", fontSize: 11 }}
                    >
                      {layoutMode === "zen" ? <Minimize2 size={11} /> : <Maximize2 size={11} />} 专注
                    </button>
                  </div>
                </div>

                {layoutMode !== "zen" && depthMode !== "light" && (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, gap: 8 }}>
                    <span style={{ color: "var(--saios-muted)" }}>
                      细纲：{activeChapter.outline ? activeChapter.outline.slice(0, 46) + (activeChapter.outline.length > 46 ? "…" : "") : "未填写"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowOutlinePanel((v) => !v)}
                      className="saios-btn-ghost is-sm"
                      style={{ fontSize: 11 }}
                    >
                      {showOutlinePanel ? "收起细纲与节拍" : "展开细纲与节拍"}
                    </button>
                  </div>
                )}

                {layoutMode !== "zen" && depthMode !== "light" && showOutlinePanel && (
                  <div className="saios-subcard" style={{ padding: "10px 12px", gap: 8 }}>
                    <textarea
                      rows={2}
                      value={activeChapter.outline}
                      onChange={(e) => updateChapterDraft({ outline: e.target.value })}
                      placeholder="章节核心细纲 / 因果钩子…"
                      className="saios-textarea"
                      style={{ fontSize: 12.5, color: "#b6d0ff" }}
                    />
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {(activeChapter.sceneBeats ?? []).map((beat, idx) => (
                        <span key={`${idx}_${beat}`} className="saios-novel-badge">
                          {idx + 1}. {beat}
                          <button
                            type="button"
                            onClick={() =>
                              updateChapterDraft({
                                sceneBeats: (activeChapter.sceneBeats ?? []).filter((_, i) => i !== idx),
                              })
                            }
                            style={{ background: "transparent", border: 0, color: "inherit", cursor: "pointer", padding: 0, marginLeft: 2 }}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      <input
                        value={newBeatText}
                        onChange={(e) => setNewBeatText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && newBeatText.trim()) {
                            e.preventDefault();
                            updateChapterDraft({
                              sceneBeats: [...(activeChapter.sceneBeats ?? []), newBeatText.trim()],
                            });
                            setNewBeatText("");
                          }
                        }}
                        placeholder="+ 添加节拍后回车"
                        className="saios-input"
                        style={{ width: 150, padding: "3px 8px", fontSize: 11.5 }}
                      />
                    </div>
                  </div>
                )}

                {proposal ? (
                  <NovelDiffReview
                    proposal={proposal}
                    onAccept={handleAcceptProposal}
                    onReject={handleRejectProposal}
                  />
                ) : (
                  <NovelTiptapEditor
                    chapterKey={activeChapter.id}
                    value={activeChapter.content}
                    placeholder={
                      canEditCurrentChapter
                        ? "在此写作本章正文（划选任意段落可弹出浮动 AI 改写工具栏）…"
                        : "当前为只读协作者权限（可审校与浏览，不可修改正文）"
                    }
                    aiBusy={aiBusy}
                    editable={canEditCurrentChapter}
                    collabDoc={collabDoc}
                    onChange={(nextText) => updateChapterDraft({ content: nextText })}
                    onSelectionChange={setSelectedText}
                    onQuickAiAction={(action, text) => {
                      if (action === "handoff") {
                        void handleSelectionHandoff(text);
                        return;
                      }
                      const extra =
                        action === "deslop"
                          ? "重点去除 AI 腔、抽象总结与机械排比，强化画面细节"
                          : action === "expand"
                            ? "在保持原意的前提下，扩写环境质感、动作细节与心理张力"
                            : undefined;
                      void handleAiAssist("rewrite_selection", text, extra);
                    }}
                  />
                )}
              </div>
            )}

            {/* P2 轻量写完一键入正史勾选条（不跳 Tab 即可沉淀新角色/伏笔/时间线） */}
            {pendingCanonSync && (
              <div
                aria-label="本章新设定一键入正史"
                style={{
                  marginTop: 10,
                  padding: "9px 11px",
                  borderRadius: 9,
                  border: "1px solid rgb(52 211 153 / 42%)",
                  background: "rgb(6 26 36 / 84%)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                  fontSize: 11.5,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ color: "#6ee7b7" }}>
                    ✓ 识别到本章新设定（勾选后一键写入正史，防止后续章节吃设定）
                  </strong>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => void handleConfirmCanonUpdates()}
                      className="saios-btn-primary is-sm"
                      style={{ height: 24, fontSize: 11 }}
                    >
                      <Check size={11} /> 勾选入正史
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingCanonSync(null)}
                      className="saios-btn-ghost is-sm"
                      style={{ height: 24, fontSize: 11 }}
                    >
                      忽略
                    </button>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {(pendingCanonSync.characterUpdates ?? []).map((u) => (
                    <label key={`canon-c-${u.name}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#dbeafe", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={selectedCanonChars.has(u.name)}
                        onChange={(e) => {
                          setSelectedCanonChars((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(u.name);
                            else next.delete(u.name);
                            return next;
                          });
                        }}
                      />
                      人物：{u.name}（{(u.currentState ?? "").slice(0, 18)}）
                    </label>
                  ))}
                  {(pendingCanonSync.newForeshadows ?? []).map((f) => (
                    <label key={`canon-f-${f.title}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#fde68a", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={selectedCanonFs.has(f.title)}
                        onChange={(e) => {
                          setSelectedCanonFs((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(f.title);
                            else next.delete(f.title);
                            return next;
                          });
                        }}
                      />
                      伏笔：{f.title}
                    </label>
                  ))}
                  {pendingCanonSync.timelineEvent?.event && (
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "#cbd5e1", cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={includeCanonTimeline}
                        onChange={(e) => setIncludeCanonTimeline(e.target.checked)}
                      />
                      时间线：{pendingCanonSync.timelineEvent.event.slice(0, 24)}
                    </label>
                  )}
                </div>
              </div>
            )}

            {/* 底部只保留编辑器操作 */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                flexWrap: "wrap",
                borderTop: "1px solid var(--saios-line)",
                paddingTop: 10,
                marginTop: 10,
              }}
            >
              <span style={{ fontSize: 11.5, color: "var(--saios-emerald)" }}>
                ● {activeChapterWords} 字（约 {readingMinutes} 分钟阅读）
              </span>
              <span style={{ fontSize: 11, color: saveState === "dirty" ? "#ffe09e" : "var(--saios-muted)" }}>
                {saveState === "dirty"
                  ? "未保存更改"
                  : saveState === "autosaved"
                    ? "已自动暂存草稿"
                    : `已落盘 · ${formatUnixTime(activeChapter?.updatedAt ?? 0)}`}
              </span>

              <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
                <button
                  type="button"
                  disabled={aiBusy || !activeChapter?.content?.trim()}
                  onClick={() => void handleDetectCanonUpdates(true)}
                  className="saios-btn-ghost is-sm"
                  title="自动提取本章新人物、状态变化、伏笔与时间线，勾选即入正史"
                >
                  <BookMarked size={12} /> 提取本章新设定
                </button>
                <button type="button" onClick={handleSaveSnapshot} className="saios-btn-ghost is-sm">
                  <History size={12} /> 存快照
                </button>
                {(activeChapter?.revisions ?? []).length > 0 && (
                  <select
                    aria-label="历史版本"
                    defaultValue=""
                    onChange={(e) => {
                      const rev = (activeChapter?.revisions ?? []).find((r) => r.id === e.target.value);
                      if (rev) {
                        setProposal({
                          mode: "deslop",
                          label: `历史版本对比：${rev.label}`,
                          original: activeChapter?.content ?? "",
                          proposed: rev.content,
                          model: "本地快照",
                          latencyMs: 0,
                        });
                      }
                      e.target.value = "";
                    }}
                    className="saios-select"
                    style={{ width: 138, fontSize: 11.5 }}
                  >
                    <option value="">历史版本 ({activeChapter?.revisions?.length})</option>
                    {(activeChapter?.revisions ?? [])
                      .slice()
                      .reverse()
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveBook()}
                  className="saios-btn-primary is-sm"
                >
                  <Save size={12} /> {saving ? "保存中…" : "保存章节"}
                </button>
              </div>
            </div>
            {revisionEditor && (
              <div
                aria-label="修订稿编辑"
                style={{
                  margin: "10px 0 0",
                  border: "1px solid rgb(251 191 36 / 35%)",
                  borderRadius: 10,
                  padding: 10,
                  background: "rgb(56 34 10 / 22%)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ fontSize: 12, color: "#fcd34d" }}>
                  修订稿「{revisionEditor.revision.label}」· 只改版本记录，不改当前正文
                </div>
                <textarea
                  aria-label="修订稿正文"
                  value={revisionEditor.content}
                  onChange={(e) =>
                    setRevisionEditor((prev) => (prev ? { ...prev, content: e.target.value } : prev))
                  }
                  style={{ minHeight: 150, width: "100%", fontSize: 12.5, lineHeight: 1.6 }}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="saios-btn-primary is-sm" disabled={saving} onClick={() => void handleSaveRevision()}>
                    保存修订稿
                  </button>
                  <button type="button" className="saios-btn-ghost is-sm" onClick={() => setRevisionEditor(null)}>
                    关闭
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 右栏：所有 AI 能力统一收口于此 */}
          {layoutMode !== "zen" && (
            <aside className="saios-panel" style={{ padding: "14px", gap: 10, position: "relative" }}>
              <div
                onMouseDown={(e) => startResize("right", e.clientX)}
                title="拖动调整右侧面板宽度"
                style={{
                  position: "absolute",
                  top: 12,
                  bottom: 12,
                  left: -8,
                  width: 6,
                  cursor: "col-resize",
                  zIndex: 10,
                }}
              />
              <div className="saios-novel-tabs">
                <button
                  type="button"
                  onClick={() => setRightTab("assist")}
                  className={`saios-novel-tab ${rightTab === "assist" ? "is-active" : ""}`}
                  style={{ flex: 1 }}
                >
                  <Sparkles size={12} /> AI 创作
                </button>
                {depthMode !== "light" && (
                  <button
                    type="button"
                    onClick={() => setRightTab("critic")}
                    className={`saios-novel-tab ${rightTab === "critic" ? "is-active" : ""}`}
                    style={{ flex: 1 }}
                  >
                    <ShieldCheck size={12} /> 审校体检
                  </button>
                )}
                {depthMode !== "light" && (
                  <button
                    type="button"
                    onClick={() => setRightTab("canon")}
                    className={`saios-novel-tab ${rightTab === "canon" ? "is-active" : ""}`}
                    style={{ flex: 1 }}
                  >
                    <BookMarked size={12} /> 正史速查
                  </button>
                )}
              </div>

              {rightTab === "assist" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, overflowY: "auto" }}>
                  <textarea
                    rows={3}
                    value={aiNote}
                    onChange={(e) => setAiNote(e.target.value)}
                    placeholder="输入本章创作指令：冲突方向、反转或文风要求…"
                    className="saios-textarea"
                  />

                  <div className="saios-grid-2" style={{ gap: 7 }}>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleAiAssist("continue")}
                      className="saios-btn-primary is-sm"
                    >
                      智能续写
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleAiAssist("deslop")}
                      className="saios-btn-primary is-sm"
                    >
                      去 AI 味
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleGenerateBranches()}
                      className="saios-btn-ghost is-sm"
                      style={{ gridColumn: "1 / -1", borderColor: "rgb(168 85 247 / 42%)", color: "#e9d5ff" }}
                    >
                      <GitBranch size={12} /> 3 走向多分支续写（爽点 / 反转 / 暗线）
                    </button>
                    {selectedText && (
                      <button
                        type="button"
                        disabled={aiBusy}
                        onClick={() => void handleAiAssist("rewrite_selection")}
                        className="saios-btn-ghost is-sm"
                        style={{ gridColumn: "1 / -1", borderColor: "rgb(46 229 157 / 45%)", color: "#9cf7d1" }}
                      >
                        <Wand2 size={12} /> 局部改写选中段落（{countNovelWords(selectedText)} 字）
                      </button>
                    )}
                    {depthMode !== "light" && (
                      <>
                        <button
                          type="button"
                          disabled={aiBusy}
                          onClick={() => void handleAiAssist("outline")}
                          className="saios-btn-ghost is-sm"
                        >
                          生成单章细纲
                        </button>
                        <button
                          type="button"
                          disabled={aiBusy}
                          onClick={() => void handleRunLoopPipeline()}
                          className="saios-btn-ghost is-sm"
                        >
                          <Play size={12} /> 三步闭环
                        </button>
                        {depthMode === "pro" && (
                          <button
                            type="button"
                            disabled={aiBusy}
                            onClick={() => void handleAiAssist("character_sim")}
                            className="saios-btn-ghost is-sm"
                            style={{ gridColumn: "1 / -1" }}
                          >
                            <Users size={12} /> 多角色认知模拟推演
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {branchOptions.length > 0 && (
                    <div
                      aria-label="三走向续写候选"
                      style={{ display: "flex", flexDirection: "column", gap: 7 }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5, color: "#e9d5ff" }}>
                        <strong>择一走向续写</strong>
                        <button type="button" onClick={() => setBranchOptions([])} className="saios-btn-ghost is-sm" style={{ height: 20, fontSize: 10.5 }}>
                          收起
                        </button>
                      </div>
                      {branchOptions.map((br) => (
                        <div key={br.id} className="saios-subcard" style={{ padding: "8px 10px", gap: 5, borderColor: "rgb(168 85 247 / 35%)" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                            <span className="saios-tag" style={{ fontSize: 10 }}>{br.tag}</span>
                            <button
                              type="button"
                              onClick={() => handleAdoptBranch(br)}
                              className="saios-btn-primary is-sm"
                              style={{ height: 22, fontSize: 10.5 }}
                            >
                              采纳此走向
                            </button>
                          </div>
                          <div style={{ fontSize: 11.5, fontWeight: 600, color: "#f8fafc" }}>{br.hook}</div>
                          <div style={{ fontSize: 11, color: "#cbd5e1", maxHeight: 110, overflowY: "auto", whiteSpace: "pre-wrap", lineHeight: 1.55 }}>
                            {br.prose}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* 任务生命周期控制条（运行/暂停时可见） */}
                  {(workflowLifecycle === "running" || workflowLifecycle === "paused") && (
                    <div className="saios-subcard" style={{ padding: "8px 10px", gap: 6, borderColor: "rgb(255 190 76 / 45%)" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11.5 }}>
                        <span style={{ color: "#ffe09e" }}>
                          {workflowLifecycle === "paused" ? "闭环任务已暂停" : "正在执行 3 步闭环…"}
                        </span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button type="button" onClick={handleTogglePauseTask} className="saios-btn-ghost is-sm" style={{ padding: "2px 7px", fontSize: 11 }}>
                            {workflowLifecycle === "paused" ? <Play size={10} /> : <Pause size={10} />}
                            {workflowLifecycle === "paused" ? "继续" : "暂停"}
                          </button>
                          <button type="button" onClick={handleCancelTask} className="saios-btn-ghost is-sm is-danger" style={{ padding: "2px 7px", fontSize: 11 }}>
                            <Square size={10} /> 取消
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* 高级信息默认折叠（专业模式下更易查证） */}
                  {depthMode !== "light" && (
                    <div className="saios-subcard" style={{ padding: "8px 10px", gap: 8 }}>
                      <button
                        type="button"
                        onClick={() => setShowAdvancedAi((v) => !v)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          background: "transparent",
                          border: 0,
                          color: "#9db9ea",
                          fontSize: 11.5,
                          fontWeight: 600,
                          cursor: "pointer",
                          padding: 0,
                        }}
                      >
                        <span>上下文与工作流详情</span>
                        {showAdvancedAi ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>

                      {showAdvancedAi && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                          <label
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              fontSize: 11.5,
                              color: "#cfe0ff",
                              cursor: "pointer",
                            }}
                          >
                            <span>
                              注入已确认正史与偏好（{(activeBook?.worldRules ?? []).filter((r) => r.canonStatus !== "pending" && r.canonStatus !== "deprecated").length} 规则 ·{" "}
                              {(activeBook?.characterStates ?? []).filter((c) => c.canonStatus !== "pending" && c.canonStatus !== "deprecated").length} 人物）
                            </span>
                            <input
                              type="checkbox"
                              checked={injectCanon}
                              onChange={(e) => setInjectCanon(e.target.checked)}
                            />
                          </label>
                          {(
                            [
                              ["1. 叙事续写", loopSteps[0]],
                              ["2. 连续性审查", loopSteps[1]],
                              ["3. 去 AI 味精修", loopSteps[2]],
                            ] as const
                          ).map(([label, st]) => (
                            <div
                              key={label}
                              style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11 }}
                            >
                              <span style={{ color: "#cbd8f2" }}>{label}</span>
                              <span
                                className={`saios-novel-badge ${
                                  st === "done" ? "is-emerald" : st === "running" ? "is-amber" : st === "error" ? "is-rose" : ""
                                }`}
                              >
                                {st === "done" ? "完成" : st === "running" ? "运行中" : st === "error" ? "异常" : "待命"}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="saios-subcard" style={{ marginTop: "auto", gap: 7, padding: "10px 12px" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#bed7ff" }}>跨模块联动</div>
                    <button
                      type="button"
                      disabled={!activeBook || !activeChapter}
                      onClick={() => setShowScriptPanel(true)}
                      className="saios-btn-ghost is-sm"
                    >
                      <Film size={12} /> 转漫剧分镜剧本（直通画图/视频）
                    </button>
                    <button
                      type="button"
                      disabled={!activeChapter}
                      onClick={() =>
                        navigateWithContext("comic", {
                          storyIdea: `${activeChapter?.title || ""}：${(activeChapter?.content || activeChapter?.outline || "").slice(0, 200)}`,
                        })
                      }
                      className="saios-btn-ghost is-sm"
                    >
                      <Palette size={12} /> 送往 AI 漫画拆镜 →
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy || !activeChapter}
                      onClick={() => void handleExtractCharacter()}
                      className="saios-btn-ghost is-sm"
                    >
                      <UserPlus size={12} /> 提取角色卡到角色工坊
                    </button>
                    {depthMode === "pro" && (
                      <button
                        type="button"
                        disabled={!activeChapter}
                        onClick={() =>
                          navigateWithContext("orchestrator", {
                            task: `围绕《${activeBook?.title}》${activeChapter?.title} 进行多智能体协同创作与审校：${activeChapter?.outline}`,
                          })
                        }
                        className="saios-btn-ghost is-sm"
                      >
                        <GitBranch size={12} /> 送往多智能体编排台 →
                      </button>
                    )}
                  </div>
                </div>
              )}

              {rightTab === "critic" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, overflowY: "auto" }}>
                  <div className="saios-grid-2" style={{ gap: 6 }}>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleRunCritic()}
                      className="saios-btn-primary is-sm"
                    >
                      <ShieldCheck size={12} /> {aiBusy ? "审查中…" : "连续性体检"}
                    </button>
                    <button
                      type="button"
                      disabled={aiBusy}
                      onClick={() => void handleRunImpactAnalysis()}
                      className="saios-btn-ghost is-sm"
                    >
                      <GitBranch size={12} /> 变更影响分析
                    </button>
                  </div>

                  {impactReport && (
                    <div
                      className="saios-subcard"
                      style={{
                        borderColor: "rgb(118 175 255 / 42%)",
                        padding: "9px 11px",
                        gap: 6,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <strong style={{ fontSize: 12, color: "#9cf7d1" }}>后续章节影响提示</strong>
                        <button
                          type="button"
                          onClick={() => setImpactReport(null)}
                          className="saios-btn-ghost is-sm"
                          style={{ padding: "1px 6px", fontSize: 10.5 }}
                        >
                          收起
                        </button>
                      </div>
                      <div style={{ fontSize: 11.5, color: "#cbd8f2" }}>{impactReport.summary}</div>
                      {impactReport.affectedChapters.length === 0 ? (
                        <div style={{ fontSize: 11.5, color: "var(--saios-emerald)" }}>
                          ✓ 暂未发现与后续章节产生明显因果冲突。
                        </div>
                      ) : (
                        impactReport.affectedChapters.map((item, idx) => (
                          <div key={idx} className="saios-subcard" style={{ padding: "7px 9px", gap: 3 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                              <strong style={{ fontSize: 12, color: "#fff" }}>{item.chapterTitle}</strong>
                              <span
                                className={`saios-novel-badge ${
                                  item.impactLevel === "high"
                                    ? "is-rose"
                                    : item.impactLevel === "medium"
                                      ? "is-amber"
                                      : ""
                                }`}
                              >
                                {item.impactLevel === "high" ? "高影响" : item.impactLevel === "medium" ? "中影响" : "低影响"}
                              </span>
                            </div>
                            <div style={{ fontSize: 11.5, color: "#cbd8f2" }}>{item.reason}</div>
                            <div style={{ fontSize: 11, color: "#ffe09e" }}>建议：{item.actionHint}</div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {criticReport ? (
                    <>
                      <div className="saios-subcard" style={{ padding: "10px 12px", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <span style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>一致性健康度</span>
                          <span
                            className={`saios-novel-badge ${
                              criticReport.score >= 85 ? "is-emerald" : criticReport.score >= 65 ? "is-amber" : "is-rose"
                            }`}
                          >
                            {criticReport.score} / 100
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: "#cbd8f2", lineHeight: 1.55 }}>{criticReport.summary}</div>
                      </div>

                      {criticReport.issues.length === 0 ? (
                        <div className="saios-subcard" style={{ fontSize: 12, color: "#9cf7d1" }}>
                          ✓ 未发现明显时间线、世界规则或人设认知冲突。
                        </div>
                      ) : (
                        criticReport.issues.map((iss, idx) => {
                          const sm = severityMeta(iss.severity);
                          return (
                            <div key={idx} className="saios-subcard" style={{ gap: 5, padding: "9px 11px" }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4, flexWrap: "wrap" }}>
                                <span className={`saios-novel-badge ${sm.cls}`}>
                                  <AlertTriangle size={10} /> {sm.label} · {iss.category}
                                </span>
                                <div style={{ display: "flex", gap: 4 }}>
                                  <button
                                    type="button"
                                    onClick={() => handleIgnoreCriticIssue(iss)}
                                    className="saios-btn-ghost is-sm"
                                    style={{ fontSize: 10.5, padding: "2px 6px" }}
                                    title="标记为刻意安排，不再重复报警"
                                  >
                                    <EyeOff size={10} /> 这是故意的
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAiNote(`修复【${iss.title}】：${iss.suggestion}`);
                                      setRightTab("assist");
                                    }}
                                    className="saios-btn-ghost is-sm"
                                    style={{ fontSize: 10.5, padding: "2px 6px" }}
                                  >
                                    填入指令
                                  </button>
                                </div>
                              </div>
                              <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>{iss.title}</div>
                              {iss.evidence && (
                                <div style={{ fontSize: 11, color: "#ffe09e" }}>证据：“{iss.evidence}”</div>
                              )}
                              {iss.violatedCanon && (
                                <div style={{ fontSize: 11, color: "#bed7ff" }}>涉及正史：{iss.violatedCanon}</div>
                              )}
                              <div style={{ fontSize: 11.5, color: "#cbd8f2", lineHeight: 1.5 }}>
                                {iss.reason || iss.detail}
                              </div>
                              <div style={{ fontSize: 11.5, color: "#9cf7d1" }}>建议：{iss.suggestion}</div>
                            </div>
                          );
                        })
                      )}
                    </>
                  ) : (
                    <div className="saios-subcard" style={{ fontSize: 12, color: "var(--saios-muted)", lineHeight: 1.6 }}>
                      将问题分为「严重冲突 / 逻辑风险 / 风格建议 / 待作者判断」四级，每条附带原文证据与涉事正史。
                    </div>
                  )}
                </div>
              )}

              {rightTab === "canon" && (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1, overflowY: "auto" }}>
                  <button
                    type="button"
                    disabled={aiBusy}
                    onClick={() => void handleDetectCanonUpdates()}
                    className="saios-btn-primary is-sm"
                  >
                    <Sparkles size={12} /> {aiBusy ? "识别中…" : "识别本章新事实（生成更新建议）"}
                  </button>

                  {pendingCanonSync && (
                    <div
                      className="saios-subcard"
                      style={{
                        borderColor: "rgb(46 229 157 / 45%)",
                        background: "linear-gradient(155deg, rgb(12 52 64 / 75%), rgb(8 20 46 / 92%))",
                        gap: 6,
                        padding: 10,
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 700, color: "#9cf7d1" }}>
                        待确认正史更新建议（需人工确认后写入）
                      </div>
                      {pendingCanonSync.chapterSummary && (
                        <div style={{ fontSize: 11.5, color: "#e6f2ff" }}>
                          <strong>本章摘要：</strong>{pendingCanonSync.chapterSummary}
                        </div>
                      )}
                      {(pendingCanonSync.characterUpdates ?? []).map((u, i) => (
                        <div key={i} style={{ fontSize: 11.5, color: "#ffe09e" }}>
                          • [{u.confidence === "inferred" ? "合理推断" : "明确事实"}] {u.name}：{u.currentState || u.knowledgeBoundary}
                        </div>
                      ))}
                      {(pendingCanonSync.newForeshadows ?? []).map((f, i) => (
                        <div key={i} style={{ fontSize: 11.5, color: "#bed7ff" }}>
                          • [{f.confidence === "inferred" ? "合理推断" : "明确事实"}] 新伏笔：{f.title}
                        </div>
                      ))}
                      {pendingCanonSync.timelineEvent?.event && (
                        <div style={{ fontSize: 11.5, color: "#cbd8f2" }}>
                          • 时间线：{pendingCanonSync.timelineEvent.event} → {pendingCanonSync.timelineEvent.consequence}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <button
                          type="button"
                          onClick={() => void handleConfirmCanonUpdates()}
                          className="saios-btn-primary is-sm"
                          style={{ flex: 1 }}
                        >
                          <Check size={12} /> 确认写入正史并归档
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingCanonSync(null)}
                          className="saios-btn-ghost is-sm is-danger"
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                  )}

                  <div style={{ fontSize: 11.5, fontWeight: 700, color: "#9db9ea" }}>已确认人物状态与认知边界</div>
                  {(activeBook?.characterStates ?? []).filter((c) => c.canonStatus !== "pending" && c.canonStatus !== "deprecated").length === 0 ? (
                    <div className="saios-subcard" style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                      暂无已确认人物记录，可前往顶部「正史库」添加或确认。
                    </div>
                  ) : (
                    (activeBook?.characterStates ?? [])
                      .filter((c) => c.canonStatus !== "pending" && c.canonStatus !== "deprecated")
                      .slice(0, 5)
                      .map((c) => (
                        <div key={c.id} className="saios-subcard" style={{ padding: "8px 10px", gap: 3 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>
                            {c.name} <span style={{ fontWeight: 400, color: "var(--saios-muted)" }}>· {c.role}</span>
                          </div>
                          {c.currentState && (
                            <div style={{ fontSize: 11.5, color: "#cbd8f2" }}>状态：{c.currentState}</div>
                          )}
                          {c.knowledgeBoundary && (
                            <div style={{ fontSize: 11.5, color: "#ffe09e" }}>认知边界：{c.knowledgeBoundary}</div>
                          )}
                        </div>
                      ))
                  )}

                  <div style={{ fontSize: 11.5, fontWeight: 700, color: "#9db9ea" }}>待回收伏笔</div>
                  {(activeBook?.foreshadows ?? [])
                    .filter((f) => f.status === "planted" && f.canonStatus !== "pending" && f.canonStatus !== "deprecated")
                    .slice(0, 5)
                    .map((f) => (
                      <div key={f.id} className="saios-subcard" style={{ padding: "8px 10px", gap: 4 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                          <div style={{ fontSize: 12, fontWeight: 700, color: "#ffe09e" }}>• {f.title}</div>
                          <button
                            type="button"
                            onClick={() => {
                              updateActiveBook({
                                foreshadows: (activeBook?.foreshadows ?? []).map((x) =>
                                  x.id === f.id ? { ...x, status: "payoff" } : x,
                                ),
                              });
                              setStatusMsg(`已标记伏笔「${f.title}」在本章回收`);
                            }}
                            className="saios-btn-ghost is-sm"
                            style={{ fontSize: 10.5, padding: "2px 6px" }}
                          >
                            标记已回收
                          </button>
                        </div>
                        <div style={{ fontSize: 11, color: "var(--saios-muted)" }}>{f.note}</div>
                      </div>
                    ))}
                </div>
              )}
            </aside>
          )}
        </div>
      )}

      {showDeconstructModal && (
        <NovelDeconstructModal
          onClose={() => setShowDeconstructModal(false)}
          onBookCreated={(book, allBooks) => {
            setBooks(allBooks);
            bookIdRef.current = book.id;
            setBookId(book.id);
            if (book.chapters.length) setChapterId(book.chapters[0].id);
            setSaveState("synced");
            setStatusMsg(`已按拆书骨架创建 100% 原创新书《${book.title}》`);
          }}
        />
      )}

      {showScriptPanel && activeBook && activeChapter && (
        <NovelScriptPanel
          bookId={activeBook.id}
          bookTitle={activeBook.title}
          chapterId={activeChapter.id}
          chapterTitle={activeChapter.title}
          returnThreadId={returnThreadId}
          onClose={() => setShowScriptPanel(false)}
        />
      )}

      <NovelCollabPanel
        open={showCollabPanel}
        onClose={() => setShowCollabPanel(false)}
        book={activeBook}
        syncConfig={syncConfig}
        syncBusy={syncBusy}
        onUpdateSyncConfig={(next) => {
          setSyncConfig(next);
          saveSyncConfig(next);
        }}
        onRunSyncNow={handleRunSyncNow}
        collabConfig={collabConfig}
        collabStatus={collabStatus}
        collabDetail={collabDetail}
        peers={collabPeers}
        onUpdateCollabConfig={(next) => {
          setCollabConfig(next);
          saveCollabConfig(next);
        }}
        onUpdateBookMembers={(members: NovelCollabMember[]) => {
          updateActiveBook({ collabMembers: members });
          setStatusMsg(`已更新协作成员权限（共 ${members.length} 人）`);
        }}
      />
    </div>
  );
}
