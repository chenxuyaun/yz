import type { CreatorFlowDraftRecord } from "../creator-flow/creator-flow-store";
import { CREATION_STAGE_META, type CreationTask, type KanbanColumnId } from "./contracts";
import { isBlankDemoDraft, migrateLegacyDraftToTask } from "./task-machine";

export interface KanbanColumnView {
  id: KanbanColumnId;
  title: string;
  subtitle: string;
  accentClass: string;
  tasks: CreationTask[];
}

const KANBAN_COLUMN_DEFS: Array<{
  id: KanbanColumnId;
  title: string;
  subtitle: string;
  accentClass: string;
}> = [
  {
    id: "backlog",
    title: "待采编",
    subtitle: "已入池选题 · 待查证立意",
    accentClass: "bg-slate-500",
  },
  {
    id: "review_script",
    title: "待审文稿",
    subtitle: "Plan 闸门 · 核对事实与去 AI 味",
    accentClass: "bg-amber-500",
  },
  {
    id: "producing",
    title: "画面制作",
    subtitle: "Build 阶段 · 出图/配音/待审片",
    accentClass: "bg-[#FF7545]",
  },
  {
    id: "ready",
    title: "待发版 / 已完成",
    subtitle: "已归档成品 · 可送去平台发布",
    accentClass: "bg-emerald-600",
  },
];

/**
 * 将本地草稿列表转化为 Creation Kanban 4 列视图，自动过滤空白默认演示草稿并按更新时间倒序排列。
 */
export function buildCreationKanbanColumns(drafts: CreatorFlowDraftRecord[]): KanbanColumnView[] {
  const tasks = drafts
    .filter((d) => !isBlankDemoDraft(d))
    .map((d) => migrateLegacyDraftToTask(d))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  return KANBAN_COLUMN_DEFS.map((col) => ({
    ...col,
    tasks: tasks.filter((t) => CREATION_STAGE_META[t.stage].kanbanColumn === col.id),
  }));
}
