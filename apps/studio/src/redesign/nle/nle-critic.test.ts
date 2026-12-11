import { describe, expect, it } from "vitest";
import { createEmptyNleProject } from "./nle-engine";
import { batchRenderNleRatios, runNleDirectorCritic } from "./nle-critic";
import type { NleVideoClip } from "./nle-types";

function makeClip(partial: Partial<NleVideoClip> & { id: string }): NleVideoClip {
  return {
    assetId: "a1",
    sourcePath: "D:/clips/a.mp4",
    mediaType: "video",
    label: "主镜",
    sourceStart: 0,
    sourceEnd: 3,
    sourceDuration: 10,
    speed: 1,
    volume: 1,
    fit: "cover",
    transitionAfter: "none",
    transitionDuration: 0.5,
    hasAudio: true,
    thumbs: [],
    ...partial,
  };
}

describe("nle-critic & multi-ratio batch delivery", () => {
  it("combines deterministic health checks and LLM continuity critic findings", async () => {
    const st = createEmptyNleProject("审片工程");
    st.ratio = "9:16";
    st.videoTrack = [makeClip({ id: "v1", fit: "contain", sourceStart: 0, sourceEnd: 3 })];

    const report = await runNleDirectorCritic(st, {
      customLlm: async () =>
        JSON.stringify({
          findings: [
            {
              severity: "warn",
              title: "开场缺少情绪钩子花字",
              detail: "前 2 秒画面无文本引导，竖屏完播易流失。",
              timeSec: 0,
              fixPrompt: "在 0 秒加个标题花字：三秒看懂核心反转",
            },
          ],
        }),
    });

    expect(report.llmUsed).toBe(true);
    expect(report.verdict).toBe("WARN");
    expect(report.findings.some((f) => f.code === "contain_black_bars")).toBe(true);
    expect(report.findings.some((f) => f.title.includes("情绪钩子"))).toBe(true);
  });

  it("batch renders multiple ratios and adapts aspect mismatch clips to blur_fill", async () => {
    const st = createEmptyNleProject("多端批产");
    st.assets = [
      {
        id: "a-land",
        name: "land.mp4",
        sourcePath: "D:/land.mp4",
        mediaType: "video",
        durationSec: 10,
        width: 1920,
        height: 1080,
        hasAudio: true,
        thumbs: [],
        addedAt: 1,
      },
    ];
    st.videoTrack = [makeClip({ id: "v1", assetId: "a-land", fit: "cover" })];

    const renderedStates: Array<{ ratio: string; fit: string; title: string }> = [];
    const results = await batchRenderNleRatios(st, ["16:9", "9:16"], {
      renderFn: async (next) => {
        renderedStates.push({
          ratio: next.ratio,
          fit: next.videoTrack[0].fit,
          title: next.title,
        });
        return {
          outputPath: `D:/out/${next.title}.mp4`,
          fileSize: 1024,
          expectedDurationSec: 3,
          actualDurationSec: 3,
          width: next.ratio === "9:16" ? 720 : 1280,
          height: next.ratio === "9:16" ? 1280 : 720,
          verified: true,
          warnings: [],
        };
      },
    });

    expect(results).toHaveLength(2);
    expect(renderedStates[0]).toMatchObject({ ratio: "16:9", fit: "cover" });
    expect(renderedStates[1]).toMatchObject({ ratio: "9:16", fit: "blur_fill" });
  });
});
