import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  ImagePlus,
  Layers,
  Package,
  Palette,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { inspectImageFile } from "../../../lib/asset-upload";
import { critiqueGeneratedImage, type VisionCritique } from "../../../lib/workspace/planner.service";
import { evaluateVisionCritique } from "../../../core/kernel/multi-eval";
import { queryJobsByIds, saiosAssetUrl, saiosRpc, type HistoryRecord } from "../../saios-api";
import { readDraft, writeDraft } from "../../draft-store";
import {
  composeHanddrawPrompts,
  getColorResource,
  getLayoutResource,
  getStyleResource,
  handrawImageSrc,
  HANDRAW_RESOURCE_VERSION,
  NATURAL_COLOR_ID,
  type HandrawKind,
} from "../toolkit/handraw/handraw-resources";
import { HandrawResourceBrowser } from "../toolkit/handraw/HandrawResourceBrowser";
import {
  buildLocalSocialPublishPlan,
  formatWechatMarkdown,
  formatXhsCopyText,
  getSocialTheme,
  planSocialPublishFromLongText,
  renderWechatInlineHtml,
  resolveHandrawAccentColor,
  SOCIAL_CARD_THEMES,
  type SocialCardItem,
  type SocialCardLayoutMode,
  type SocialPlatformView,
  type SocialPublishPlan,
} from "./social-publish";
import {
  getSocialCardDimensions,
  loadImageElement,
  renderSocialCardToCanvas,
  renderSocialCardToPngBase64,
} from "./social-card-canvas";

const DRAFT_KEY = "yuncai:social-publish:v1";

const DEFAULT_SAMPLE_TEXT = `很多人折腾 AI 工具越折腾越累，功能堆了几十个，真到要发一篇小红书或公众号时反而卡住。

其实第一步不是调模型参数，而是把一段随手写的长文字，拆成 3 个好标题和 4 张一眼能读完的卡片。

第二步把「氛围画面」和「清晰中文」拆开：用 Handraw 手绘风格画无字插画，中文标题和要点由程序高清叠印，彻底告别 AI 画字乱码。

第三步同时导出小红书 3:4 套图 + 公众号 900×383 封面和带样式正文，10 分钟内发出去拿到真实反馈。`;

const LAYOUT_LABELS: Record<SocialCardLayoutMode, string> = {
  "text-only": "纯清晰字卡",
  "top-image": "上图下文",
  "bottom-image": "上文下图",
  "full-bleed": "全幅底图",
};

interface SocialPublishStudioProps {
  history: HistoryRecord[];
  providerMode: string;
  providerName: string;
  incomingImage?: { path: string; seq: number } | null;
  onOpenDesignStudio: (imagePath: string, title: string) => void;
  onRefreshHistory: () => Promise<void>;
}

function textToBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function SocialPublishStudio({
  history,
  providerMode,
  providerName,
  incomingImage,
  onOpenDesignStudio,
  onRefreshHistory,
}: SocialPublishStudioProps) {
  const [plan, setPlan] = useState<SocialPublishPlan>(() => {
    const saved = readDraft<SocialPublishPlan>(DRAFT_KEY);
    if (saved && Array.isArray(saved.xhsCards) && saved.xhsCards.length > 0 && saved.wechatCover) {
      return saved;
    }
    return buildLocalSocialPublishPlan(DEFAULT_SAMPLE_TEXT);
  });

  const [platform, setPlatform] = useState<SocialPlatformView>("xhs");
  const [selectedCardId, setSelectedCardId] = useState<string>("xhs-cover");
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [handrawOpen, setHandrawOpen] = useState(false);
  const [historyPickerOpen, setHistoryPickerOpen] = useState(false);

  const [planningAi, setPlanningAi] = useState(false);
  const [genArtBusy, setGenArtBusy] = useState(false);
  const [genArtJobId, setGenArtJobId] = useState<string | null>(null);
  const [genArtTargetCardId, setGenArtTargetCardId] = useState<string | null>(null);
  const [uploadingImg, setUploadingImg] = useState(false);

  const [critiquing, setCritiquing] = useState(false);
  const [critiqueState, setCritiqueState] = useState<{
    cardId: string;
    report: VisionCritique;
    multi: ReturnType<typeof evaluateVisionCritique>;
  } | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<{ dir: string; files: string[] } | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [copiedFlag, setCopiedFlag] = useState("");

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [loadedImageTick, setLoadedImageTick] = useState(0);

  // 自动保存草稿
  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeDraft(DRAFT_KEY, plan);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [plan]);

  const currentCardList = useMemo<SocialCardItem[]>(() => {
    return platform === "xhs"
      ? plan.xhsCards
      : [plan.wechatCover, ...plan.wechatInlineCards];
  }, [platform, plan.xhsCards, plan.wechatCover, plan.wechatInlineCards]);

  const activeCard = useMemo<SocialCardItem>(() => {
    return currentCardList.find((c) => c.id === selectedCardId) ?? currentCardList[0];
  }, [currentCardList, selectedCardId]);

  useEffect(() => {
    if (!currentCardList.some((c) => c.id === selectedCardId)) {
      setSelectedCardId(currentCardList[0]?.id ?? "xhs-cover");
    }
  }, [currentCardList, selectedCardId]);

  const updateCardById = useCallback((cardId: string, patch: Partial<SocialCardItem>) => {
    setPlan((prev) => ({
      ...prev,
      updatedAt: Date.now(),
      xhsCards: prev.xhsCards.map((c) => (c.id === cardId ? { ...c, ...patch } : c)),
      wechatCover: prev.wechatCover.id === cardId ? { ...prev.wechatCover, ...patch } : prev.wechatCover,
      wechatInlineCards: prev.wechatInlineCards.map((c) =>
        c.id === cardId ? { ...c, ...patch } : c,
      ),
    }));
  }, []);

  // 从「自由生图」一键送来的图片自动贴进当前卡片
  const lastIncomingSeqRef = useRef(0);
  useEffect(() => {
    if (!incomingImage || incomingImage.seq === lastIncomingSeqRef.current) return;
    lastIncomingSeqRef.current = incomingImage.seq;
    const target = activeCard;
    if (!target) return;
    updateCardById(target.id, {
      imagePath: incomingImage.path,
      layoutMode: target.layoutMode === "text-only" ? "top-image" : target.layoutMode,
    });
    setStatusMsg("已把自由生图结果贴入当前卡片，可随时切换图文混搭布局。");
  }, [incomingImage, activeCard, updateCardById]);

  // 预加载当前卡片图片并渲染 Canvas
  useEffect(() => {
    const imgPath = activeCard?.imagePath;
    if (!imgPath) return;
    const url = saiosAssetUrl(imgPath);
    if (imageCacheRef.current.has(url)) return;
    let alive = true;
    void loadImageElement(url)
      .then((img) => {
        if (!alive) return;
        imageCacheRef.current.set(url, img);
        setLoadedImageTick((t) => t + 1);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [activeCard?.imagePath]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activeCard) return;
    const imgUrl = activeCard.imagePath ? saiosAssetUrl(activeCard.imagePath) : null;
    const img = imgUrl ? (imageCacheRef.current.get(imgUrl) ?? null) : null;
    renderSocialCardToCanvas(canvas, {
      card: activeCard,
      themeId: plan.themeId,
      handrawColorId: plan.handrawColorId,
      image: img,
      showSafeZoneGuide: platform === "wechat" && activeCard.kind === "wechat-cover" && showSafeZone,
    });
  }, [activeCard, plan.themeId, plan.handrawColorId, platform, showSafeZone, loadedImageTick]);

  // 轮询 Handraw 插画生图任务
  useEffect(() => {
    if (!genArtJobId || !genArtTargetCardId) return;
    let alive = true;
    const timer = window.setInterval(() => {
      void queryJobsByIds([genArtJobId])
        .then((map) => {
          if (!alive) return;
          const job = map.get(genArtJobId);
          if (!job) return;
          if (job.status === "完成" && job.resultPath) {
            updateCardById(genArtTargetCardId, {
              imagePath: job.resultPath,
              imageJobId: job.id,
              layoutMode:
                activeCard?.id === genArtTargetCardId && activeCard.layoutMode === "text-only"
                  ? "top-image"
                  : undefined,
            });
            setGenArtJobId(null);
            setGenArtTargetCardId(null);
            setGenArtBusy(false);
            setStatusMsg("Handraw 无字手绘插画已生成并自动贴入当前卡片！");
            void onRefreshHistory();
          } else if (job.status === "失败" || job.status === "已取消") {
            setGenArtJobId(null);
            setGenArtTargetCardId(null);
            setGenArtBusy(false);
            setErrorMsg(`手绘插画生成未完成：${job.message || job.status}`);
          }
        })
        .catch(() => {});
    }, 1400);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [genArtJobId, genArtTargetCardId, activeCard, updateCardById, onRefreshHistory]);

  const activeTheme = useMemo(() => getSocialTheme(plan.themeId), [plan.themeId]);
  const accentPair = useMemo(
    () => resolveHandrawAccentColor(plan.handrawColorId, activeTheme),
    [plan.handrawColorId, activeTheme],
  );
  const styleRes = useMemo(() => getStyleResource(plan.handrawStyleId), [plan.handrawStyleId]);
  const layoutRes = useMemo(() => getLayoutResource(plan.handrawLayoutId), [plan.handrawLayoutId]);
  const colorRes = useMemo(() => getColorResource(plan.handrawColorId), [plan.handrawColorId]);

  const handleAiPlan = async () => {
    if (!plan.sourceText.trim() || planningAi) return;
    setPlanningAi(true);
    setErrorMsg("");
    setStatusMsg("正在调用文本模型起 3 个高点击标题并拆成小红书 + 公众号全套…");
    try {
      const { plan: nextPlan, warning } = await planSocialPublishFromLongText(plan.sourceText, {
        themeId: plan.themeId,
        handrawStyleId: plan.handrawStyleId,
        handrawLayoutId: plan.handrawLayoutId,
        handrawColorId: plan.handrawColorId,
      });
      setPlan(nextPlan);
      setSelectedCardId(platform === "xhs" ? nextPlan.xhsCards[0].id : nextPlan.wechatCover.id);
      setExportResult(null);
      setCritiqueState(null);
      if (warning) {
        setErrorMsg(warning);
        setStatusMsg("");
      } else {
        setStatusMsg(
          `AI 拆稿完成：已生成 3 个备选标题、${nextPlan.xhsCards.length} 张小红书套图、公众号封面与带样式正文！`,
        );
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setPlanningAi(false);
    }
  };

  const handleLocalSplit = () => {
    if (!plan.sourceText.trim()) {
      setErrorMsg("请先在上方粘贴一段长文字或想法");
      return;
    }
    const nextPlan = buildLocalSocialPublishPlan(plan.sourceText, {
      themeId: plan.themeId,
      handrawStyleId: plan.handrawStyleId,
      handrawLayoutId: plan.handrawLayoutId,
      handrawColorId: plan.handrawColorId,
    });
    setPlan(nextPlan);
    setSelectedCardId(platform === "xhs" ? nextPlan.xhsCards[0].id : nextPlan.wechatCover.id);
    setErrorMsg("");
    setStatusMsg(`本地规则已秒拆出 ${nextPlan.xhsCards.length} 张小红书卡与公众号发稿包（零费用）。`);
  };

  const handleApplyHandraw = (kind: HandrawKind, id: string) => {
    setPlan((prev) => ({
      ...prev,
      updatedAt: Date.now(),
      handrawStyleId: kind === "style" ? id : prev.handrawStyleId,
      handrawLayoutId: kind === "layout" ? id : prev.handrawLayoutId,
      handrawColorId: kind === "color" ? id : prev.handrawColorId,
    }));
    setStatusMsg(`已锁定 Handraw ${kind === "style" ? "画风" : kind === "layout" ? "图型" : "配色"}：${id}`);
  };

  const handleGenerateHandrawArt = async () => {
    if (!activeCard || genArtBusy) return;
    setGenArtBusy(true);
    setErrorMsg("");
    try {
      const composed = composeHanddrawPrompts({
        themeZh: activeCard.sceneHint || activeCard.title,
        styleId: plan.handrawStyleId,
        layoutId: plan.handrawLayoutId,
        colorId: plan.handrawColorId,
        usage: "illustration",
      });
      const ratio =
        activeCard.kind === "wechat-cover" || activeCard.kind === "wechat-inline"
          ? "16:9"
          : activeCard.layoutMode === "full-bleed"
            ? "3:4"
            : "16:9";
      const res = await saiosRpc<{ ids: string[]; message: string }>("submit_job", {
        payload: {
          prompt: `${composed.promptZh}。严格要求：画面不要出现任何文字、字母、水印或对话框。`,
          negativePrompt: "文字，汉字，英文，水印，签名，模糊，畸形，低画质",
          ratio,
          longEdge: 1024,
          count: 1,
        },
      });
      const jid = res.ids?.[0];
      if (!jid) throw new Error("未拿到生图任务 ID");
      if (activeCard.layoutMode === "text-only") {
        updateCardById(activeCard.id, { layoutMode: "top-image", imageJobId: jid });
      }
      setGenArtJobId(jid);
      setGenArtTargetCardId(activeCard.id);
      setStatusMsg(
        `已提交 Handraw 无字插画生成（${styleRes?.enName || plan.handrawStyleId} · ${
          providerMode === "mock" ? "演练模式" : providerName || "模型路由"
        }），完成后自动贴入本卡…`,
      );
    } catch (e) {
      setGenArtBusy(false);
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const handleUploadLocalImage = async (files: FileList | null) => {
    if (!files || !files[0] || !activeCard) return;
    setUploadingImg(true);
    setErrorMsg("");
    try {
      const file = files[0];
      const inspected = await inspectImageFile(file);
      if (!inspected.ok) throw new Error(inspected.error);
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error(`读取本地图片失败：${file.name}`));
        reader.readAsDataURL(file);
      });
      const savedPath = await saiosRpc<string>("upload_image_base64", {
        dataBase64: dataUrl,
        prefix: "social-card",
      });
      updateCardById(activeCard.id, {
        imagePath: savedPath,
        layoutMode: activeCard.layoutMode === "text-only" ? "top-image" : activeCard.layoutMode,
      });
      setStatusMsg("本地图片已贴入当前卡片！");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setUploadingImg(false);
    }
  };

  const handleVisionCritique = async () => {
    if (!activeCard || critiquing) return;
    setCritiquing(true);
    setErrorMsg("");
    setStatusMsg("正在把当前贴图送给视觉模型（VLM）做发前体检…");
    try {
      const imgUrl = activeCard.imagePath ? saiosAssetUrl(activeCard.imagePath) : null;
      const img = imgUrl ? (imageCacheRef.current.get(imgUrl) ?? null) : null;
      const pngB64 = await renderSocialCardToPngBase64({
        card: activeCard,
        themeId: plan.themeId,
        handrawColorId: plan.handrawColorId,
        image: img,
      });
      const savedPath = await saiosRpc<string>("save_export_file", {
        filename: `vlm-check-${activeCard.id}.png`,
        bytesBase64: pngB64,
      });
      const platformGoal =
        activeCard.kind === "wechat-cover"
          ? `微信公众号头条封面（900×383）：检查标题「${activeCard.title}」是否清晰居中在 383×383 安全区、对比度是否足够、有无文字截断`
          : `小红书 3:4 信息卡片（1080×1440）：检查标题「${activeCard.title}」在手机双列瀑布流是否一眼抓人、字号留白是否舒适、图文层次是否清楚`;
      const { critique, error } = await critiqueGeneratedImage({
        imagePath: savedPath,
        goal: platformGoal,
        briefNotes: `排版主题：${activeTheme.name}；布局：${LAYOUT_LABELS[activeCard.layoutMode]}`,
      });
      if (!critique) {
        setErrorMsg(error || "视觉自检未返回结果，请检查模型中心是否配置了支持图像输入的模型。");
        setStatusMsg("");
      } else {
        const multi = evaluateVisionCritique(critique, true);
        setCritiqueState({ cardId: activeCard.id, report: critique, multi });
        setStatusMsg(`视觉体检完成（${critique.score} 分，模型 ${critique.model}），仅提供建议不自动扣费。`);
      }
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setCritiquing(false);
    }
  };

  const handleSendCardToDesignStudio = async () => {
    if (!activeCard) return;
    try {
      if (activeCard.imagePath) {
        onOpenDesignStudio(activeCard.imagePath, activeCard.title || "图文卡片");
        return;
      }
      const pngB64 = await renderSocialCardToPngBase64({
        card: activeCard,
        themeId: plan.themeId,
        handrawColorId: plan.handrawColorId,
        image: null,
      });
      const savedPath = await saiosRpc<string>("save_export_file", {
        filename: `studio-${activeCard.id}.png`,
        bytesBase64: pngB64,
      });
      onOpenDesignStudio(savedPath, activeCard.title || "图文卡片");
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportFullBundle = async () => {
    if (exporting) return;
    setExporting(true);
    setErrorMsg("");
    setStatusMsg("正在批量渲染全部小红书 + 公众号高清贴图与文案包…");
    try {
      const allCards: Array<{ card: SocialCardItem; filename: string }> = [
        ...plan.xhsCards.map((c, idx) => ({
          card: c,
          filename: idx === 0 ? "xhs_00_封面_1080x1440.png" : `xhs_${String(idx).padStart(2, "0")}_卡片_1080x1440.png`,
        })),
        { card: plan.wechatCover, filename: "wechat_00_头条封面_900x383.png" },
        ...plan.wechatInlineCards.map((c, idx) => ({
          card: c,
          filename: `wechat_${String(idx + 1).padStart(2, "0")}_正文配图_1280x720.png`,
        })),
      ];

      const items: Array<{ filename: string; bytesBase64: string }> = [];
      for (const entry of allCards) {
        let img: HTMLImageElement | null = null;
        if (entry.card.imagePath) {
          const url = saiosAssetUrl(entry.card.imagePath);
          img =
            imageCacheRef.current.get(url) ??
            (await loadImageElement(url).catch(() => null));
          if (img) imageCacheRef.current.set(url, img);
        }
        const pngB64 = await renderSocialCardToPngBase64({
          card: entry.card,
          themeId: plan.themeId,
          handrawColorId: plan.handrawColorId,
          image: img,
        });
        items.push({ filename: entry.filename, bytesBase64: pngB64 });
      }

      items.push({
        filename: "小红书发稿文案.txt",
        bytesBase64: textToBase64Utf8(formatXhsCopyText(plan)),
      });
      items.push({
        filename: "微信公众号文章.md",
        bytesBase64: textToBase64Utf8(formatWechatMarkdown(plan)),
      });

      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const folderName = `${(plan.xhsTitle || "图文发稿").slice(0, 18)}-${stamp}`;
      const res = await saiosRpc<{ dir: string; files: string[] }>("save_export_bundle", {
        folderName,
        items,
      });
      setExportResult(res);
      setStatusMsg(`已导出整套发稿包（共 ${res.files.length} 个文件）→ ${res.dir}`);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };

  const copyPlain = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFlag(label);
      setStatusMsg(`已复制「${label}」，直接去平台粘贴即可！`);
      window.setTimeout(() => setCopiedFlag(""), 2200);
    } catch {
      setErrorMsg("剪贴板写入失败，请手动全选复制。");
    }
  };

  const copyWechatRichHtml = async () => {
    const html = renderWechatInlineHtml(plan.wechatBodyMd, accentPair.accent);
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plan.wechatBodyMd], { type: "text/plain" }),
          }),
        ]);
      } else {
        await navigator.clipboard.writeText(html);
      }
      setCopiedFlag("wechat-html");
      setStatusMsg("已复制公众号带样式富文本，在微信公众平台编辑器里按 Ctrl+V 直接生效！");
      window.setTimeout(() => setCopiedFlag(""), 2400);
    } catch {
      await copyPlain("公众号 Markdown", plan.wechatBodyMd);
    }
  };

  const addXhsCard = () => {
    const idx = plan.xhsCards.length;
    const newId = `xhs-card-${Date.now()}`;
    const card: SocialCardItem = {
      id: newId,
      kind: "xhs-card",
      badge: `PART ${String(idx).padStart(2, "0")}`,
      title: `新增第 ${idx} 页要点`,
      subtitle: "",
      bullets: ["写下这一页的核心方法或案例", "保持每条 1-2 行，手机阅读更轻松"],
      highlight: "一句话总结这一页的价值",
      footer: `${String(idx + 1).padStart(2, "0")} / ${String(idx + 1).padStart(2, "0")}`,
      layoutMode: "text-only",
      sceneHint: "极简手绘主题插图，留白干净、不含文字",
      imagePath: null,
    };
    setPlan((prev) => ({ ...prev, xhsCards: [...prev.xhsCards, card], updatedAt: Date.now() }));
    setSelectedCardId(newId);
  };

  const removeActiveCard = () => {
    if (!activeCard || activeCard.kind === "xhs-cover" || activeCard.kind === "wechat-cover") return;
    setPlan((prev) => ({
      ...prev,
      xhsCards: prev.xhsCards.filter((c) => c.id !== activeCard.id),
      wechatInlineCards: prev.wechatInlineCards.filter((c) => c.id !== activeCard.id),
      updatedAt: Date.now(),
    }));
  };

  const activeDims = activeCard ? getSocialCardDimensions(activeCard.kind) : null;
  const wechatPreviewHtml = useMemo(
    () => renderWechatInlineHtml(plan.wechatBodyMd, accentPair.accent),
    [plan.wechatBodyMd, accentPair.accent],
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {(statusMsg || errorMsg) && (
        <div
          role={errorMsg ? "alert" : "status"}
          className="saios-subcard"
          style={{
            padding: "8px 12px",
            fontSize: 12,
            borderColor: errorMsg ? "rgb(255 91 121 / 55%)" : "rgb(56 189 248 / 45%)",
            color: errorMsg ? "#ffd1dc" : "#bae6fd",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span>{errorMsg ? `⚠ ${errorMsg}` : `✓ ${statusMsg}`}</span>
          <button
            type="button"
            className="saios-btn-ghost is-sm"
            onClick={() => {
              setErrorMsg("");
              setStatusMsg("");
            }}
          >
            关闭
          </button>
        </div>
      )}

      {/* 三栏极简发稿工作台：左(长文+Handraw风格) · 中(套图预览+插画/视觉体检) · 右(标题正文+一键发稿包) */}
      <div
        className="saios-cols-3"
        style={{ gridTemplateColumns: "300px minmax(0, 1fr) 330px", alignItems: "start", gap: 12 }}
      >
        {/* 左栏：第 1 步 · 粘贴长文字 + 选排版主题 + 锁 Handraw 408 风格 */}
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title" style={{ fontSize: 14 }}>
              ① 贴一段长文字
            </h2>
            <span className="saios-pill">
              {plan.planOrigin === "ai" ? "AI 已拆稿" : "本地初稿"}
            </span>
          </div>

          <textarea
            aria-label="原始长文字或笔记内容"
            value={plan.sourceText}
            onChange={(e) => setPlan((prev) => ({ ...prev, sourceText: e.target.value }))}
            placeholder="想到啥贴啥：零散想法、Obsidian 笔记、复盘草稿都行。点下面按钮自动起 3 个标题并拆成整套贴图…"
            rows={7}
            className="saios-textarea"
            style={{ fontSize: 12.5, lineHeight: 1.55 }}
          />

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <button
              type="button"
              disabled={planningAi}
              onClick={() => void handleAiPlan()}
              className="saios-btn-primary"
              style={{ justifyContent: "center" }}
            >
              <Sparkles size={14} />
              {planningAi ? "AI 正在起标题与拆图…" : "AI 一键起标题 + 拆成双平台套图"}
            </button>
            <button
              type="button"
              onClick={handleLocalSplit}
              className="saios-btn-ghost is-sm"
              style={{ justifyContent: "center" }}
            >
              <Wand2 size={12} /> 不走模型，本地规则秒拆（零费用）
            </button>
          </div>

          {/* 清晰排版主题 */}
          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10 }}>
            <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 6 }}>
              卡片排版底色（汉字 100% 清晰）
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {SOCIAL_CARD_THEMES.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setPlan((prev) => ({ ...prev, themeId: t.id }))}
                  className={plan.themeId === t.id ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                  style={{ justifyContent: "flex-start", gap: 6, fontSize: 11.5 }}
                >
                  <span
                    style={{
                      width: 11,
                      height: 11,
                      borderRadius: 99,
                      background: t.bg,
                      border: `2px solid ${t.accent}`,
                      flexShrink: 0,
                    }}
                  />
                  {t.name}
                </button>
              ))}
            </div>
          </div>

          {/* Handraw 408+ 手绘风格锁定 */}
          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ fontSize: 11.5, fontWeight: 700 }}>Handraw 手绘风格（408 画风）</span>
              <button
                type="button"
                className="saios-btn-primary is-sm"
                onClick={() => setHandrawOpen(true)}
              >
                <Palette size={12} /> 逛风格墙
              </button>
            </div>
            <div
              className="saios-subcard"
              style={{ padding: "8px 10px", fontSize: 11.5, display: "flex", gap: 8, alignItems: "center" }}
            >
              {styleRes?.image && (
                <img
                  src={handrawImageSrc(styleRes.image)}
                  alt={styleRes.enName}
                  style={{ width: 46, height: 46, borderRadius: 6, objectFit: "cover", flexShrink: 0 }}
                />
              )}
              <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <strong style={{ fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {styleRes ? `${styleRes.id} · ${styleRes.reference || styleRes.enName}` : "未选画风"}
                </strong>
                <span style={{ color: "var(--saios-muted)", fontSize: 11 }}>
                  图型：{layoutRes ? `${layoutRes.id} ${layoutRes.zhName}` : "自由构图"}
                </span>
                <span style={{ color: "var(--saios-muted)", fontSize: 11 }}>
                  配色：{colorRes ? `${colorRes.id} ${colorRes.zhName}` : "随主题"}
                </span>
              </div>
            </div>
            <div style={{ fontSize: 10.5, color: "var(--saios-muted)", lineHeight: 1.4 }}>
              AI 生插画时只画无字 Handraw 画面，汉字全由本地高清叠印；来源 yang0/handraw-style（MIT，{HANDRAW_RESOURCE_VERSION}）。
            </div>
          </div>
        </section>

        {/* 中栏：第 2 步 · 平台切换 + 套图高清预览 + 混搭插画与视觉体检 */}
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head" style={{ flexWrap: "wrap", gap: 8 }}>
            <div style={{ display: "flex", gap: 6 }} role="tablist" aria-label="目标发稿平台">
              <button
                type="button"
                role="tab"
                aria-selected={platform === "xhs"}
                className={platform === "xhs" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                onClick={() => setPlatform("xhs")}
              >
                小红书 3:4 套图（{plan.xhsCards.length} 张）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={platform === "wechat"}
                className={platform === "wechat" ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                onClick={() => setPlatform("wechat")}
              >
                微信公众号（封面 + {plan.wechatInlineCards.length} 贴图）
              </button>
            </div>
            {activeDims && <span className="saios-pill">{activeDims.label}</span>}
          </div>

          {/* 卡片切换条 */}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {currentCardList.map((c, idx) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedCardId(c.id)}
                className={activeCard?.id === c.id ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                style={{ fontSize: 11.5 }}
              >
                {c.kind === "xhs-cover"
                  ? "封面"
                  : c.kind === "wechat-cover"
                    ? "头条封面"
                    : `图 ${idx}`}
                {c.imagePath ? " 🖼" : ""}
              </button>
            ))}
            {platform === "xhs" && (
              <button type="button" className="saios-btn-ghost is-sm" onClick={addXhsCard}>
                <Plus size={12} /> 加一页
              </button>
            )}
            {activeCard && activeCard.kind !== "xhs-cover" && activeCard.kind !== "wechat-cover" && (
              <button
                type="button"
                className="saios-btn-ghost is-sm is-danger"
                onClick={removeActiveCard}
                title="删除当前卡片"
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>

          {/* 高清实时 Canvas 预览 */}
          <div
            style={{
              background: "rgba(4, 9, 20, 0.55)",
              borderRadius: 12,
              padding: 12,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 8,
            }}
          >
            <canvas
              ref={canvasRef}
              style={{
                maxWidth: "100%",
                maxHeight: platform === "xhs" ? 450 : 280,
                width: "auto",
                height: "auto",
                borderRadius: 10,
                boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
              }}
            />

            {/* 布局混搭切换 + 安全区 */}
            {activeCard && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center", alignItems: "center" }}>
                {(Object.keys(LAYOUT_LABELS) as SocialCardLayoutMode[]).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateCardById(activeCard.id, { layoutMode: mode })}
                    className={activeCard.layoutMode === mode ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                    style={{ fontSize: 11 }}
                  >
                    {LAYOUT_LABELS[mode]}
                  </button>
                ))}
                {activeCard.kind === "wechat-cover" && (
                  <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--saios-muted)", marginLeft: 6 }}>
                    <input
                      type="checkbox"
                      checked={showSafeZone}
                      onChange={(e) => setShowSafeZone(e.target.checked)}
                    />
                    显示 383×383 转发安全区
                  </label>
                )}
              </div>
            )}
          </div>

          {/* 视觉能力直达区：Handraw 生插画 / 选图 / VLM 视觉体检 / 进画布 */}
          {activeCard && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              <button
                type="button"
                disabled={genArtBusy}
                onClick={() => void handleGenerateHandrawArt()}
                className="saios-btn-primary is-sm"
              >
                <Sparkles size={12} />
                {genArtBusy ? "Handraw 插画生成中…" : "按 Handraw 风格生本卡插画"}
              </button>
              <button
                type="button"
                disabled={uploadingImg}
                onClick={() => fileInputRef.current?.click()}
                className="saios-btn-ghost is-sm"
              >
                <ImagePlus size={12} /> {uploadingImg ? "上传中…" : "贴本地图"}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => {
                  void handleUploadLocalImage(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                onClick={() => setHistoryPickerOpen((v) => !v)}
              >
                <Eye size={12} /> 从生图历史选图（{history.length}）
              </button>
              {activeCard.imagePath && (
                <button
                  type="button"
                  className="saios-btn-ghost is-sm is-danger"
                  onClick={() => updateCardById(activeCard.id, { imagePath: null, layoutMode: "text-only" })}
                >
                  移除插图
                </button>
              )}
              <button
                type="button"
                disabled={critiquing}
                onClick={() => void handleVisionCritique()}
                className="saios-btn-ghost is-sm"
              >
                <ShieldCheck size={12} /> {critiquing ? "VLM 审图中…" : "视觉体检 (VLM)"}
              </button>
              <button
                type="button"
                onClick={() => void handleSendCardToDesignStudio()}
                className="saios-btn-ghost is-sm"
              >
                <Layers size={12} /> 进设计画布
              </button>
            </div>
          )}

          {/* 历史图库快选抽屉 */}
          {historyPickerOpen && activeCard && (
            <div className="saios-subcard" style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                <span>点击任意历史作品贴入当前卡片：</span>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => setHistoryPickerOpen(false)}>
                  收起
                </button>
              </div>
              <div style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 4 }}>
                {history.slice(0, 18).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      updateCardById(activeCard.id, {
                        imagePath: item.assetPath,
                        layoutMode: activeCard.layoutMode === "text-only" ? "top-image" : activeCard.layoutMode,
                      });
                      setHistoryPickerOpen(false);
                      setStatusMsg("已从历史图库贴入图片。");
                    }}
                    style={{
                      width: 68,
                      height: 68,
                      borderRadius: 6,
                      overflow: "hidden",
                      border: "1px solid var(--saios-line)",
                      padding: 0,
                      flexShrink: 0,
                      cursor: "pointer",
                    }}
                  >
                    <img
                      src={saiosAssetUrl(item.assetPath)}
                      alt={item.prompt}
                      style={{ width: "100%", height: "100%", objectFit: "cover" }}
                    />
                  </button>
                ))}
                {history.length === 0 && (
                  <span style={{ fontSize: 11.5, color: "var(--saios-muted)" }}>
                    暂无生图历史，可先点「按 Handraw 风格生本卡插画」或上传本地图片。
                  </span>
                )}
              </div>
            </div>
          )}

          {/* VLM 视觉体检报告（只给建议，不自动扣费） */}
          {critiqueState && critiqueState.cardId === activeCard?.id && (
            <div
              className="saios-subcard"
              style={{
                padding: "8px 10px",
                fontSize: 11.5,
                borderColor: critiqueState.report.passed ? "rgb(34 197 94 / 45%)" : "rgb(251 191 36 / 55%)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <strong>
                  👁 VLM 视觉体检：{critiqueState.report.score} 分（
                  {critiqueState.report.passed ? "可读性与构图良好" : "建议微调"}）
                </strong>
                <button type="button" className="saios-btn-ghost is-sm" onClick={() => setCritiqueState(null)}>
                  <X size={12} />
                </button>
              </div>
              {critiqueState.report.issues.length > 0 && (
                <ul style={{ margin: "2px 0 0 16px", padding: 0, color: "#fde68a" }}>
                  {critiqueState.report.issues.map((issue, i) => (
                    <li key={i}>{issue}</li>
                  ))}
                </ul>
              )}
              <div style={{ color: "var(--saios-muted)" }}>
                优化方向：{critiqueState.multi.repairStrategy}
              </div>
              {critiqueState.report.fixPrompt && activeCard && (
                <div>
                  <button
                    type="button"
                    className="saios-btn-ghost is-sm"
                    onClick={() => {
                      updateCardById(activeCard.id, { sceneHint: critiqueState.report.fixPrompt || activeCard.sceneHint });
                      setStatusMsg("已把 VLM 修正建议写入本卡插画描述，确认后可重新生成插画。");
                    }}
                  >
                    采纳建议到插画描述（不自动扣费）
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 当前卡片文字快编 */}
          {activeCard && (
            <details open style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 8 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, fontWeight: 700, marginBottom: 8 }}>
                微调当前卡片文字与插画描述
              </summary>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                <input
                  aria-label="卡片角标"
                  className="saios-input"
                  value={activeCard.badge}
                  onChange={(e) => updateCardById(activeCard.id, { badge: e.target.value })}
                  placeholder="角标，如 PART 01"
                />
                <input
                  aria-label="卡片页脚"
                  className="saios-input"
                  value={activeCard.footer}
                  onChange={(e) => updateCardById(activeCard.id, { footer: e.target.value })}
                  placeholder="右下角页码/引导"
                />
                <input
                  aria-label="卡片标题"
                  className="saios-input"
                  style={{ gridColumn: "1 / -1", fontWeight: 700 }}
                  value={activeCard.title}
                  onChange={(e) => updateCardById(activeCard.id, { title: e.target.value })}
                  placeholder="本卡主标题"
                />
                <input
                  aria-label="卡片副标题"
                  className="saios-input"
                  style={{ gridColumn: "1 / -1" }}
                  value={activeCard.subtitle}
                  onChange={(e) => updateCardById(activeCard.id, { subtitle: e.target.value })}
                  placeholder="副标题（可选）"
                />
                {activeCard.kind !== "wechat-cover" && (
                  <textarea
                    aria-label="卡片要点（每行一条）"
                    className="saios-textarea"
                    style={{ gridColumn: "1 / -1", fontSize: 12 }}
                    rows={3}
                    value={activeCard.bullets.join("\n")}
                    onChange={(e) =>
                      updateCardById(activeCard.id, {
                        bullets: e.target.value
                          .split("\n")
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                    placeholder="每行一条核心要点"
                  />
                )}
                <input
                  aria-label="底部金句高亮"
                  className="saios-input"
                  style={{ gridColumn: "1 / -1" }}
                  value={activeCard.highlight}
                  onChange={(e) => updateCardById(activeCard.id, { highlight: e.target.value })}
                  placeholder="底部高亮金句 / 避坑提醒（可选）"
                />
                <input
                  aria-label="Handraw 无字插画描述"
                  className="saios-input"
                  style={{ gridColumn: "1 / -1", fontSize: 11.5 }}
                  value={activeCard.sceneHint}
                  onChange={(e) => updateCardById(activeCard.id, { sceneHint: e.target.value })}
                  placeholder="给 Handraw 生图用的无字画面描述"
                />
              </div>
            </details>
          )}
        </section>

        {/* 右栏：第 3 步 · 平台标题/描述 + 公众号排版 + 一键导出整套发稿文件夹 */}
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title" style={{ fontSize: 14 }}>
              ③ 填标题正文 & 一键发稿
            </h2>
          </div>

          {platform === "xhs" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 4 }}>
                  点击切换 3 个高点击备选标题
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  {plan.xhsTitleOptions.map((opt, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setPlan((prev) => ({ ...prev, xhsTitle: opt.text }))}
                      className={plan.xhsTitle === opt.text ? "saios-btn-primary is-sm" : "saios-btn-ghost is-sm"}
                      style={{ justifyContent: "flex-start", textAlign: "left", fontSize: 11.5, height: "auto", padding: "5px 8px" }}
                    >
                      <span style={{ opacity: 0.85, flexShrink: 0 }}>[{opt.angle}]</span>
                      <span>{opt.text}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                  <strong>小红书标题</strong>
                  <span style={{ color: plan.xhsTitle.length > 20 ? "#fb7185" : "var(--saios-muted)" }}>
                    {plan.xhsTitle.length}/20 字
                  </span>
                </div>
                <input
                  aria-label="小红书标题"
                  className="saios-input"
                  value={plan.xhsTitle}
                  onChange={(e) => setPlan((prev) => ({ ...prev, xhsTitle: e.target.value }))}
                />
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 3 }}>小红书正文描述</div>
                <textarea
                  aria-label="小红书正文描述"
                  className="saios-textarea"
                  rows={6}
                  style={{ fontSize: 12, lineHeight: 1.5 }}
                  value={plan.xhsCaption}
                  onChange={(e) => setPlan((prev) => ({ ...prev, xhsCaption: e.target.value }))}
                />
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 3 }}>话题标签（空格分隔）</div>
                <input
                  aria-label="小红书话题标签"
                  className="saios-input"
                  style={{ fontSize: 11.5 }}
                  value={plan.xhsTags.map((t) => `#${t}`).join(" ")}
                  onChange={(e) =>
                    setPlan((prev) => ({
                      ...prev,
                      xhsTags: e.target.value
                        .split(/\s+/)
                        .map((s) => s.replace(/^#+/, "").trim())
                        .filter(Boolean),
                    }))
                  }
                />
              </div>

              <button
                type="button"
                className="saios-btn-primary"
                style={{ justifyContent: "center" }}
                onClick={() => void copyPlain("小红书标题+正文+标签", formatXhsCopyText(plan))}
              >
                {copiedFlag === "小红书标题+正文+标签" ? <Check size={14} /> : <Copy size={14} />}
                一键复制小红书（标题 + 正文 + 标签）
              </button>
              <a
                href="https://creator.xiaohongshu.com/publish/publish"
                target="_blank"
                rel="noreferrer"
                className="saios-btn-ghost is-sm"
                style={{ justifyContent: "center", textDecoration: "none" }}
              >
                <ExternalLink size={12} /> 打开小红书创作平台去粘贴发布
              </a>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                  <strong>公众号标题</strong>
                  <span style={{ color: plan.wechatTitle.length > 32 ? "#fb7185" : "var(--saios-muted)" }}>
                    {plan.wechatTitle.length}/32 字
                  </span>
                </div>
                <input
                  aria-label="公众号标题"
                  className="saios-input"
                  value={plan.wechatTitle}
                  onChange={(e) => setPlan((prev) => ({ ...prev, wechatTitle: e.target.value }))}
                />
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 3 }}>
                  <strong>公众号摘要（填进发稿页摘要框）</strong>
                  <span style={{ color: plan.wechatDigest.length > 120 ? "#fb7185" : "var(--saios-muted)" }}>
                    {plan.wechatDigest.length}/120 字
                  </span>
                </div>
                <textarea
                  aria-label="公众号摘要"
                  className="saios-textarea"
                  rows={2}
                  style={{ fontSize: 12 }}
                  value={plan.wechatDigest}
                  onChange={(e) => setPlan((prev) => ({ ...prev, wechatDigest: e.target.value }))}
                />
              </div>

              <div>
                <div style={{ fontSize: 11.5, fontWeight: 700, marginBottom: 3 }}>公众号正文（Markdown）</div>
                <textarea
                  aria-label="公众号正文 Markdown"
                  className="saios-textarea"
                  rows={5}
                  style={{ fontSize: 11.5 }}
                  value={plan.wechatBodyMd}
                  onChange={(e) => setPlan((prev) => ({ ...prev, wechatBodyMd: e.target.value }))}
                />
              </div>

              <div
                style={{
                  background: "#ffffff",
                  color: "#1f2937",
                  borderRadius: 8,
                  padding: "10px 12px",
                  maxHeight: 170,
                  overflowY: "auto",
                  border: "1px solid var(--saios-line)",
                }}
              >
                <div style={{ fontSize: 10.5, color: "#6b7280", marginBottom: 6 }}>
                  公众号后台粘贴实时效果预览：
                </div>
                <div dangerouslySetInnerHTML={{ __html: wechatPreviewHtml }} />
              </div>

              <button
                type="button"
                className="saios-btn-primary"
                style={{ justifyContent: "center" }}
                onClick={() => void copyWechatRichHtml()}
              >
                {copiedFlag === "wechat-html" ? <Check size={14} /> : <Copy size={14} />}
                一键复制公众号带样式正文（Ctrl+V 直贴）
              </button>
              <button
                type="button"
                className="saios-btn-ghost is-sm"
                style={{ justifyContent: "center" }}
                onClick={() =>
                  void copyPlain("公众号标题+摘要", `标题：${plan.wechatTitle}\n摘要：${plan.wechatDigest}`)
                }
              >
                <Copy size={12} /> 复制标题与摘要
              </button>
              <a
                href="https://mp.weixin.qq.com/"
                target="_blank"
                rel="noreferrer"
                className="saios-btn-ghost is-sm"
                style={{ justifyContent: "center", textDecoration: "none" }}
              >
                <ExternalLink size={12} /> 打开微信公众平台去粘贴发布
              </a>
            </div>
          )}

          {/* 公共终极出口：一键导出整套双平台发稿文件夹 */}
          <div style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportFullBundle()}
              className="saios-btn-primary"
              style={{ justifyContent: "center", background: "linear-gradient(135deg, #2563eb, #0ea5e9)" }}
            >
              <Package size={14} />
              {exporting ? "正在渲染全部高清 PNG…" : "一键导出整套发稿文件夹（双平台全图+文案）"}
            </button>
            {exportResult && (
              <div className="saios-subcard" style={{ padding: "8px 10px", fontSize: 11.5, display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ color: "#86efac", fontWeight: 700 }}>
                  ✓ 已生成 {exportResult.files.length} 个文件
                </div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)", wordBreak: "break-all" }}>
                  {exportResult.dir}
                </div>
                <button
                  type="button"
                  className="saios-btn-ghost is-sm"
                  onClick={() => void saiosRpc("open_path", { path: exportResult.dir }).catch(() => {})}
                >
                  <FolderOpen size={12} /> 打开导出文件夹（直接拖图去上传）
                </button>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Handraw 408+ 风格/图型/配色样图墙弹窗 */}
      {handrawOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Handraw 手绘风格墙"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            background: "rgba(3, 8, 22, 0.78)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
          }}
          onClick={() => setHandrawOpen(false)}
        >
          <div
            className="saios-panel"
            style={{
              width: "min(920px, 94vw)",
              maxHeight: "86vh",
              overflowY: "auto",
              gap: 10,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="saios-panel-head">
              <div>
                <h3 className="saios-panel-title" style={{ fontSize: 15 }}>
                  Handraw 手绘风格墙（408 画风 · 170 图型 · 42 配色）
                </h3>
                <p className="saios-page-subtitle">
                  点击任意样图即锁定到当前发稿套图；配色会实时点亮卡片主题色
                </p>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <button
                  type="button"
                  className="saios-btn-ghost is-sm"
                  onClick={() => handleApplyHandraw("color", NATURAL_COLOR_ID)}
                >
                  重置配色
                </button>
                <button type="button" className="saios-btn-primary is-sm" onClick={() => setHandrawOpen(false)}>
                  完成选择
                </button>
              </div>
            </div>
            <HandrawResourceBrowser onApply={handleApplyHandraw} />
          </div>
        </div>
      )}
    </div>
  );
}
