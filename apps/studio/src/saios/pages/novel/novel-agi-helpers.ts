import type {
  NovelContinueBranch,
  NovelScriptStoryboard,
} from "../../saios-api";
import type { NovelCanonSyncResult } from "./novel-types";

export function clampShotDuration(secs: number): number {
  if (!Number.isFinite(secs) || secs <= 0) return 5;
  return Math.max(1, Math.min(10, Math.round(secs)));
}

export function parseNovelBranches(raw: string): NovelContinueBranch[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const defaultTags = ["爽点推进", "意外反转", "暗线深化"];
  const tryParse = (input: string): NovelContinueBranch[] | null => {
    try {
      const obj = JSON.parse(input) as { branches?: unknown };
      if (!obj || !Array.isArray(obj.branches)) return null;
      const out: NovelContinueBranch[] = [];
      obj.branches.slice(0, 3).forEach((item, idx) => {
        if (!item || typeof item !== "object") return;
        const rec = item as Record<string, unknown>;
        const prose = typeof rec.prose === "string" ? rec.prose.trim() : "";
        if (!prose) return;
        out.push({
          id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `b${idx + 1}`,
          tag:
            typeof rec.tag === "string" && rec.tag.trim()
              ? rec.tag.trim()
              : defaultTags[idx] || "剧情分支",
          hook: typeof rec.hook === "string" && rec.hook.trim() ? rec.hook.trim() : "剧情推进",
          summary:
            typeof rec.summary === "string" && rec.summary.trim()
              ? rec.summary.trim()
              : "承接当前正文展开后续冲突",
          prose,
        });
      });
      return out.length > 0 ? out : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(trimmed);
  if (direct) return direct;

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fenced = tryParse(fenceMatch[1].trim());
    if (fenced) return fenced;
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = tryParse(trimmed.slice(firstBrace, lastBrace + 1));
    if (sliced) return sliced;
  }

  return [
    {
      id: "b1",
      tag: "爽点推进",
      hook: "正面推进",
      summary: "直接衔接上文继续推进剧情",
      prose: trimmed,
    },
  ];
}

export function formatStoryboardToMarkdown(sb: NovelScriptStoryboard): string {
  const lines: string[] = [
    `# ${sb.title || `${sb.bookTitle} · ${sb.chapterTitle}`}`,
    "",
    `- 来源章节：《${sb.bookTitle}》 ${sb.chapterTitle}`,
    `- 镜头数：${sb.scenes.length} 镜 · 预计总时长：${sb.targetDurationSecs} 秒`,
    "",
  ];
  for (const sc of sb.scenes) {
    const dur = clampShotDuration(sc.durationSecs);
    lines.push(`## 镜 ${sc.sceneNo}｜${sc.location} · ${sc.timeOfDay}（${dur}s｜${sc.cameraShot}）`);
    if (sc.characters.length > 0) {
      lines.push(`- 出场角色：${sc.characters.join("、")}`);
    }
    lines.push(`- 画面动作：${sc.action}`);
    if (sc.narration.trim()) {
      lines.push(`- 旁白：${sc.narration.trim()}`);
    }
    if (sc.dialogue.length > 0) {
      lines.push("- 台词：");
      for (const d of sc.dialogue) {
        lines.push(`  - **${d.speaker}**（${d.emotion || "平静"}）：「${d.line}」`);
      }
    }
    lines.push(`- 生图提示词：\`${sc.imagePrompt}\``);
    lines.push(`- 图生视频运镜提示词：\`${sc.videoPrompt}\``);
    lines.push("");
  }
  return lines.join("\n").trim() + "\n";
}

export function buildStoryboardComicIdea(sb: NovelScriptStoryboard): string {
  const header = `《${sb.title || sb.bookTitle}》（${sb.chapterTitle}）漫剧分镜：\n`;
  const body = sb.scenes
    .slice(0, 6)
    .map((sc) => {
      const dlg = sc.dialogue.map((d) => `${d.speaker}：「${d.line}」`).join(" ");
      return `镜${sc.sceneNo}[${sc.location}/${sc.cameraShot}]：${sc.action}${dlg ? ` ${dlg}` : ""}`;
    })
    .join("\n");
  return `${header}${body}`.slice(0, 900);
}

export function filterSelectedCanonSync(
  sync: NovelCanonSyncResult,
  selectedCharNames: Set<string>,
  selectedFsTitles: Set<string>,
  includeTimeline: boolean,
): NovelCanonSyncResult {
  return {
    chapterSummary: sync.chapterSummary,
    characterUpdates: (sync.characterUpdates ?? []).filter((u) =>
      selectedCharNames.has(u.name),
    ),
    newForeshadows: (sync.newForeshadows ?? []).filter((f) =>
      selectedFsTitles.has(f.title),
    ),
    timelineEvent: includeTimeline ? sync.timelineEvent : undefined,
  };
}
