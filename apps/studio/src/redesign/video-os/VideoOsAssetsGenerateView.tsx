/**
 * AI Video OS 「资产库」（#assets）&「镜头生成」（#generate）共用视图：
 * - 资产库：真实接入 `pickNleMediaFiles` + `importNleMediaFile` 本地入库、`creativeRuntime.collections.list()` 角色/风格卡同步，支持分类筛选、卡/表视图、资产检视与一键入轨；
 * - 镜头生成：真实接入 `chatComplete` 摄影提示词扩写 + `generateShotImageViaJobs` 队列出图 -> 入库/挂载时间线并配置运镜（视频模式时清晰标注本地由 AI 关键帧+动态运镜入轨）。
 */
import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";
import {
  Check,
  Film,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  LoaderCircle,
  Music2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  Wand2,
} from "lucide-react";
import { chatComplete } from "../../lib/api-chat";
import {
  creativeRuntime,
  type AssetCollectionRecord,
} from "../../runtime/contracts/creative-runtime";
import { saiosAssetUrl } from "../../saios/saios-api";
import { importNleMediaFile, pickNleMediaFiles } from "../nle/nle-api";
import { generateShotImageViaJobs } from "../nle/nle-auto-producer";
import {
  appendAssetToState,
  ensureVideoOsMeta,
  formatNleTimecode,
  makeNleId,
  recommendedFitForAsset,
} from "../nle/nle-engine";
import {
  NLE_MOTION_PRESETS,
  type NleMediaAsset,
  type NleMotionPreset,
  type VideoOsGenVariant,
} from "../nle/nle-types";
import { TACTILE_SPRING } from "../utils/tactile-motion";
import type { VideoOsViewContext } from "./video-os-types";

interface Props {
  ctx: VideoOsViewContext;
  viewMode: "assets" | "generate";
}

const ASSET_CATS = ["全部", "视频", "图像", "音频", "AI生成", "角色与风格集"] as const;
const GEN_MODES = ["文生图", "文生视频", "图生视频", "图生图"] as const;
const GEN_STYLES = [
  "电影质感",
  "现代纪实",
  "赛博霓虹",
  "东方美学",
  "极简高定",
] as const;

export function VideoOsAssetsGenerateView({ ctx, viewMode }: Props) {
  const { state, shotIndex } = ctx;
  const meta = ensureVideoOsMeta(state);

  // --- 资产库状态 ---
  const [cat, setCat] = useState<(typeof ASSET_CATS)[number]>("全部");
  const [layoutMode, setLayoutMode] = useState<"card" | "table">("card");
  const [query, setQuery] = useState("");
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(
    state.assets[0]?.id ?? null,
  );
  const [importing, setImporting] = useState(false);
  const [collections, setCollections] = useState<AssetCollectionRecord[]>([]);

  // --- 生成器状态 ---
  const [genMode, setGenMode] = useState<(typeof GEN_MODES)[number]>("文生图");
  const [genStyle, setGenStyle] = useState<(typeof GEN_STYLES)[number]>("电影质感");
  const [genPrompt, setGenPrompt] = useState(
    state.videoTrack[shotIndex]?.styleNote ||
      meta.scenes[ctx.sceneIndex]?.scriptText?.slice(0, 120) ||
      "清晨柔光下的电影感城市街角与主人公背影，35mm 定焦镜头，自然皮肤质感，无文字水印",
  );
  const [genFraming, setGenFraming] = useState("中景");
  const [genLens, setGenLens] = useState("35mm");
  const [genMotion, setGenMotion] = useState<NleMotionPreset>("zoom_in");
  const [genDuration, setGenDuration] = useState(4);
  const [expandingPrompt, setExpandingPrompt] = useState(false);
  const [generating, setGenerating] = useState(false);

  const loadCollections = async () => {
    try {
      const list = await creativeRuntime.collections.list();
      setCollections(list);
    } catch {
      setCollections([]);
    }
  };

  useEffect(() => {
    void loadCollections();
  }, []);

  const filteredAssets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return state.assets.filter((a) => {
      if (cat === "视频" && a.mediaType !== "video") return false;
      if (cat === "图像" && a.mediaType !== "image") return false;
      if (cat === "音频" && a.mediaType !== "audio") return false;
      if (cat === "AI生成" && !meta.generated.some((g) => g.sourcePath === a.sourcePath)) {
        return false;
      }
      if (q && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [cat, meta.generated, query, state.assets]);

  const selectedAsset: NleMediaAsset | null =
    state.assets.find((a) => a.id === selectedAssetId) ?? filteredAssets[0] ?? null;

  const handleImportFiles = async (kind: "all" | "video" | "image" | "audio") => {
    setImporting(true);
    try {
      const paths = await pickNleMediaFiles(kind);
      if (paths.length === 0) return;
      const imported: NleMediaAsset[] = [];
      for (const p of paths) {
        imported.push(await importNleMediaFile(p));
      }
      ctx.onCommitState((prev) => {
        let next = prev;
        for (const a of imported) {
          const exists = next.assets.some((x) => x.sourcePath === a.sourcePath);
          next = exists ? next : { ...next, assets: [...next.assets, a] };
        }
        return next;
      }, `导入 ${imported.length} 份本地素材`);
      if (imported[0]) setSelectedAssetId(imported[0].id);
      ctx.onNotify(`已导入 ${imported.length} 份本地素材到项目资产库`);
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  const handleAddAssetToTimeline = (asset: NleMediaAsset) => {
    ctx.onCommitState(
      (prev) => appendAssetToState(prev, asset),
      `将「${asset.name}」排入时间线`,
    );
    ctx.onNotify(`已将「${asset.name}」加入多轨时间线`);
  };

  const handleDeleteAsset = (assetId: string) => {
    ctx.onCommitState(
      (prev) => ({
        ...prev,
        assets: prev.assets.filter((a) => a.id !== assetId),
      }),
      "从资产库移除素材",
    );
    if (selectedAssetId === assetId) setSelectedAssetId(null);
  };

  const handleAiExpandPrompt = async () => {
    if (!genPrompt.trim() || expandingPrompt) return;
    setExpandingPrompt(true);
    try {
      const res = await chatComplete(
        `请把以下分镜描述改写为可直接用于电影级 AI 出图的英文提示词（80词以内），包含景别(${genFraming})、焦段(${genLens})、光线质感与「${genStyle}」氛围，末尾附加 no text, no watermark，只输出英文提示词本身：
描述：${genPrompt}`,
        "你是电影摄影指导兼视觉提示词专家。",
        { tier: "balanced", temperature: 0.45 },
      );
      if (res?.text?.trim()) {
        setGenPrompt(res.text.trim());
        ctx.onNotify("已完成摄影提示词扩写");
      }
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setExpandingPrompt(false);
    }
  };

  const handleRunGenerate = async () => {
    if (!genPrompt.trim() || generating) return;
    setGenerating(true);
    try {
      const fullPrompt = `${genStyle}, ${genFraming}, ${genLens} lens, ${genPrompt.trim()}, no text, no watermark`;
      const result = await generateShotImageViaJobs(fullPrompt, state.ratio);
      if (!result.ok || !result.path) {
        ctx.onError(result.error || "生成任务未返回文件路径");
        return;
      }
      const imported = await importNleMediaFile(result.path);
      const variant: VideoOsGenVariant = {
        id: makeNleId("gen"),
        name: `${genFraming}·${genStyle}`,
        sourcePath: imported.sourcePath,
        kind: genMode.includes("视频") ? "视频" : "图像",
        mode: genMode,
        prompt: genPrompt.trim(),
        duration: genDuration,
      };
      ctx.onCommitState((prev) => {
        const curMeta = ensureVideoOsMeta(prev);
        const withAsset = prev.assets.some((x) => x.sourcePath === imported.sourcePath)
          ? prev
          : { ...prev, assets: [imported, ...prev.assets] };
        return {
          ...withAsset,
          videoOsMeta: {
            ...curMeta,
            generated: [variant, ...curMeta.generated].slice(0, 24),
          },
        };
      }, `AI 生成分镜「${variant.name}」`);
      ctx.onNotify("镜头已生成并保存到资产与版本变体中");
    } catch (err) {
      ctx.onError(err instanceof Error ? err.message : String(err));
    } finally {
      setGenerating(false);
    }
  };

  const attachVariantToTimeline = (variant: VideoOsGenVariant) => {
    ctx.onCommitState((prev) => {
      const targetClipId = makeNleId("vclip");
      const asset = prev.assets.find((a) => a.sourcePath === variant.sourcePath);
      const newClip = {
        id: targetClipId,
        assetId: asset?.id ?? makeNleId("asset"),
        sourcePath: variant.sourcePath,
        mediaType: "image" as const,
        label: variant.name,
        sourceStart: 0,
        sourceEnd: Math.max(1.5, variant.duration),
        sourceDuration: Math.max(1.5, variant.duration),
        speed: 1,
        volume: 0,
        fit: asset ? recommendedFitForAsset(prev.ratio, asset.width, asset.height) : ("blur_fill" as const),
        framing: genFraming,
        lens: genLens,
        styleNote: variant.prompt,
        motionPreset: genMotion === "none" ? ("zoom_in" as const) : genMotion,
        colorPreset: "none" as const,
        transitionAfter: "dissolve" as const,
        transitionDuration: 0.5,
        hasAudio: false,
        thumbs: asset?.thumbs?.length ? asset.thumbs : [variant.sourcePath],
      };
      return {
        ...prev,
        videoTrack: [...prev.videoTrack, newClip],
      };
    }, `将生成变体「${variant.name}」加入 V1 时间线`);
    ctx.onSelectShot(state.videoTrack.length);
    ctx.onNotify("已将生成镜头排入 V1 时间线");
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 顶栏切换 */}
      <section className="tactile-card flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-white p-4">
        <div>
          <h2 className="text-[16px] font-semibold text-ink">
            {viewMode === "assets" ? "项目资产库（真实媒体文件 + 全局角色风格卡）" : "AI 镜头生成器"}
          </h2>
          <p className="mt-0.5 text-[12px] text-ink-2">
            {viewMode === "assets"
              ? `当前工程已入库 ${state.assets.length} 份素材，全局角色/品牌集 ${collections.length} 组`
              : "由云章出图队列驱动生成分镜关键帧，支持一键附带运镜入轨到时间线"}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-full bg-paper-2 p-1 ring-1 ring-black/6">
            {[
              { id: "assets" as const, label: "资产库" },
              { id: "generate" as const, label: "镜头生成" },
            ].map((t) => {
              const active = viewMode === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => ctx.onNavigate(t.id)}
                  className={`relative rounded-full px-3 py-1 text-[12px] font-medium ${
                    active ? "text-ink" : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="assetsGenerateTabPill"
                      transition={TACTILE_SPRING}
                      className="absolute inset-0 rounded-full bg-white shadow-sm"
                    />
                  )}
                  <span className="relative z-10">{t.label}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={() => void handleImportFiles("all")}
            className="tactile-press flex items-center gap-1.5 rounded-xl bg-[#FF7545] px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-50"
          >
            {importing ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FolderPlus className="h-3.5 w-3.5" />
            )}
            导入本地素材
          </button>
        </div>
      </section>

      {viewMode === "assets" ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          {/* 左+中：分类与列表 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {ASSET_CATS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setCat(c)}
                    className={`tactile-press rounded-full px-3 py-1 text-[11px] font-medium ${
                      cat === c
                        ? "bg-[#17191D] text-white"
                        : "bg-paper-2 text-ink-2 hover:text-ink"
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="过滤文件名..."
                    className="tactile-input w-40 rounded-xl bg-paper-2 py-1 pl-7 pr-2.5 text-[12px]"
                  />
                </div>
                <div className="flex rounded-xl bg-paper-2 p-0.5">
                  <button
                    type="button"
                    onClick={() => setLayoutMode("card")}
                    className={`rounded-lg p-1.5 ${layoutMode === "card" ? "bg-white shadow-sm" : "text-ink-3"}`}
                    title="卡片视图"
                  >
                    <LayoutGrid className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode("table")}
                    className={`rounded-lg p-1.5 ${layoutMode === "table" ? "bg-white shadow-sm" : "text-ink-3"}`}
                    title="表格视图"
                  >
                    <List className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {cat === "角色与风格集" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[12px] text-ink-2">
                  <span>同步自云章创意资产库（CreativeRuntime）</span>
                  <button
                    type="button"
                    onClick={() => void loadCollections()}
                    className="inline-flex items-center gap-1 text-[11px] text-[#FF7545]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    刷新
                  </button>
                </div>
                {collections.length === 0 ? (
                  <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                    全局角色/品牌集暂无条目，可在「作品资产」中建立角色设定后自动同步到此。
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {collections.map((col) => (
                      <div key={col.id} className="rounded-2xl bg-paper-2/75 p-3 ring-1 ring-black/5">
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1 text-[12px] font-semibold text-ink">
                            <UserCheck className="h-3.5 w-3.5 text-[#7959F5]" />
                            {col.name}
                          </span>
                          <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-ink-2">
                            {col.kind}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[11px] text-ink-3">{col.specJson}</p>
                        <button
                          type="button"
                          onClick={() => {
                            setGenPrompt(`${col.name} (${col.kind}) 角色出镜画面，电影质感，35mm`);
                            ctx.onNavigate("generate");
                          }}
                          className="tactile-press mt-2 rounded-lg bg-white px-2.5 py-1 text-[11px] font-medium text-[#FF7545] ring-1 ring-black/6"
                        >
                          带入镜头生成器 →
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : filteredAssets.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-black/12 p-8 text-center text-[12px] text-ink-3">
                当前分类暂无素材，可点击右上角「导入本地素材」或去「镜头生成」创建画面。
              </div>
            ) : layoutMode === "card" ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {filteredAssets.map((a) => {
                  const thumb = a.thumbs[0] || (a.mediaType === "image" ? a.sourcePath : "");
                  const selected = selectedAsset?.id === a.id;
                  return (
                    <div
                      key={a.id}
                      onClick={() => setSelectedAssetId(a.id)}
                      className={`tactile-card cursor-pointer overflow-hidden rounded-2xl bg-paper-2/65 ring-1 ${
                        selected ? "ring-[#FF7545]" : "ring-black/6"
                      }`}
                    >
                      <div className="relative aspect-video bg-[#17191D]">
                        {thumb ? (
                          <img src={saiosAssetUrl(thumb)} alt={a.name} className="h-full w-full object-cover" />
                        ) : (
                          <div className="flex h-full items-center justify-center text-white/50">
                            {a.mediaType === "audio" ? (
                              <Music2 className="h-6 w-6" />
                            ) : (
                              <Film className="h-6 w-6" />
                            )}
                          </div>
                        )}
                        <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] text-white">
                          {a.mediaType === "video" ? "视频" : a.mediaType === "image" ? "图像" : "音频"}
                        </span>
                      </div>
                      <div className="p-2.5">
                        <div className="truncate text-[12px] font-semibold text-ink">{a.name}</div>
                        <div className="mt-0.5 text-[11px] text-ink-3 tabular-nums-strict">
                          {formatNleTimecode(a.durationSec)}
                          {a.width && a.height ? ` · ${a.width}×${a.height}` : ""}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl ring-1 ring-black/6">
                <table className="w-full text-left text-[12px]">
                  <thead className="bg-paper-2 text-[11px] text-ink-2">
                    <tr>
                      <th className="px-3 py-2">名称</th>
                      <th className="px-3 py-2">类型</th>
                      <th className="px-3 py-2">时长</th>
                      <th className="px-3 py-2">分辨率</th>
                      <th className="px-3 py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredAssets.map((a) => (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedAssetId(a.id)}
                        className="cursor-pointer border-t border-black/6 hover:bg-paper-2/50"
                      >
                        <td className="px-3 py-2 font-medium text-ink">{a.name}</td>
                        <td className="px-3 py-2 text-ink-2">{a.mediaType}</td>
                        <td className="px-3 py-2 tabular-nums-strict">{a.durationSec.toFixed(1)}s</td>
                        <td className="px-3 py-2 text-ink-3 tabular-nums-strict">
                          {a.width && a.height ? `${a.width}×${a.height}` : "—"}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddAssetToTimeline(a);
                            }}
                            className="rounded-lg bg-[#FF7545]/12 px-2 py-0.5 text-[11px] font-medium text-[#FF7545]"
                          >
                            加入轨道
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* 右栏：选中资产检视器 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-4">
            <h3 className="text-[13px] font-semibold text-ink">资产属性检视</h3>
            {!selectedAsset ? (
              <div className="rounded-2xl bg-paper-2 p-6 text-center text-[12px] text-ink-3">
                点击左侧任意素材可查看详情并一键排入时间线。
              </div>
            ) : (
              <>
                <div className="overflow-hidden rounded-2xl bg-[#17191D] aspect-video flex items-center justify-center">
                  {selectedAsset.mediaType === "video" ? (
                    <video
                      src={saiosAssetUrl(selectedAsset.sourcePath)}
                      controls
                      className="h-full w-full object-contain"
                    />
                  ) : selectedAsset.mediaType === "image" ? (
                    <img
                      src={saiosAssetUrl(selectedAsset.sourcePath)}
                      alt={selectedAsset.name}
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-2 p-4 text-white">
                      <Music2 className="h-7 w-7 text-[#FF7545]" />
                      <audio src={saiosAssetUrl(selectedAsset.sourcePath)} controls className="w-full" />
                    </div>
                  )}
                </div>
                <div className="space-y-1 text-[12px]">
                  <div className="font-semibold text-ink">{selectedAsset.name}</div>
                  <div className="break-all text-[11px] text-ink-3">{selectedAsset.sourcePath}</div>
                  <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                    <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2 tabular-nums-strict">
                      时长 {selectedAsset.durationSec.toFixed(2)}s
                    </span>
                    {selectedAsset.width && selectedAsset.height && (
                      <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2 tabular-nums-strict">
                        {selectedAsset.width}×{selectedAsset.height}
                      </span>
                    )}
                    <span className="rounded-full bg-paper-2 px-2 py-0.5 text-ink-2">
                      {selectedAsset.hasAudio ? "含音轨" : "无音轨"}
                    </span>
                  </div>
                </div>
                <div className="mt-auto flex gap-2">
                  <button
                    type="button"
                    onClick={() => handleAddAssetToTimeline(selectedAsset)}
                    className="tactile-press flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#FF7545] py-2 text-[12px] font-semibold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    排入多轨时间线
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteAsset(selectedAsset.id)}
                    className="tactile-press rounded-xl bg-rose-50 px-3 py-2 text-rose-600"
                    title="从工程移除"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      ) : (
        /* AI 镜头生成模式 */
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-5">
            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-ink">生成模式</div>
              <div className="grid grid-cols-4 gap-1.5">
                {GEN_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setGenMode(m)}
                    className={`tactile-press rounded-xl py-1.5 text-[11px] font-medium ring-1 ${
                      genMode === m
                        ? "bg-[#17191D] text-white ring-[#17191D]"
                        : "bg-paper-2 text-ink-2 ring-black/5"
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {genMode.includes("视频") && (
                <p className="mt-1.5 rounded-xl bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
                  桌面端本地通过 AI 高清关键帧 + 自动动态运镜（{genMotion}）合成入轨；如需外部视频模型请于设置中心配置。
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[12px] font-semibold text-ink">画面提示词</span>
                <button
                  type="button"
                  disabled={expandingPrompt}
                  onClick={() => void handleAiExpandPrompt()}
                  className="tactile-press inline-flex items-center gap-1 rounded-lg bg-[#7959F5]/12 px-2 py-1 text-[11px] font-medium text-[#7959F5]"
                >
                  {expandingPrompt ? (
                    <LoaderCircle className="h-3 w-3 animate-spin" />
                  ) : (
                    <Wand2 className="h-3 w-3" />
                  )}
                  AI 扩写摄影词
                </button>
              </div>
              <textarea
                rows={4}
                value={genPrompt}
                onChange={(e) => setGenPrompt(e.target.value)}
                className="tactile-input w-full rounded-2xl bg-paper-2 p-3 text-[12px] leading-relaxed text-ink"
                placeholder="描写主体、景别、光影与材质..."
              />
            </div>

            <div>
              <div className="mb-1.5 text-[12px] font-semibold text-ink">视觉风格预设</div>
              <div className="flex flex-wrap gap-1.5">
                {GEN_STYLES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setGenStyle(st)}
                    className={`tactile-press rounded-full px-3 py-1 text-[11px] font-medium ${
                      genStyle === st ? "bg-[#FF7545] text-white" : "bg-paper-2 text-ink-2"
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-[11px] text-ink-2">景别 / 焦段</label>
                <div className="flex gap-1.5">
                  <select
                    value={genFraming}
                    onChange={(e) => setGenFraming(e.target.value)}
                    className="tactile-input w-1/2 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {["远景", "全景", "中景", "近景", "特写"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                  <select
                    value={genLens}
                    onChange={(e) => setGenLens(e.target.value)}
                    className="tactile-input w-1/2 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {["24mm", "35mm", "50mm", "85mm"].map((o) => (
                      <option key={o} value={o}>{o}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-ink-2">动态运镜 & 时长 ({genDuration}s)</label>
                <div className="flex gap-1.5">
                  <select
                    value={genMotion}
                    onChange={(e) => setGenMotion(e.target.value as NleMotionPreset)}
                    className="tactile-input w-2/3 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px]"
                  >
                    {NLE_MOTION_PRESETS.map((m) => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={2}
                    max={15}
                    value={genDuration}
                    onChange={(e) => setGenDuration(Math.max(2, Number(e.target.value) || 4))}
                    className="tactile-input w-1/3 rounded-xl bg-paper-2 px-2 py-1.5 text-[12px] tabular-nums-strict"
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={generating || !genPrompt.trim()}
              onClick={() => void handleRunGenerate()}
              className="tactile-press mt-auto flex items-center justify-center gap-2 rounded-2xl bg-[#FF7545] py-2.5 text-[13px] font-semibold text-white shadow-sm disabled:opacity-50"
            >
              {generating ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {generating ? "正在调用出图队列生成中..." : "立即生成镜头画面"}
            </button>
          </section>

          {/* 右栏：已生成变体结果 */}
          <section className="tactile-card flex flex-col gap-3 rounded-[20px] bg-white p-4 lg:col-span-7">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ImageIcon className="h-4 w-4 text-[#FF7545]" />
                <h3 className="text-[13px] font-semibold text-ink">
                  本次生成候选镜头（{meta.generated.length}）
                </h3>
              </div>
              <button
                type="button"
                onClick={() => ctx.onNavigate("director")}
                className="text-[11px] font-medium text-[#FF7545] hover:underline"
              >
                返回导演台 →
              </button>
            </div>

            {meta.generated.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-black/10 p-10 text-center text-[12px] text-ink-3">
                点击左侧「立即生成镜头画面」后，真实生成的图片将在此展示，支持一键排入 V1 主时间线。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {meta.generated.map((v) => (
                  <div key={v.id} className="tactile-card overflow-hidden rounded-2xl bg-paper-2/65 ring-1 ring-black/6">
                    <div className="relative aspect-video bg-[#17191D]">
                      <img src={saiosAssetUrl(v.sourcePath)} alt={v.name} className="h-full w-full object-cover" />
                      <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] text-white">
                        {v.mode} · {v.duration}s
                      </span>
                    </div>
                    <div className="p-3">
                      <div className="text-[12px] font-semibold text-ink">{v.name}</div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-3">{v.prompt}</p>
                      <button
                        type="button"
                        onClick={() => attachVariantToTimeline(v)}
                        className="tactile-press mt-2.5 flex w-full items-center justify-center gap-1 rounded-xl bg-[#17191D] py-1.5 text-[11px] font-medium text-white"
                      >
                        <Check className="h-3.5 w-3.5 text-[#FF7545]" />
                        采纳并排入 V1 时间线
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
