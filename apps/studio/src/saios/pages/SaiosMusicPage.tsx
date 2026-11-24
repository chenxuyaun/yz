import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Disc3, Download, MessageSquare, Pause, Play, Plus, Save, Sparkles, Trash2, Video, Volume2 } from "lucide-react";
import { bindWorkToPendingProject } from "../../core/works/project-work.model";
import { listProjects, type ProjectManifest } from "../../lib/workspace/project.model";
import {
  consumePageContext,
  downloadBlob,
  downloadTextFile,
  navigateWithContext,
  parseAiJson,
  saiosAssetUrl,
  saiosRpc,
  useSaiosInit,
  type MusicTrack,
} from "../saios-api";
import { readDraft, writeDraft } from "../draft-store";
import {
  barCountFromNotes,
  beatSecondsForBpm,
  calcTrackDurationSec,
  clampMidi,
  ensureDefaultSections,
  MAX_MIDI,
  midiToFrequency,
  midiToNoteName,
  MIN_MIDI,
  sectionLabelForBar,
} from "./music/music-sequencer";

interface MusicDraft {
  genre: string;
  mood: string;
  theme: string;
  wave: WaveType;
  volume: number;
}

const MUSIC_DRAFT_KEY = "yuncai:music:draft";

const GENRES = [
  { name: "轻音乐", desc: "轻松 / 舒缓 / 自然" },
  { name: "电子", desc: "动感 / 未来 / 节奏" },
  { name: "古风", desc: "传统 / 淡雅 / 笛箫" },
  { name: "流行", desc: "流行 / 抒情 / 现代" },
];

type WaveType = "triangle" | "sawtooth" | "sine" | "square";

function buildWavBlob(notes: number[], bpm: number, wave: WaveType): Blob {
  const sampleRate = 22050;
  const beatSec = beatSecondsForBpm(bpm);
  const list = notes.length ? notes : [60, 64, 67, 72];
  const samplesPerBeat = Math.floor(sampleRate * beatSec);
  const totalSamples = samplesPerBeat * list.length;
  const dataBytes = totalSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let nIdx = 0; nIdx < list.length; nIdx += 1) {
    const freq = midiToFrequency(list[nIdx]);
    for (let s = 0; s < samplesPerBeat; s += 1) {
      const t = s / sampleRate;
      const env = Math.exp(-3.2 * (s / samplesPerBeat));
      const phase = (t * freq) % 1;
      let raw = Math.sin(2 * Math.PI * phase);
      if (wave === "triangle") raw = 2 * Math.abs(2 * phase - 1) - 1;
      else if (wave === "sawtooth") raw = 2 * phase - 1;
      else if (wave === "square") raw = phase < 0.5 ? 0.7 : -0.7;
      const clamped = Math.max(-1, Math.min(1, raw * env * 0.45));
      view.setInt16(pos, Math.round(clamped * 32767), true);
      pos += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

export function SaiosMusicPage() {
  const savedForm = readDraft<Partial<MusicDraft>>(MUSIC_DRAFT_KEY);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [activeId, setActiveId] = useState("");
  const [projects, setProjects] = useState<ProjectManifest[]>([]);
  const [boundProjectId, setBoundProjectId] = useState("");
  const [genre, setGenre] = useState(savedForm?.genre ?? "轻音乐");
  const [mood, setMood] = useState(savedForm?.mood ?? "治愈");
  const [theme, setTheme] = useState(savedForm?.theme ?? "星空城堡与夏夜微风");
  const [wave, setWave] = useState<WaveType>(savedForm?.wave ?? "triangle");
  const [volume, setVolume] = useState(savedForm?.volume ?? 65);
  const [playing, setPlaying] = useState(false);
  const [stepIdx, setStepIdx] = useState(0);
  const [focusedBarNum, setFocusedBarNum] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [composing, setComposing] = useState(false);
  const [exportingServer, setExportingServer] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [error, setError] = useState("");
  const audioCtxRef = useRef<AudioContext | null>(null);
  const stepRef = useRef(0);

  const playSingleNote = useCallback(
    (midi: number, durationMs = 260) => {
      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === "suspended") void ctx.resume();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = wave;
        osc.frequency.value = midiToFrequency(midi);
        const level = Math.max(0.01, (volume / 100) * 0.14);
        const durSec = Math.max(0.12, durationMs / 1000);
        gain.gain.setValueAtTime(level, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durSec);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + durSec);
      } catch {
        /* ignore browser autoplay policy */
      }
    },
    [volume, wave],
  );

  const load = useCallback(async () => {
    try {
      const [res, projList] = await Promise.all([
        saiosRpc<{ tracks: MusicTrack[] }>("saios_music_list"),
        listProjects().catch(() => [] as ProjectManifest[]),
      ]);
      setError("");
      setProjects(projList);
      setTracks(res.tracks ?? []);
      setDirty(false);
      const ctx = consumePageContext<{ trackId?: string; workId?: string; projectId?: string; barId?: string }>("music");
      if (ctx?.projectId) setBoundProjectId(ctx.projectId);
      const targetTrackId = ctx?.trackId || ctx?.workId;
      const foundTarget = targetTrackId ? (res.tracks ?? []).some((t) => t.id === targetTrackId) : false;
      if (res.tracks?.length) {
        setActiveId((prev) => {
          if (targetTrackId && foundTarget) {
            return targetTrackId;
          }
          return res.tracks.some((t) => t.id === prev) ? prev : res.tracks[0].id;
        });
      }
      if (targetTrackId && !foundTarget) {
        setError(`未找到目标曲目（ID：${targetTrackId}，可能已被删除）。请从右侧曲库选择已有曲目或新建曲目。`);
      } else if (ctx?.barId) {
        const match = String(ctx.barId).match(/\d+/);
        const parsedBar = match ? Math.max(1, Number(match[0])) : 0;
        if (parsedBar > 0) {
          setFocusedBarNum(parsedBar);
          const beatStart = (parsedBar - 1) * 4;
          stepRef.current = beatStart;
          setStepIdx(beatStart);
          setStatusMsg(`已定位到第 ${parsedBar} 小节`);
        } else if (targetTrackId) {
          setStatusMsg("已恢复音乐曲目工程");
        }
      } else if (targetTrackId) {
        setStatusMsg("已恢复音乐曲目工程");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loading = useSaiosInit(load);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeDraft<MusicDraft>(MUSIC_DRAFT_KEY, { genre, mood, theme, wave, volume });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [genre, mood, theme, wave, volume]);

  const activeTrack = tracks.find((t) => t.id === activeId) ?? tracks[0];
  const activeNotes = useMemo(
    () => (activeTrack?.notes?.length ? activeTrack.notes : [60, 64, 67, 72]),
    [activeTrack?.notes],
  );
  const activeBpm = activeTrack?.bpm ?? 96;
  const activeDuration = calcTrackDurationSec(activeNotes.length, activeBpm);
  const activeSections = useMemo(
    () => ensureDefaultSections(activeNotes.length, activeTrack?.sections),
    [activeNotes.length, activeTrack?.sections],
  );

  const patchActive = (patch: Partial<MusicTrack>) => {
    if (!activeTrack) return;
    setDirty(true);
    setTracks((prev) => prev.map((t) => (t.id === activeTrack.id ? { ...t, ...patch } : t)));
  };

  useEffect(() => {
    return () => {
      void audioCtxRef.current?.close();
    };
  }, []);

  // 严格模式安全的播放循环：音频副作用不放在 setState updater 中，且首拍从 index 0 起播。
  useEffect(() => {
    if (!playing || !activeTrack) return;
    const notes = activeNotes;
    const msPerBeat = Math.round(beatSecondsForBpm(activeBpm) * 1000);
    const startIdx = stepRef.current % notes.length;
    setStepIdx(startIdx);
    playSingleNote(notes[startIdx], msPerBeat);

    const timer = window.setInterval(() => {
      const next = (stepRef.current + 1) % notes.length;
      stepRef.current = next;
      setStepIdx(next);
      playSingleNote(notes[next], msPerBeat);
    }, msPerBeat);
    return () => window.clearInterval(timer);
  }, [playing, activeTrack?.id, activeNotes, activeBpm, playSingleNote]);

  const handleCreateBlankTrack = async () => {
    const notes = [60, 64, 67, 72, 69, 67, 64, 60];
    const saved = await saiosRpc<{ tracks: MusicTrack[] }>("saios_music_save", {
      track: {
        id: "",
        title: `新旋律草稿 ${tracks.length + 1}`,
        style: genre || "轻音乐",
        mood: mood || "治愈",
        bpm: 96,
        durationSec: Math.round(calcTrackDurationSec(notes.length, 96)),
        tags: [genre || "轻音乐", mood || "治愈"],
        lyrics: "",
        arrangement: "4/4 拍旋律草稿",
        notes,
        sections: ensureDefaultSections(notes.length),
        createdAt: 0,
      },
    });
    setTracks(saved.tracks);
    setDirty(false);
    if (saved.tracks.length) {
      setActiveId(saved.tracks[0].id);
      if (boundProjectId) {
        await bindWorkToPendingProject("music", saved.tracks[0].id, boundProjectId);
      }
    }
    setStatusMsg("已新建空白旋律工程");
  };

  const handleCompose = async () => {
    if (composing) return;
    setComposing(true);
    setError("");
    try {
      const res = await saiosRpc<{ raw: string }>("saios_music_ai_compose", {
        style: genre,
        mood,
        theme,
      });
      const parsed = parseAiJson<Partial<MusicTrack>>(res.raw);
      const notes =
        Array.isArray(parsed.notes) && parsed.notes.length
          ? parsed.notes.map((n) => clampMidi(Number(n)))
          : [60, 64, 67, 72, 69, 67, 64, 60, 62, 65, 69, 72, 71, 67, 64, 60];
      const bpm = parsed.bpm && parsed.bpm >= 40 && parsed.bpm <= 220 ? parsed.bpm : 96;
      const saved = await saiosRpc<{ tracks: MusicTrack[] }>("saios_music_save", {
        track: {
          id: "",
          title: parsed.title || `${genre} · ${theme.slice(0, 10)}`,
          style: genre,
          mood,
          bpm,
          durationSec: Math.round(calcTrackDurationSec(notes.length, bpm)),
          tags: [genre, mood, "旋律草稿"],
          lyrics: parsed.lyrics || "",
          arrangement: parsed.arrangement || "",
          notes,
          sections: ensureDefaultSections(notes.length),
          createdAt: 0,
        },
      });
      setTracks(saved.tracks);
      setDirty(false);
      if (saved.tracks.length) {
        setActiveId(saved.tracks[0].id);
        stepRef.current = 0;
        setStepIdx(0);
        if (boundProjectId) {
          await bindWorkToPendingProject("music", saved.tracks[0].id, boundProjectId);
        }
      }
      setStatusMsg("旋律音符与词曲草稿已生成并落盘（可在下方音序器逐音修改）");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setComposing(false);
    }
  };

  const handleSaveTrack = async (): Promise<MusicTrack | null> => {
    if (!activeTrack) return null;
    try {
      setError("");
      const nextTrack: MusicTrack = {
        ...activeTrack,
        durationSec: Math.round(calcTrackDurationSec(activeTrack.notes.length, activeTrack.bpm || 96)),
        sections: ensureDefaultSections(activeTrack.notes.length, activeTrack.sections),
      };
      const saved = await saiosRpc<{ tracks: MusicTrack[] }>("saios_music_save", { track: nextTrack });
      setTracks(saved.tracks);
      setDirty(false);
      if (nextTrack.id && boundProjectId) {
        await bindWorkToPendingProject("music", nextTrack.id, boundProjectId);
      }
      setStatusMsg(`曲目《${nextTrack.title}》已保存`);
      return saved.tracks.find((t) => t.id === nextTrack.id) ?? nextTrack;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  };

  const handleDelete = async (id: string) => {
    try {
      setError("");
      const res = await saiosRpc<{ tracks: MusicTrack[] }>("saios_music_delete", { id });
      setTracks(res.tracks);
      if (activeId === id || activeTrack?.id === id) {
        setPlaying(false);
        stepRef.current = 0;
        setStepIdx(0);
        if (res.tracks.length) setActiveId(res.tracks[0].id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleExportServerWav = async (): Promise<string | null> => {
    if (!activeTrack || exportingServer) return null;
    setExportingServer(true);
    setError("");
    try {
      if (dirty) await handleSaveTrack();
      const res = await saiosRpc<{ audioPath: string; tracks: MusicTrack[]; size: number }>(
        "saios_music_export_wav",
        { trackId: activeTrack.id },
      );
      if (res.tracks?.length) setTracks(res.tracks);
      setStatusMsg(`已生成本地 WAV 音频并关联到曲目（${Math.round(res.size / 1024)} KB），可直接试听或送入视频配乐`);
      return res.audioPath;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setExportingServer(false);
    }
  };

  const handleDownloadWav = () => {
    if (!activeTrack) return;
    const blob = buildWavBlob(activeTrack.notes, activeTrack.bpm || 96, wave);
    void downloadBlob(`${activeTrack.title}.wav`, blob)
      .then((savedPath) => setStatusMsg(savedPath ? `已下载：${savedPath}` : `已导出 ${activeTrack.title}.wav`))
      .catch(() => setStatusMsg(`已导出 ${activeTrack.title}.wav`));
  };

  const handleSendToVideo = async () => {
    if (!activeTrack) return;
    let audioPath = activeTrack.audioPath ?? null;
    if (!audioPath || dirty) {
      audioPath = await handleExportServerWav();
    }
    if (!audioPath) {
      setError("未能生成可播放的 WAV 配乐文件，已阻止空配乐交接；请点击「生成并关联 WAV」重试后再送入视频。");
      return;
    }
    navigateWithContext("video", {
      title: `${activeTrack.title} 配乐短片`,
      audioPath,
      musicTitle: activeTrack.title,
      musicTrackId: activeTrack.id,
      projectId: boundProjectId || undefined,
    });
  };

  const updateNoteAt = (idx: number, nextMidi: number) => {
    if (!activeTrack) return;
    const clamped = clampMidi(nextMidi);
    const nextNotes = activeTrack.notes.map((n, i) => (i === idx ? clamped : n));
    patchActive({ notes: nextNotes, durationSec: Math.round(calcTrackDurationSec(nextNotes.length, activeBpm)) });
    playSingleNote(clamped, 220);
  };

  const handleAddBar = () => {
    if (!activeTrack) return;
    const tail = activeTrack.notes.slice(-4);
    const nextBar = tail.length === 4 ? tail : [60, 64, 67, 72];
    const nextNotes = [...activeTrack.notes, ...nextBar];
    patchActive({
      notes: nextNotes,
      durationSec: Math.round(calcTrackDurationSec(nextNotes.length, activeBpm)),
      sections: ensureDefaultSections(nextNotes.length, activeTrack.sections),
    });
  };

  const handleTrimBar = () => {
    if (!activeTrack || activeTrack.notes.length <= 4) return;
    const nextNotes = activeTrack.notes.slice(0, Math.max(4, activeTrack.notes.length - 4));
    patchActive({
      notes: nextNotes,
      durationSec: Math.round(calcTrackDurationSec(nextNotes.length, activeBpm)),
    });
  };

  const progressPct = playing
    ? Math.round(((stepIdx + 1) / Math.max(1, activeNotes.length)) * 100)
    : stepIdx > 0
      ? Math.round(((stepIdx + 1) / Math.max(1, activeNotes.length)) * 100)
      : 0;
  const totalBars = barCountFromNotes(activeNotes.length);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {statusMsg && (
        <div className="saios-subcard" style={{ borderColor: "rgb(46 229 157 / 45%)", padding: "8px 12px", fontSize: 12, color: "#9cf7d1" }}>
          ✓ {statusMsg}
        </div>
      )}
      {error && (
        <div className="saios-subcard" role="alert" style={{ borderColor: "rgb(255 91 121 / 55%)", padding: "8px 12px", fontSize: 12, color: "#ffd1dc" }}>
          ⚠ {error}
        </div>
      )}

      {/* 顶部播放器与诚实能力边界横幅 */}
      <section className="saios-hero-banner" style={{ minHeight: 132, padding: "18px 22px" }}>
        <div className="saios-thumb" style={{ width: 88, height: 88, borderRadius: "50%", flexShrink: 0, borderWidth: 3 }}>
          <img src="/home/music.webp" alt="音乐封面" />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div>
              <h1 className="saios-page-title" style={{ fontSize: 21 }}>
                {activeTrack ? `${activeTrack.style} · ${activeTrack.title}` : "AI 音乐与旋律草稿台"}
              </h1>
              <div style={{ fontSize: 11.5, color: "var(--saios-muted)", marginTop: 3 }}>
                本地旋律草稿与 WebAudio 合成器（{activeBpm} BPM · {activeNotes.length} 音符 · 实际约 {activeDuration}s ·{" "}
                {activeTrack?.audioPath ? (dirty ? "WAV 待同步更新" : "可播放 WAV 已就绪") : "尚无导出 WAV"}）· 暂未接入外部人声/多轨 AI 音频模型
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <select
                aria-label="绑定所属项目"
                value={boundProjectId}
                onChange={(e) => setBoundProjectId(e.target.value)}
                className="saios-select"
                style={{ width: 150, height: 29, fontSize: 11 }}
              >
                <option value="">未归档</option>
                {projects.map((p) => (
                  <option key={p.projectId} value={p.projectId}>项目：{p.name}</option>
                ))}
              </select>
              {activeTrack && (
                <button
                  type="button"
                  onClick={() =>
                    navigateWithContext("dialogue", {
                      projectId: boundProjectId || undefined,
                      workKey: `music:${activeTrack.id}`,
                      prompt: focusedBarNum
                        ? `请协助调整曲目《${activeTrack.title}》第 ${focusedBarNum} 小节的旋律与编曲`
                        : `请协助润色曲目《${activeTrack.title}》的歌词、段落与旋律安排`,
                    })
                  }
                  className="saios-btn-ghost is-sm"
                >
                  <MessageSquare size={12} /> 交给对话
                </button>
              )}
              {activeTrack && (
                <button type="button" disabled={exportingServer} onClick={() => void handleSendToVideo()} className="saios-btn-ghost is-sm">
                  <Video size={12} /> 送入视频配乐 →
                </button>
              )}
              <button type="button" disabled={exportingServer || !activeTrack} onClick={() => void handleExportServerWav()} className="saios-btn-ghost is-sm">
                <Download size={12} /> {exportingServer ? "合成 WAV…" : "生成并关联 WAV"}
              </button>
              <button type="button" onClick={handleDownloadWav} className="saios-btn-ghost is-sm">
                下载 .wav
              </button>
              <button type="button" onClick={() => activeTrack && downloadTextFile(`${activeTrack.title}.txt`, activeTrack.lyrics || "")} className="saios-btn-ghost is-sm">
                导出歌词
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!playing) {
                    stepRef.current = 0;
                    setStepIdx(0);
                  }
                  setPlaying((v) => !v);
                }}
                className="saios-btn-primary is-sm"
              >
                {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "暂停试听" : "试听旋律"}
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
            <input
              type="range"
              aria-label="旋律试听进度"
              min={0}
              max={Math.max(0, activeNotes.length - 1)}
              value={Math.min(stepIdx, Math.max(0, activeNotes.length - 1))}
              onChange={(e) => {
                const idx = Number(e.target.value);
                stepRef.current = idx;
                setStepIdx(idx);
                if (activeNotes[idx] !== undefined) playSingleNote(activeNotes[idx], 220);
              }}
              className="saios-range"
              style={{ flex: 1 }}
            />
            <span style={{ fontSize: 11, color: "var(--saios-muted)", whiteSpace: "nowrap" }}>
              第 {Math.min(stepIdx + 1, activeNotes.length)}/{activeNotes.length} 拍 ({progressPct}%)
            </span>
          </div>

          {activeTrack?.audioPath && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
              <span className="saios-tag is-green">已落盘 WAV</span>
              <audio key={activeTrack.audioPath} src={saiosAssetUrl(activeTrack.audioPath)} controls style={{ height: 30, flex: 1, minWidth: 220 }} />
            </div>
          )}
        </div>
      </section>

      <div className="saios-cols-3">
        {/* 左栏：曲风、情绪、主题与新建 */}
        <section className="saios-panel">
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">♬ 曲风与生成设置</h2>
            <button type="button" onClick={() => void handleCreateBlankTrack()} className="saios-btn-ghost is-sm">
              <Plus size={12} /> 新建空曲
            </button>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {GENRES.map((g) => (
              <button
                key={g.name}
                type="button"
                onClick={() => setGenre(g.name)}
                className={`saios-subcard is-clickable ${genre === g.name ? "is-active" : ""}`}
                style={{ padding: "7px 10px" }}
              >
                <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff" }}>{g.name}</div>
                <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>{g.desc}</div>
              </button>
            ))}
          </div>
          <input value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="可自由输入自定义曲风…" className="saios-input" style={{ height: 30, fontSize: 12 }} />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {["治愈", "热血", "浪漫", "悬疑"].map((m) => (
              <button key={m} type="button" onClick={() => setMood(m)} className={`saios-pill ${mood === m ? "is-active" : ""}`}>{m}</button>
            ))}
          </div>
          <input value={mood} onChange={(e) => setMood(e.target.value)} placeholder="自定义情绪…" className="saios-input" style={{ height: 30, fontSize: 12 }} />
          <input value={theme} onChange={(e) => setTheme(e.target.value)} placeholder="创作主题…" className="saios-input" />

          <details style={{ borderTop: "1px solid var(--saios-line)", paddingTop: 10 }}>
            <summary style={{ cursor: "pointer", fontSize: 11.5, color: "var(--saios-muted)", fontWeight: 600 }}>
              高级合成参数（音色：{wave} · 试听音量 {volume}%）
            </summary>
            <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 8 }}>
              <label style={{ fontSize: 11.5, display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ color: "var(--saios-muted)" }}>试听合成音色</span>
                <select value={wave} onChange={(e) => setWave(e.target.value as WaveType)} className="saios-select" style={{ height: 30 }}>
                  <option value="triangle">柔波 (Triangle)</option>
                  <option value="sine">纯净正弦 (Sine)</option>
                  <option value="sawtooth">合成锯齿 (Sawtooth)</option>
                  <option value="square">复古 8-bit (Square)</option>
                </select>
              </label>
              <label style={{ fontSize: 11.5, display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ display: "flex", justifyContent: "space-between", color: "var(--saios-muted)" }}>
                  <span><Volume2 size={11} style={{ display: "inline" }} /> 音量</span>
                  <strong>{volume}%</strong>
                </span>
                <input type="range" min={0} max={100} value={volume} onChange={(e) => setVolume(Number(e.target.value))} className="saios-range" />
              </label>
            </div>
          </details>

          <button
            type="button"
            disabled={composing}
            onClick={() => void handleCompose()}
            className="saios-btn-primary is-lg"
            style={{ marginTop: "auto" }}
          >
            <Sparkles size={14} /> {composing ? "AI 编排中…" : "AI 生成词曲与音符草稿"}
          </button>
        </section>

        {/* 中栏：可视化小节与音符步进编辑器（真正看到并修改 notes / sections / arrangement） */}
        <section className="saios-panel" style={{ gap: 10 }}>
          <div className="saios-panel-head">
            <h2 className="saios-panel-title">🎹 小节与音符编排器 ({totalBars} 小节 · {activeNotes.length} 音符)</h2>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" onClick={handleAddBar} className="saios-btn-ghost is-sm">
                <Plus size={11} /> +1 小节
              </button>
              <button type="button" disabled={activeNotes.length <= 4} onClick={handleTrimBar} className="saios-btn-ghost is-sm">
                -1 小节
              </button>
              {activeTrack && (
                <button type="button" onClick={() => void handleSaveTrack()} className="saios-btn-primary is-sm">
                  <Save size={12} /> 保存
                </button>
              )}
            </div>
          </div>

          {activeTrack && (
            <>
              <div className="saios-grid-2" style={{ gap: 8 }}>
                <input
                  aria-label="曲目标题"
                  value={activeTrack.title}
                  onChange={(e) => patchActive({ title: e.target.value })}
                  placeholder="曲目标题"
                  className="saios-input"
                />
                <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                  <span style={{ color: "var(--saios-muted)", whiteSpace: "nowrap" }}>BPM</span>
                  <input
                    type="number"
                    min={40}
                    max={220}
                    value={activeTrack.bpm}
                    onChange={(e) => {
                      const nextBpm = Math.max(40, Math.min(220, Number(e.target.value) || 96));
                      patchActive({
                        bpm: nextBpm,
                        durationSec: Math.round(calcTrackDurationSec(activeTrack.notes.length, nextBpm)),
                      });
                    }}
                    className="saios-input"
                  />
                </label>
              </div>

              {/* 按小节渲染 4/4 步进网格 */}
              <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 300, overflowY: "auto", paddingRight: 2 }}>
                {Array.from({ length: totalBars }, (_, bIdx) => {
                  const barNum = bIdx + 1;
                  const secLabel = sectionLabelForBar(activeSections, barNum);
                  const barNotes = activeNotes.slice(bIdx * 4, bIdx * 4 + 4);
                  const isFocusedBar = focusedBarNum === barNum;
                  return (
                    <div
                      key={barNum}
                      className="saios-subcard"
                      style={{
                        padding: 8,
                        gap: 6,
                        borderColor: isFocusedBar ? "var(--saios-cyan)" : undefined,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11 }}>
                        <strong style={{ color: "#cfe4ff" }}>
                          第 {barNum} 小节 {secLabel ? `· ${secLabel}` : ""}
                          {isFocusedBar && <span className="saios-tag is-cyan" style={{ marginLeft: 6 }}>当前定位</span>}
                        </strong>
                        <span style={{ color: "var(--saios-muted)" }}>点击音符试听，用 +/- 调音高</span>
                      </div>
                      <div className="saios-grid-4" style={{ gap: 6 }}>
                        {barNotes.map((midi, offset) => {
                          const globalIdx = bIdx * 4 + offset;
                          const isCurrent = playing && stepIdx === globalIdx;
                          return (
                            <div
                              key={globalIdx}
                              style={{
                                padding: 6,
                                borderRadius: 8,
                                border: isCurrent ? "1px solid var(--saios-cyan)" : "1px solid var(--saios-line)",
                                background: isCurrent ? "rgb(14 116 144 / 42%)" : "rgb(6 15 37 / 78%)",
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                gap: 4,
                              }}
                            >
                              <button
                                type="button"
                                onClick={() => {
                                  stepRef.current = globalIdx;
                                  setStepIdx(globalIdx);
                                  playSingleNote(midi, 260);
                                }}
                                style={{
                                  background: "none",
                                  border: 0,
                                  color: "#fff",
                                  fontWeight: 700,
                                  fontSize: 13,
                                  cursor: "pointer",
                                }}
                              >
                                {midiToNoteName(midi)}
                              </button>
                              <div style={{ fontSize: 10, color: "var(--saios-muted)" }}>MIDI {midi}</div>
                              <div style={{ display: "flex", gap: 4 }}>
                                <button
                                  type="button"
                                  aria-label={`第${globalIdx + 1}拍降半音`}
                                  disabled={midi <= MIN_MIDI}
                                  onClick={() => updateNoteAt(globalIdx, midi - 1)}
                                  className="saios-btn-ghost is-sm"
                                  style={{ height: 20, padding: "0 6px", fontSize: 11 }}
                                >
                                  -
                                </button>
                                <button
                                  type="button"
                                  aria-label={`第${globalIdx + 1}拍升半音`}
                                  disabled={midi >= MAX_MIDI}
                                  onClick={() => updateNoteAt(globalIdx, midi + 1)}
                                  className="saios-btn-ghost is-sm"
                                  style={{ height: 20, padding: "0 6px", fontSize: 11 }}
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>编曲与配器说明（arrangement）</span>
                <input
                  value={activeTrack.arrangement || ""}
                  onChange={(e) => patchActive({ arrangement: e.target.value })}
                  placeholder="例如：C大调五声音阶钢琴分解和弦 + 柔和环境 Pad"
                  className="saios-input"
                  style={{ height: 30, fontSize: 12 }}
                />
              </label>

              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
                <span style={{ color: "var(--saios-muted)" }}>歌词与段落备注</span>
                <textarea
                  rows={4}
                  value={activeTrack.lyrics}
                  onChange={(e) => patchActive({ lyrics: e.target.value })}
                  placeholder="歌词 / 段落结构…"
                  className="saios-textarea"
                  style={{ fontSize: 12 }}
                />
              </label>
            </>
          )}
        </section>

        {/* 右栏：曲目库 */}
        <aside className="saios-panel">
          <h2 className="saios-panel-title">已保存曲目库 ({loading && tracks.length === 0 ? "…" : tracks.length})</h2>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 460, overflowY: "auto" }}>
            {tracks.map((t) => (
              <div
                key={t.id}
                onClick={() => {
                  setPlaying(false);
                  stepRef.current = 0;
                  setStepIdx(0);
                  setActiveId(t.id);
                  setDirty(false);
                }}
                className={`saios-subcard is-clickable ${activeTrack?.id === t.id ? "is-active" : ""}`}
                style={{ flexDirection: "row", alignItems: "center", gap: 10, cursor: "pointer" }}
              >
                <Disc3 size={18} style={{ color: "#7ea8ff", flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {t.title}
                  </div>
                  <div style={{ fontSize: 10.5, color: "var(--saios-muted)" }}>
                    {t.style} · {t.bpm} BPM · {calcTrackDurationSec(t.notes?.length ?? 0, t.bpm || 96)}s
                    {t.audioPath ? " · WAV 已就绪" : ""}
                  </div>
                </div>
                {tracks.length > 1 && (
                  <button
                    type="button"
                    aria-label="删除曲目"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(t.id);
                    }}
                    className="saios-btn-ghost is-icon is-danger"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
