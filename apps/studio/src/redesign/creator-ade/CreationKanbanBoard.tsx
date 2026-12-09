import { useMemo } from "react";
import { ArrowRight, CheckCircle2, FolderOpen, Trash2 } from "lucide-react";
import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import { revealVideo } from "../../lib/api-video";
import { saiosAssetUrl } from "../../saios/saios-api";
import { CREATION_STAGE_META, type CreationStage } from "./contracts";
import { buildCreationKanbanColumns } from "./kanban-model";

interface CreationKanbanBoardProps {
  drafts: CreatorFlowDraftRecord[];
  query?: string;
  onOpenDraft?: (draftId: string) => void;
  onPublishDraft?: (draft: CreatorFlowDraftRecord) => void;
  onDeleteDraft?: (draftId: string) => void;
  onChangeStage?: (draft: CreatorFlowDraftRecord, nextStage: CreationStage) => void;
}

/**
 * Creation ADE 4 列生产看板（借鉴 Vibe Kanban 状态机视图）：
 * 待采编 -> 待审文稿（Plan 闸门）-> 画面制作（Build）-> 待发版 / 已完成。
 */
export function CreationKanbanBoard({
  drafts,
  query = "",
  onOpenDraft,
  onPublishDraft,
  onDeleteDraft,
  onChangeStage,
}: CreationKanbanBoardProps) {
  const columns = useMemo(() => buildCreationKanbanColumns(drafts, query), [drafts, query]);

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
      {columns.map((col) => (
        <div
          key={col.id}
          className="flex min-h-[260px] flex-col rounded-2xl border border-[#E9E6E0] bg-[#FAF8F4]/85 p-3"
        >
          <div className="mb-3 flex items-center justify-between gap-2 px-0.5">
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${col.accentClass}`} />
              <div>
                <div className="text-[13px] font-semibold text-[#17191D]">
                  {col.title}
                  <span className="ml-1.5 rounded-full bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#777B83] ring-1 ring-[#E9E6E0]">
                    {col.tasks.length}
                  </span>
                </div>
                <div className="text-[10.5px] text-[#8C93A4]">{col.subtitle}</div>
              </div>
            </div>
          </div>

          {col.tasks.length === 0 ? (
            <div className="grid flex-1 place-items-center rounded-xl border border-dashed border-[#E2DDD3] bg-white/50 p-4 text-center text-[11.5px] text-[#9AA0AC]">
              暂无处于「{col.title}」的选题
            </div>
          ) : (
            <div className="space-y-2.5">
              {col.tasks.map((task) => {
                const meta = CREATION_STAGE_META[task.stage];
                return (
                  <article
                    key={task.id}
                    className="flex flex-col gap-2 rounded-xl border border-[#EAE6DE] bg-white p-3 shadow-[0_1px_4px_rgba(23,25,29,0.03)] transition hover:border-[#D4CFC4]"
                  >
                    <div className="flex items-start gap-2.5">
                      {task.coverPath && (
                        <img
                          src={saiosAssetUrl(task.coverPath)}
                          alt={task.topic}
                          className="h-12 w-12 shrink-0 rounded-lg object-cover ring-1 ring-black/5"
                        />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-2 text-[12.5px] font-semibold leading-snug text-[#17191D]">
                          {task.topic}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[#8C93A4]">
                          <span className="rounded bg-[#F5F2EC] px-1.5 py-0.5 font-medium text-[#525866]">
                            {meta.shortLabel}
                          </span>
                          <span>{task.primaryPlatform === "xhs" ? "小红书" : "抖音"}</span>
                          {task.shotCount > 0 && (
                            <span>
                              图 {task.readyImageCount}/{task.shotCount}
                            </span>
                          )}
                          {task.finalVideoDuration ? (
                            <span className="font-mono text-emerald-700">
                              {task.finalVideoDuration.toFixed(0)}s
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1.5 border-t border-[#F3F0EA] pt-2">
                      <div className="flex items-center gap-1">
                        {task.finalVideoPath && (
                          <button
                            type="button"
                            onClick={() => { void revealVideo(task.finalVideoPath!); }}
                            title="在文件夹中打开本地成品"
                            className="grid h-7 w-7 place-items-center rounded-lg text-[#777B83] hover:bg-[#F5F2EC] hover:text-[#17191D]"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onDeleteDraft && (
                          <button
                            type="button"
                            onClick={() => onDeleteDraft(task.id)}
                            title="删除草稿"
                            className="grid h-7 w-7 place-items-center rounded-lg text-[#9AA0AC] hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {onChangeStage && task.sourceDraft && task.stage === "ready_to_publish" && (
                          <button
                            type="button"
                            onClick={() => onChangeStage(task.sourceDraft!, "published")}
                            title="标记为已发布复盘"
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 text-[10.5px] font-medium text-emerald-700 hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            <span>已发布</span>
                          </button>
                        )}
                        {onOpenDraft && (
                          <button
                            type="button"
                            onClick={() => onOpenDraft(task.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[#E5E2DB] bg-[#FAF8F4] px-2.5 text-[11px] font-medium text-[#17191D] hover:bg-[#EFECE5]"
                          >
                            <span>进入处理</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                        {task.hasFinalVideo && onPublishDraft && task.sourceDraft && (
                          <button
                            type="button"
                            onClick={() => onPublishDraft(task.sourceDraft!)}
                            className="inline-flex h-7 items-center rounded-lg bg-[#17191D] px-2.5 text-[11px] font-medium text-white hover:opacity-90"
                          >
                            发布
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
