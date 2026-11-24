import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Download,
  FileImage,
  FolderOpen,
  Image as ImageIcon,
  Maximize2,
  MessageSquare,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import {
  consumePageContext,
  downloadTextFile,
  fetchVerifiedImageHistory,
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
  type ComicPanel,
  type ComicProject,
  type HistoryRecord,
} from "../saios-api";
import { clearDraft, readDraft, writeDraft } from "../draft-store";
import { patchComicPanelImage } from "./comic/comic-workbench";

const STYLES = ["日系赛博动画分镜", "新海诚光影", "水彩手绘", "黑白热血漫画"];
const COMIC_IDEA_DRAFT_KEY = "yuncai:comic:idea-draft";
const PANELS_PER_PAGE = 4;

interface ExportedComicPage {
  page: number;
  path: string;
  width: number;
  height: number;
  size: number;
}

export function SaiosComicPage() {
  const [projects, setProjects] = useState<ComicProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [selectedPanelId, setSelectedPanelId] = useState("");
  const [focusPanelId, setFocusPanelId] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [idea, setIdea] = useState(
    () => readDraft<string>(COMIC_IDEA_DRAFT_KEY) ?? "暴雨夜，少女在屋顶看见悬浮的星门矩阵",
  );
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);
  const [exportedPages, setExportedPages] = useState<ExportedComicPage[]>([]);
  const [renderingId, setRenderingId] = useState("");
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [historyImgs, setHistoryImgs] = useState<HistoryRecord[]>([]);
  const [pickingPanelId, setPickingPanelId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [layoutMode, setLayoutMode] = useState<"grid" | "strip">("grid");
  const [pendingStoryboardConfirm, setPendingStoryboardConfirm] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const pendingProjectIdRef = useRef<string | null>(null);
  const projectsRef = useRef<ComicProject[]>([]);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => {
    if (!focusPanelId) return;
    const el = document.getElementById(`comic-panel-${focusPanelId}`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusPanelId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (idea.trim()) writeDraft(COMIC_IDEA_DRAFT_KEY, idea);
      else clearDraft(COMIC_IDEA_DRAFT_KEY);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [idea]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const resumeBindingsOnce = useCallback(async (loadedProjects: ComicProject[]) => {
    if (!loadedProjects.length) return;
    const bindings = readPendingJobBindings().filter(
      (b) => b.kind === "comic-panel" && loadedProjects.some((p) => p.id === b.targetId),
    );
    if (!bindings.length) return;
    const notes = await resumePendingJobBindings(
      async (binding, resultPath) => {
        const proj = projectsRef.current.find((p) => p.id === binding.targetId);
        const panel = proj?.panels.find((p) => p.id === binding.panelId);
        if (!proj || !panel || !binding.panelId) throw new Error("项目或分格已删除");
        const updated = patchComicPanelImage(proj, binding.panelId, resultPath);
        const saved = await saiosRpc<{ projects: ComicProject[] }>("saios_comic_save", { project: updated });
        projectsRef.current = saved.projects;
        setProjects(saved.projects);
      },
      ["comic-panel"],
    );
    if (notes.length && aliveRef.current) {
      setStatusMsg(`${notes.length} 个挂起分格图像已按任务账本回填并保存`);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      const [res, charRes, hList] = await Promise.all([
        saiosRpc<{ projects: ComicProject[] }>("saios_comic_list"),
        saiosRpc<{ items?: CharacterCard[] }>("saios_character_list").catch(() => ({
          items: [] as CharacterCard[],
        })),
        fetchVerifiedImageHistory(40).catch(() => [] as HistoryRecord[]),
      ]);
      setError("");
      setCharacters(charRes.items ?? []);
      setHistoryImgs(hList);
      const loadedProjects = res.projects ?? [];
      setProjects(loadedProjects);
      projectsRef.current = loadedProjects;
      setDirty(false);

      const ctx = consumePageContext<{
        storyIdea?: string;
        comicId?: string;
        panelId?: string;
        workId?: string;
        projectId?: string;
        characterId?: string;
        preserveIdea?: boolean;
      }>("comic");
      if (ctx?.projectId) pendingProjectIdRef.current = ctx.projectId;
      const targetComicId = ctx?.comicId || ctx?.workId;
      const foundComic = targetComicId ? loadedProjects.find((p) => p.id === targetComicId) : undefined;
      let activeProj = loadedProjects[0];
      if (loadedProjects.length) {
        const picked =
          foundComic ||
          loadedProjects.find((p) => p.id === projectId) ||
          loadedProjects[0];
        activeProj = picked;
        setProjectId(picked.id);
      }
      if (targetComicId && !foundComic) {
        setError(`未找到目标漫画工程（ID：${targetComicId}，可能已被删除）。请从上方下拉框选择已有话数或新建话数。`);
      }
      if (ctx?.characterId && activeProj) {
        const charInfo = (charRes.items ?? []).find((c) => c.id === ctx.characterId);
        setProjects((prev) =>
          prev.map((p) => (p.id === activeProj!.id ? { ...p, boundCharacterId: ctx.characterId } : p)),
        );
        setDirty(true);
        setStatusMsg(
          `已为当前漫画话数绑定角色锚点「${charInfo?.name || ctx.characterId}」${charInfo?.turnaroundPath ? "（三视图设定表）" : charInfo?.avatarPath ? "（立绘）" : ""}，记得点「保存」落盘`,
        );
      }
      if (ctx?.panelId && activeProj) {
        const pIdx = activeProj.panels.findIndex((pnl) => pnl.id === ctx.panelId);
        if (pIdx >= 0) {
          setFocusPanelId(ctx.panelId);
          setSelectedPanelId(ctx.panelId);
          setCurrentPage(Math.floor(pIdx / PANELS_PER_PAGE) + 1);
        } else {
          setSelectedPanelId(activeProj.panels[0]?.id ?? "");
          setStatusMsg(`已打开所属漫画话数《${activeProj.title}》，但原定位分格（${ctx.panelId}）已不存在，请在画布中重新选格`);
        }
      } else if (activeProj?.panels.length) {
        setSelectedPanelId((prev) =>
          activeProj!.panels.some((p) => p.id === prev) ? prev : activeProj!.panels[0].id,
        );
      }
      if (ctx?.storyIdea && (!ctx.preserveIdea || !idea.trim())) {
        setIdea(ctx.storyIdea);
        setStatusMsg("已带入剧情创意，点击「AI 拆镜」可选择覆盖或追加分格");
      } else if (foundComic && !ctx?.panelId) {
        setStatusMsg(`已恢复漫画工程《${foundComic.title}》`);
      }
      void resumeBindingsOnce(loadedProjects);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [idea, projectId, resumeBindingsOnce]);

  useSaiosInit(load);

  const active = projects.find((p) => p.id === projectId) ?? projects[0];
  const boundCharId = active?.boundCharacterId ?? "";
  const selectedPanel = useMemo(
    () => active?.panels.find((p) => p.id === selectedPanelId) ?? active?.panels[0] ?? null,
    [active, selectedPanelId],
  );
  const totalPages = Math.max(1, Math.ceil((active?.panels.length ?? 0) / PANELS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const visiblePanels = useMemo(() => {
    if (!active) return [];
    if (layoutMode === "strip") return active.panels;
    const start = (safePage - 1) * PANELS_PER_PAGE;
    return active.panels.slice(start, start + PANELS_PER_PAGE);
  }, [active, layoutMode, safePage]);

  const updateActive = (patch: Partial<ComicProject>) => {
    if (!active) return;
    setDirty(true);
    setProjects((prev) => prev.map((p) => (p.id === active.id ? { ...p, ...patch } : p)));
  };

  const updatePanel = (pid: string, patch: Partial<ComicPanel>) => {
    if (!active) return;
    updateActive({
      panels: active.panels.map((pnl) => (pnl.id === pid ? { ...pnl, ...patch } : pnl)),
    });
  };

  const movePanel = (pid: string, delta: -1 | 1) => {
    if (!active) return;
    const idx = active.panels.findIndex((p) => p.id === pid);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= active.panels.length) return;
    const copy = [...active.panels];
    const [item] = copy.splice(idx, 1);
    copy.splice(target, 0, item);
    updateActive({ panels: copy.map((p, i) => ({ ...p, index: i + 1 })) });
    setCurrentPage(Math.floor(target / PANELS_PER_PAGE) + 1);
  };

  const handleSave = async (proj?: ComicProject): Promise<ComicProject | null> => {
    const target = proj ?? active;
    if (!target || saving) return null;
    setSaving(true);
    setError("");
    try {
      const normalized: ComicProject = {
        ...target,
        panels: target.panels.map((p, i) => ({
          ...p,
          id: p.id.startsWith("tmp-") ? "" : p.id,
          index: i + 1,
        })),
      };
      const res = await saiosRpc<{ projects: ComicProject[] }>("saios_comic_save", { project: normalized });
      if (!aliveRef.current) return null;
      setProjects(res.projects);
      setDirty(false);
      const savedProj =
        (target.id ? res.projects.find((p) => p.id === target.id) : res.projects[0]) ?? res.projects[0] ?? null;
      if (savedProj) {
        setProjectId(savedProj.id);
        if (savedProj.panels.length && !savedProj.panels.some((p) => p.id === selectedPanelId)) {
          setSelectedPanelId(savedProj.panels[0].id);
        }
        if (pendingProjectIdRef.current) {
          await bindWorkToPendingProject("comic", savedProj.id, pendingProjectIdRef.current);
        }
      }
      setStatusMsg(`漫画话数「${target.title}」已保存`);
      return savedProj;
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      if (aliveRef.current) setSaving(false);
    }
  };

  const handleNewProject = async () => {
    const num = projects.length + 1;
    const fresh: ComicProject = {
      id: "",
      title: `新漫剧第 ${num} 话`,
      style: STYLES[0],
      updatedAt: 0,
      boundCharacterId: boundCharId || null,
      panels: [
        {
          id: "",
          index: 1,
          shot: "镜头 01 · 全景",
          description: idea.slice(0, 80) || "星门开启的夜空天台",
          dialogue: "那就是……另一侧的世界？",
          prompt: "anime girl on rainy rooftop looking at glowing portal, cinematic",
          imagePath: null,
        },
      ],
    };
    setExportedPages([]);
    setCurrentPage(1);
    await handleSave(fresh);
  };

  const handleDeleteProject = async () => {
    if (!active || projects.length <= 1) return;
    if (!window.confirm(`确定删除漫画话数「${active.title}」吗？`)) return;
    try {
      const res = await saiosRpc<{ projects: ComicProject[] }>("saios_comic_delete", { id: active.id });
      setProjects(res.projects);
      setDirty(false);
      setExportedPages([]);
      if (res.projects.length) {
        setProjectId(res.projects[0].id);
        setSelectedPanelId(res.projects[0].panels[0]?.id ?? "");
      }
      setStatusMsg(`已删除漫画话数「${active.title}」`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAddPanel = () => {
    if (!active) return;
    const idx = active.panels.length + 1;
    const newId = `tmp-${Date.now()}`;
    const pnl: ComicPanel = {
      id: newId,
      index: idx,
      shot: `镜头 ${String(idx).padStart(2, "0")} · 中景`,
      description: "新分镜画面描述",
      dialogue: "",
      prompt: "anime comic panel, crisp linework",
      imagePath: null,
    };
    const nextPanels = [...active.panels, pnl];
    updateActive({ panels: nextPanels });
    setSelectedPanelId(newId);
    setCurrentPage(Math.ceil(nextPanels.length / PANELS_PER_PAGE));
  };

  const handleDeletePanel = (pid: string) => {
    if (!active || active.panels.length <= 1) return;
    const next = active.panels.filter((p) => p.id !== pid).map((p, i) => ({ ...p, index: i + 1 }));
    updateActive({ panels: next });
    if (selectedPanelId === pid) setSelectedPanelId(next[0]?.id ?? "");
  };

  const executeAiStoryboard = async (mode: "replace" | "append") => {
    if (!active || !idea.trim() || busy) return;
    setPendingStoryboardConfirm(false);
    setBusy(true);
    setError("");
    try {
      const boundChar = characters.find((c) => c.id === boundCharId) ?? null;
      const storyWithChar = boundChar
        ? `${idea.trim()}\n出场主角：${boundChar.name}（${boundChar.role}，${boundChar.outfitNotes || boundChar.personality}）`
        : idea.trim();
      const res = await saiosRpc<{ raw: string }>("saios_comic_ai_storyboard", {
        storyIdea: storyWithChar,
        style: active.style,
      });
      const parsed = parseAiJson<Partial<ComicPanel>[]>(res.raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const basePanels = mode === "append" ? active.panels : [];
        const mapped: ComicPanel[] = [
          ...basePanels,
          ...parsed.map((p, i) => ({
            id: "",
            index: basePanels.length + i + 1,
            shot: p.shot || `镜头 ${String(basePanels.length + i + 1).padStart(2, "0")}`,
            description: p.description || "",
            dialogue: p.dialogue || "",
            prompt: p.prompt || "",
            imagePath: null,
          })),
        ];
        const saved = await handleSave({ ...active, panels: mapped });
        if (saved && aliveRef.current) {
          setStatusMsg(
            mode === "append"
              ? `已追加 ${parsed.length} 个 AI 分格（原有 ${basePanels.length} 格保留）并落盘`
              : `已按新分镜生成 ${parsed.length} 个分格并落盘`,
          );
        }
      } else if (aliveRef.current) {
        setError("AI 返回的分镜 JSON 格式无效或为空，请补充剧情重试");
      }
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const handleRequestAiStoryboard = () => {
    if (!active || !idea.trim() || busy) return;
    const hasExistingWork = active.panels.some((p) => Boolean(p.imagePath) || p.description.trim().length > 0);
    if (hasExistingWork) {
      setPendingStoryboardConfirm(true);
    } else {
      void executeAiStoryboard("replace");
    }
  };

  const renderSinglePanel = async (pnl: ComicPanel, currentProj: ComicProject): Promise<ComicProject> => {
    // 若分格尚未落盘（tmp ID），先保存获得正式 ID 便于挂起任务回填
    let workingProj = currentProj;
    let workingPanelId = pnl.id;
    if (pnl.id.startsWith("tmp-") || !currentProj.id) {
      const saved = await handleSave(currentProj);
      if (saved) {
        workingProj = saved;
        workingPanelId = saved.panels.find((p) => p.index === pnl.index)?.id ?? pnl.id;
      }
    }
    const boundChar = characters.find((c) => c.id === (workingProj.boundCharacterId ?? "")) ?? null;
    const refPath = boundChar?.turnaroundPath || boundChar?.avatarPath || null;
    const charPrompt = boundChar
      ? [`角色：${boundChar.name}`, boundChar.outfitNotes?.trim(), boundChar.stylePrompt?.trim()]
          .filter(Boolean)
          .join("，")
      : "";
    const res = await saiosRpc<{ ids: string[] }>("submit_job", {
      payload: {
        prompt: [workingProj.style || "日系漫画", charPrompt, pnl.description, pnl.prompt]
          .filter(Boolean)
          .join("，"),
        ratio: "3:2",
        longEdge: 1024,
        count: 1,
        sourceImage: refPath,
        sourceImages: refPath ? [refPath] : null,
      },
    });
    const jobId = res.ids[0];
    if (!jobId) throw new Error("提交生图任务未返回任务 ID");
    if (workingProj.id) {
      savePendingJobBinding({
        jobId,
        kind: "comic-panel",
        targetId: workingProj.id,
        panelId: workingPanelId,
        createdAt: Date.now(),
      });
    }
    const wait = await waitForImageJob(jobId);
    if (!wait.settled || !wait.resultPath) {
      throw new Error("等待出图超时：任务绑定已保存，重新进入本页会自动回填");
    }
    const assetPath = wait.resultPath;
    // 回填时读取最新的工程快照，只改目标分格的 imagePath，不覆盖等待期间用户对其他分格或对白的编辑
    const latestProj = projectsRef.current.find((p) => p.id === workingProj.id) ?? workingProj;
    const updatedProj = patchComicPanelImage(latestProj, workingPanelId, assetPath);
    const saved = await saiosRpc<{ projects: ComicProject[] }>("saios_comic_save", { project: updatedProj });
    removePendingJobBinding(jobId);
    projectsRef.current = saved.projects;
    setProjects(saved.projects);
    setDirty(false);
    return saved.projects.find((p) => p.id === updatedProj.id) ?? updatedProj;
  };

  const handleRenderPanel = async (pnl: ComicPanel) => {
    if (!active || renderingId) return;
    setRenderingId(pnl.id);
    setError("");
    setStatusMsg(`正在生成分格 #${pnl.index} 并回填…`);
    try {
      await renderSinglePanel(pnl, active);
      setStatusMsg(`分格 #${pnl.index} 已生成图像并持久化`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRenderingId("");
    }
  };

  const handleRenderAll = async () => {
    if (!active || renderingId) return;
    setError("");
    let cur = active;
    try {
      for (const pnl of cur.panels) {
        if (!aliveRef.current) return;
        setRenderingId(pnl.id);
        setStatusMsg(`批量出图：正在生成第 ${pnl.index}/${cur.panels.length} 格…`);
        cur = await renderSinglePanel(pnl, cur);
      }
      if (aliveRef.current) setStatusMsg(`全部 ${cur.panels.length} 个分格图像已生成并落盘`);
    } catch (e) {
      if (aliveRef.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (aliveRef.current) setRenderingId("");
    }
  };

  const handleExportMd = () => {
    if (!active) return;
    const md = [
      `# ${active.title}`,
      `画风：${active.style}\n`,
      ...active.panels.map(
        (p) =>
          `## #${p.index} ${p.shot}\n- 画面：${p.description}\n- 对白：${p.dialogue || "无"}\n- Prompt：\`${p.prompt}\`\n- 成图：${p.imagePath || "未生成"}`,
      ),
    ].join("\n\n");
    downloadTextFile(`${active.title}.md`, md, "text/markdown;charset=utf-8");
  };

  const handleExportPagesPng = async () => {
    if (!active || exportingPng) return;
    setExportingPng(true);
    setError("");
    try {
      const saved = dirty || !active.id ? await handleSave(active) : active;
      const targetId = saved?.id || active.id;
      if (!targetId) throw new Error("请先保存漫画话数后再导出分页 PNG");
      const res = await saiosRpc<{ pages: ExportedComicPage[]; pageCount: number }>("saios_comic_export_pages", {
        comicId: targetId,
        panelsPerPage: PANELS_PER_PAGE,
      });
      setExportedPages(res.pages ?? []);
      setStatusMsg(`已导出 ${res.pageCount} 页漫画成图 PNG（含对白排版，保存在 comic-exports/）`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div className="saios-page-head">
        <div>
          <h1 className="saios-page-title">AI 漫画 · 分镜画布工作台</h1>
          <p className="saios-page-subtitle">
            {active?.title || "漫画项目"} · {active?.panels.length ?? 0} 格（共 {totalPages} 页）
            {dirty ? " · 有未保存修改" : " · 已保存"}
          </p>
        </div>
        <div className="saios-head-actions" style={{ flexWrap: "wrap" }}>
          <select
            aria-label="选择漫画项目"
            value={active?.id ?? ""}
            onChange={(e) => {
              setProjectId(e.target.value);
              setCurrentPage(1);
              setExportedPages([]);
              const target = projects.find((p) => p.id === e.target.value);
              setSelectedPanelId(target?.panels[0]?.id ?? "");
            }}
            className="saios-select"
            style={{ width: 170, height: 32 }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.title}</option>
            ))}
          </select>
          <button type="button" onClick={() => void handleNewProject()} className="saios-btn-ghost is-sm">
            <Plus size={12} /> 新建话数
          </button>
          {active && (
            <button
              type="button"
              onClick={() => {
                const targetPnl =
                  active.panels.find((p) => p.id === selectedPanelId) ?? active.panels[0];
                navigateWithContext("dialogue", {
                  projectId: pendingProjectIdRef.current ?? undefined,
                  workKey: `comic:${active.id}`,
                  prompt: targetPnl
                    ? `请协助修改漫画《${active.title}》第 ${safePage} 页第 #${targetPnl.index} 格（${targetPnl.shot}）：画面「${targetPnl.description}」，对白「${targetPnl.dialogue}」`
                    : `请协助规划漫画《${active.title}》的分镜与对白`,
                });
              }}
              className="saios-btn-ghost is-sm"
            >
              <MessageSquare size={12} /> 交给对话
            </button>
          )}
          <button type="button" disabled={exportingPng} onClick={() => void handleExportPagesPng()} className="saios-btn-ghost is-sm">
            <FileImage size={12} /> {exportingPng ? "渲染分页中…" : "导出分页 PNG"}
          </button>
          <button type="button" onClick={handleExportMd} className="saios-btn-ghost is-sm">
            <Download size={12} /> 导出分镜 MD
          </button>
          <button type="button" disabled={saving || busy} onClick={() => void handleSave()} className="saios-btn-ghost is-sm">
            <Save size={12} /> {saving ? "保存中…" : "保存"}
          </button>
          <button type="button" disabled={busy || !idea.trim()} onClick={handleRequestAiStoryboard} className="saios-btn-primary is-sm">
            <Sparkles size={12} /> {busy ? "拆镜中…" : "AI 拆镜"}
          </button>
        </div>
      </div>

      {statusMsg && <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>✓ {statusMsg}</div>}
      {error && <div className="saios-subcard" role="alert" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>⚠ {error}</div>}

      <div className="saios-cols-3">
        {/* 左栏：话数信息、剧情拆镜与分格目录 */}
        <section className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">话数与分格目录 ({active?.panels.length ?? 0})</h2>
            <button type="button" onClick={handleAddPanel} className="saios-btn-primary is-sm">
              <Plus size={12} /> 加格
            </button>
          </div>
          {active && (
            <div style={{ display: "flex", gap: 6 }}>
              <input
                value={active.title}
                onChange={(e) => updateActive({ title: e.target.value })}
                placeholder="漫画话数标题"
                className="saios-input"
                style={{ fontWeight: 700 }}
              />
              {projects.length > 1 && (
                <button type="button" aria-label="删除此话" onClick={() => void handleDeleteProject()} className="saios-btn-ghost is-icon is-danger">
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          )}
          <div>
            <div className="saios-field-label"><span>剧情创意（用于 AI 拆镜）</span></div>
            <textarea
              rows={2}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="输入这一话的故事片段，点击「AI 拆镜」生成分格…"
              className="saios-textarea"
            />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 360, overflowY: "auto" }}>
            {(active?.panels ?? []).map((p, i) => {
              const isSelected = selectedPanel?.id === p.id;
              return (
                <div
                  key={p.id}
                  onClick={() => {
                    setSelectedPanelId(p.id);
                    setCurrentPage(Math.floor(i / PANELS_PER_PAGE) + 1);
                  }}
                  className={`saios-subcard is-clickable ${isSelected ? "is-active" : ""}`}
                  style={{ padding: "7px 9px", gap: 4, cursor: "pointer" }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                    <strong style={{ fontSize: 12, color: "#fff" }}>
                      #{p.index} {p.shot}
                    </strong>
                    <div style={{ display: "flex", gap: 3 }} onClick={(e) => e.stopPropagation()}>
                      <button type="button" aria-label="上移" disabled={i === 0} onClick={() => movePanel(p.id, -1)} className="saios-btn-ghost is-icon" style={{ width: 22, height: 22 }}>
                        <ArrowUp size={10} />
                      </button>
                      <button type="button" aria-label="下移" disabled={i === (active?.panels.length ?? 1) - 1} onClick={() => movePanel(p.id, 1)} className="saios-btn-ghost is-icon" style={{ width: 22, height: 22 }}>
                        <ArrowDown size={10} />
                      </button>
                      {(active?.panels.length ?? 0) > 1 && (
                        <button type="button" aria-label="删格" onClick={() => handleDeletePanel(p.id)} className="saios-btn-ghost is-icon is-danger" style={{ width: 22, height: 22 }}>
                          <Trash2 size={10} />
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: "var(--saios-muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {p.dialogue ? `“${p.dialogue}”` : p.description || "未填描述"}
                  </div>
                  <div style={{ fontSize: 10, color: p.imagePath ? "#7ff5c5" : "#fcd34d" }}>
                    {p.imagePath ? "✓ 已成图" : "○ 待出图"}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 中栏：可读漫画页画布（支持按页 4 格浏览 & 竖向条漫，真实比例 + 灯箱放大 + 无假占位图） */}
        <section className="saios-panel">
          <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 6 }}>
            <h2 className="saios-panel-title">
              漫画画布 · {layoutMode === "grid" ? `第 ${safePage}/${totalPages} 页` : "条漫连续视图"}
            </h2>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {layoutMode === "grid" && totalPages > 1 && (
                <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <button type="button" disabled={safePage <= 1} onClick={() => setCurrentPage((p) => Math.max(1, p - 1))} className="saios-btn-ghost is-sm">
                    上一页
                  </button>
                  <button type="button" disabled={safePage >= totalPages} onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))} className="saios-btn-ghost is-sm">
                    下一页
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setLayoutMode((m) => (m === "grid" ? "strip" : "grid"))}
                className="saios-btn-ghost is-sm"
              >
                {layoutMode === "grid" ? "切换竖向条漫" : "切换分页网格"}
              </button>
              <button type="button" disabled={Boolean(renderingId)} onClick={() => void handleRenderAll()} className="saios-btn-primary is-sm">
                <Sparkles size={12} /> {renderingId ? "出图中…" : "渲染全格"}
              </button>
            </div>
          </div>

          <div style={{ fontSize: 11, color: "var(--saios-muted)", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
            <span>
              出图进度：{(active?.panels ?? []).filter((p) => Boolean(p.imagePath)).length} / {(active?.panels ?? []).length} 格
            </span>
            <span>点击任意画格即可在右侧编辑脚本、对白与重绘</span>
          </div>

          <div
            className={layoutMode === "grid" ? "saios-grid-2" : ""}
            style={{
              display: layoutMode === "strip" ? "flex" : undefined,
              flexDirection: layoutMode === "strip" ? "column" : undefined,
              gap: 12,
              alignContent: "start",
            }}
          >
            {visiblePanels.map((cell) => {
              const isSelected = selectedPanel?.id === cell.id;
              return (
                <div
                  key={cell.id}
                  id={`comic-panel-${cell.id}`}
                  onClick={() => setSelectedPanelId(cell.id)}
                  className={`saios-subcard ${isSelected ? "is-active" : ""}`}
                  style={{
                    padding: 8,
                    gap: 8,
                    cursor: "pointer",
                    ...(focusPanelId === cell.id || isSelected
                      ? { outline: "2px solid #60a5fa", outlineOffset: 1 }
                      : {}),
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
                    <strong style={{ color: "#e8f1ff" }}>#{cell.index} · {cell.shot}</strong>
                    {cell.imagePath && (
                      <button
                        type="button"
                        aria-label="放大查看分格"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPreviewUrl(saiosAssetUrl(cell.imagePath));
                        }}
                        className="saios-btn-ghost is-sm"
                        style={{ height: 22, padding: "0 6px", fontSize: 10 }}
                      >
                        <Maximize2 size={10} /> 放大
                      </button>
                    )}
                  </div>
                  <div
                    className="saios-thumb"
                    style={{
                      aspectRatio: "3 / 2",
                      background: "#050d20",
                      display: "grid",
                      placeItems: "center",
                    }}
                  >
                    {cell.imagePath ? (
                      <img src={saiosAssetUrl(cell.imagePath)} alt={cell.shot} style={{ objectFit: "contain" }} />
                    ) : (
                      <div style={{ padding: 14, textAlign: "center", fontSize: 11.5, color: "var(--saios-muted)", lineHeight: 1.5 }}>
                        <div style={{ fontWeight: 600, color: "#cbd5e1", marginBottom: 4 }}>尚未生成此格画面</div>
                        <div>{cell.description || "在右侧补写画面描述后点击出图或从图库选图"}</div>
                      </div>
                    )}
                  </div>
                  {cell.dialogue && (
                    <div
                      style={{
                        padding: "6px 9px",
                        borderRadius: 8,
                        background: "rgb(255 255 255 / 94%)",
                        color: "#0f172a",
                        fontSize: 12,
                        fontWeight: 600,
                        lineHeight: 1.45,
                      }}
                    >
                      “{cell.dialogue}”
                    </div>
                  )}
                  <div style={{ display: "flex", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={Boolean(renderingId)}
                      onClick={() => void handleRenderPanel(cell)}
                      className="saios-btn-ghost is-sm"
                      style={{ flex: 1 }}
                    >
                      <ImageIcon size={11} /> {renderingId === cell.id ? "生成中…" : cell.imagePath ? "重绘此格" : "AI 出图"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPickingPanelId(cell.id)}
                      className="saios-btn-ghost is-sm"
                    >
                      图库选图
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 刚导出的分页 PNG 结果回显 */}
          {exportedPages.length > 0 && (
            <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 40%)", gap: 6 }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: "#9cf7d1" }}>
                已导出的漫画分页 PNG（{exportedPages.length} 页）
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {exportedPages.map((pg) => (
                  <div key={pg.path} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
                    <span>第 {pg.page} 页 ({pg.width}×{pg.height})</span>
                    <button type="button" className="saios-btn-ghost is-sm" style={{ height: 22 }} onClick={() => setPreviewUrl(saiosAssetUrl(pg.path))}>
                      查看
                    </button>
                    <button type="button" className="saios-btn-ghost is-sm" style={{ height: 22 }} onClick={() => void saiosRpc("open_path", { path: pg.path }).catch(() => {})}>
                      <FolderOpen size={11} /> 打开
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 右栏：选中分格详情编辑 + 持久化角色锚点与画风 */}
        <aside className="saios-panel">
          <h2 className="saios-panel-title">
            ✎ {selectedPanel ? `编辑分格 #${selectedPanel.index}` : "分格与画风设置"}
          </h2>

          {selectedPanel && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>景别与标题</span>
                <input
                  value={selectedPanel.shot}
                  onChange={(e) => updatePanel(selectedPanel.id, { shot: e.target.value })}
                  className="saios-input"
                  style={{ height: 30, fontSize: 12 }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>画面描述</span>
                <textarea
                  rows={3}
                  value={selectedPanel.description}
                  onChange={(e) => updatePanel(selectedPanel.id, { description: e.target.value })}
                  className="saios-textarea"
                  style={{ fontSize: 12 }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>角色对白 / 旁白气泡</span>
                <textarea
                  rows={2}
                  value={selectedPanel.dialogue}
                  onChange={(e) => updatePanel(selectedPanel.id, { dialogue: e.target.value })}
                  placeholder="留空则不显示气泡"
                  className="saios-textarea"
                  style={{ fontSize: 12 }}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>出图提示词（Prompt）</span>
                <textarea
                  rows={3}
                  value={selectedPanel.prompt}
                  onChange={(e) => updatePanel(selectedPanel.id, { prompt: e.target.value })}
                  className="saios-textarea"
                  style={{ fontSize: 11, fontFamily: "var(--font-mono)", color: "#9eb8ef" }}
                />
              </label>
            </div>
          )}

          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span style={{ color: "var(--saios-muted)" }}>持久化角色一致性锚点</span>
              <select
                aria-label="绑定漫画角色锚点"
                value={boundCharId}
                onChange={(e) => updateActive({ boundCharacterId: e.target.value || null })}
                className="saios-select"
                style={{ height: 30, fontSize: 11.5 }}
              >
                <option value="">不绑定角色锚点</option>
                {characters.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name} {ch.turnaroundPath ? "(三视图)" : ch.avatarPath ? "(立绘)" : "(无参考图)"}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <span style={{ color: "var(--saios-muted)" }}>画风（可点预设或自定义）</span>
              <input
                value={active?.style ?? ""}
                onChange={(e) => updateActive({ style: e.target.value })}
                placeholder="输入自定义漫画画风…"
                className="saios-input"
                style={{ height: 30, fontSize: 12 }}
              />
            </label>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
              {STYLES.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => updateActive({ style: s })}
                  className={`saios-pill ${active?.style === s ? "is-active" : ""}`}
                  style={{ height: 24, fontSize: 11 }}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </aside>
      </div>

      {/* 非破坏性 AI 拆镜确认弹层 */}
      {pendingStoryboardConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认 AI 拆镜方式"
          onClick={() => setPendingStoryboardConfirm(false)}
          style={{ position: "fixed", inset: 0, zIndex: 130, background: "rgb(2 7 18 / 80%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(460px, 100%)", gap: 12 }}>
            <h3 className="saios-panel-title">当前话数已有 {active?.panels.length ?? 0} 个分格</h3>
            <p style={{ margin: 0, fontSize: 12, color: "var(--saios-muted)", lineHeight: 1.6 }}>
              选择「追加到末尾」会保留现有全部脚本与已生成的图片；选择「覆盖整话分格」会用新拆镜替换当前全部格子。
            </p>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button type="button" className="saios-btn-ghost is-sm" onClick={() => setPendingStoryboardConfirm(false)}>
                取消
              </button>
              <button type="button" className="saios-btn-ghost is-sm is-danger" onClick={() => void executeAiStoryboard("replace")}>
                覆盖整话分格
              </button>
              <button type="button" className="saios-btn-primary is-sm" onClick={() => void executeAiStoryboard("append")}>
                追加到末尾（保留原图）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 图库选图弹层 */}
      {pickingPanelId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="为漫画分格选择图库图片"
          onClick={() => setPickingPanelId(null)}
          style={{ position: "fixed", inset: 0, zIndex: 130, background: "rgb(2 7 18 / 80%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div className="saios-panel" onClick={(e) => e.stopPropagation()} style={{ width: "min(720px, 100%)", maxHeight: "82vh", gap: 10 }}>
            <div className="saios-panel-head">
              <h3 className="saios-panel-title">从生图历史选择分格画面 ({historyImgs.length} 张)</h3>
              <button type="button" onClick={() => setPickingPanelId(null)} className="saios-btn-ghost is-sm">关闭</button>
            </div>
            <div className="saios-grid-4" style={{ overflowY: "auto", maxHeight: "60vh" }}>
              {historyImgs.map((img) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => {
                    updatePanel(pickingPanelId, { imagePath: img.assetPath });
                    setPickingPanelId(null);
                    setStatusMsg("已为分格填入所选图片（记得点保存落盘）");
                  }}
                  className="saios-subcard is-clickable"
                  style={{ padding: 5 }}
                >
                  <div className="saios-thumb" style={{ height: 82, background: "#050d20" }}>
                    <img src={saiosAssetUrl(img.assetPath)} alt={img.prompt} style={{ objectFit: "contain" }} />
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 大图预览灯箱 */}
      {previewUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="漫画分格大图预览"
          onClick={() => setPreviewUrl(null)}
          style={{ position: "fixed", inset: 0, zIndex: 140, background: "rgb(2 6 18 / 88%)", display: "grid", placeItems: "center", padding: 24 }}
        >
          <div style={{ position: "relative", maxWidth: "90vw", maxHeight: "88vh" }} onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setPreviewUrl(null)}
              className="saios-btn-primary is-icon"
              style={{ position: "absolute", top: -14, right: -14, borderRadius: "50%" }}
            >
              <X size={14} />
            </button>
            <img src={previewUrl} alt="漫画大图预览" style={{ maxWidth: "90vw", maxHeight: "84vh", borderRadius: 10, display: "block" }} />
          </div>
        </div>
      )}
    </div>
  );
}
