import { describe, expect, it } from "vitest";
import type { CharacterCard } from "../../saios-api";
import {
  audioExtensionFromMime,
  buildCharacterPromptHint,
  filterCharacterCards,
  mergeGeneratedCharacterAsset,
  normalizeEpochMs,
  resolveSelectionAfterSave,
  shouldRestoreCharacterDraft,
  verifyAssetBoundOnCard,
} from "./character-workbench";

const sampleCard: CharacterCard = {
  id: "char-1",
  name: "林澈",
  role: "调查员",
  archetype: "冷静克制",
  personality: "重证据",
  backstory: "曾在港城安全局任职",
  catchphrase: "数据不会撒谎",
  voiceId: "alloy",
  avatarPath: null,
  turnaroundPath: null,
  outfitNotes: "深灰风衣",
  stylePrompt: "电影写实",
  tags: ["悬疑", "主角"],
  updatedAt: 1_760_000_200,
};

describe("character-workbench helpers", () => {
  it("compares ms draft timestamps against sec server timestamps accurately", () => {
    // 服务端 updatedAt 为 10 位秒（1760000200s = 1760000200000ms）
    // 本地草稿早于服务端 100 秒：绝不能覆盖服务端新数据！
    expect(shouldRestoreCharacterDraft(1_760_000_100_000, 1_760_000_200)).toBe(false);
    // 本地草稿晚于服务端 10 秒：应当恢复
    expect(shouldRestoreCharacterDraft(1_760_000_210_000, 1_760_000_200)).toBe(true);
    expect(normalizeEpochMs(1_760_000_200)).toBe(1_760_000_200_000);
    expect(normalizeEpochMs(1_760_000_200_000)).toBe(1_760_000_200_000);
  });

  it("derives correct audio download extension from mime type", () => {
    expect(audioExtensionFromMime("audio/wav")).toBe("wav");
    expect(audioExtensionFromMime("audio/ogg; codecs=opus")).toBe("ogg");
    expect(audioExtensionFromMime("audio/mpeg")).toBe("mp3");
    expect(audioExtensionFromMime("audio/flac")).toBe("flac");
    expect(audioExtensionFromMime("")).toBe("mp3");
  });

  it("filters characters by keyword and tag and builds prompt hint", () => {
    const second: CharacterCard = { ...sampleCard, id: "char-2", name: "沈夜", tags: ["反派"] };
    expect(filterCharacterCards([sampleCard, second], "风衣", "")).toHaveLength(2);
    expect(filterCharacterCards([sampleCard, second], "林澈", "")).toHaveLength(1);
    expect(filterCharacterCards([sampleCard, second], "", "反派").map((c) => c.id)).toEqual(["char-2"]);
    const hint = buildCharacterPromptHint(sampleCard);
    expect(hint).toContain("林澈（调查员）");
    expect(hint).toContain("深灰风衣");
    expect(hint).toContain("电影写实");
  });

  it("merges generated asset onto latest card edits, verifies readback, and preserves user selection", () => {
    const editedWhileWaiting: CharacterCard = {
      ...sampleCard,
      name: "林澈（新版）",
      personality: "刚改过的性格描述",
      outfitNotes: "刚改过的黑色大衣",
    };
    const merged = mergeGeneratedCharacterAsset(editedWhileWaiting, "turnaround", "D:/img/turnaround-1.png");
    expect(merged.name).toBe("林澈（新版）");
    expect(merged.personality).toBe("刚改过的性格描述");
    expect(merged.outfitNotes).toBe("刚改过的黑色大衣");
    expect(merged.turnaroundPath).toBe("D:/img/turnaround-1.png");
    expect(merged.avatarPath).toBeNull();

    // 仅当服务端保存读回包含目标路径时才算绑定成功；保存失败(null)绝不得误报成功
    expect(verifyAssetBoundOnCard(merged, "turnaround", "D:/img/turnaround-1.png")).toBe(true);
    expect(verifyAssetBoundOnCard(null, "turnaround", "D:/img/turnaround-1.png")).toBe(false);
    expect(verifyAssetBoundOnCard(sampleCard, "turnaround", "D:/img/turnaround-1.png")).toBe(false);

    // A 角色后台生成期间用户切到 B，完成保存时保持 B 被选中
    expect(resolveSelectionAfterSave("char-1", "char-2", ["char-1", "char-2"], true)).toBe("char-2");
    expect(resolveSelectionAfterSave("char-1", "char-2", ["char-1", "char-2"], false)).toBe("char-1");
  });
});
