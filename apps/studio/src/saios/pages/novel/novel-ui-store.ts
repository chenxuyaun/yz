import { create } from "zustand";
import type {
  NovelDepthMode,
  NovelEditorLayoutMode,
  NovelRightTab,
  NovelWorkspaceMode,
} from "./novel-types";

function readWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    return v >= min && v <= max ? v : fallback;
  } catch {
    return fallback;
  }
}

interface NovelUiState {
  depthMode: NovelDepthMode;
  workspaceMode: NovelWorkspaceMode;
  layoutMode: NovelEditorLayoutMode;
  rightTab: NovelRightTab;
  leftWidth: number;
  rightWidth: number;
  showCmdPalette: boolean;
  showCockpit: boolean;
  showStylePrefs: boolean;
  showFindReplace: boolean;
  showOutlinePanel: boolean;
  showAdvancedAi: boolean;

  setDepthMode: (mode: NovelDepthMode) => void;
  setWorkspaceMode: (mode: NovelWorkspaceMode) => void;
  setLayoutMode: (
    mode: NovelEditorLayoutMode | ((v: NovelEditorLayoutMode) => NovelEditorLayoutMode),
  ) => void;
  setRightTab: (tab: NovelRightTab) => void;
  setLeftWidth: (w: number) => void;
  setRightWidth: (w: number) => void;
  setShowCmdPalette: (open: boolean | ((v: boolean) => boolean)) => void;
  setShowCockpit: (open: boolean | ((v: boolean) => boolean)) => void;
  setShowStylePrefs: (open: boolean | ((v: boolean) => boolean)) => void;
  setShowFindReplace: (open: boolean | ((v: boolean) => boolean)) => void;
  setShowOutlinePanel: (open: boolean | ((v: boolean) => boolean)) => void;
  setShowAdvancedAi: (open: boolean | ((v: boolean) => boolean)) => void;
}

export const useNovelUiStore = create<NovelUiState>((set) => ({
  depthMode: "standard",
  workspaceMode: "studio",
  layoutMode: "standard",
  rightTab: "assist",
  leftWidth: readWidth("yuncai:novel:leftWidth", 272, 210, 420),
  rightWidth: readWidth("yuncai:novel:rightWidth", 340, 260, 480),
  showCmdPalette: false,
  showCockpit: false,
  showStylePrefs: false,
  showFindReplace: false,
  showOutlinePanel: false,
  showAdvancedAi: false,

  setDepthMode: (depthMode) =>
    set((s) => ({
      depthMode,
      workspaceMode: depthMode === "light" ? "studio" : s.workspaceMode,
    })),
  setWorkspaceMode: (workspaceMode) => set({ workspaceMode }),
  setLayoutMode: (v) =>
    set((s) => ({ layoutMode: typeof v === "function" ? v(s.layoutMode) : v })),
  setRightTab: (rightTab) => set({ rightTab }),
  setLeftWidth: (w) => {
    const clamped = Math.min(420, Math.max(210, w));
    try {
      localStorage.setItem("yuncai:novel:leftWidth", String(clamped));
    } catch {
      // ignore
    }
    set({ leftWidth: clamped });
  },
  setRightWidth: (w) => {
    const clamped = Math.min(480, Math.max(260, w));
    try {
      localStorage.setItem("yuncai:novel:rightWidth", String(clamped));
    } catch {
      // ignore
    }
    set({ rightWidth: clamped });
  },
  setShowCmdPalette: (v) =>
    set((s) => ({ showCmdPalette: typeof v === "function" ? v(s.showCmdPalette) : v })),
  setShowCockpit: (v) =>
    set((s) => ({ showCockpit: typeof v === "function" ? v(s.showCockpit) : v })),
  setShowStylePrefs: (v) =>
    set((s) => ({ showStylePrefs: typeof v === "function" ? v(s.showStylePrefs) : v })),
  setShowFindReplace: (v) =>
    set((s) => ({ showFindReplace: typeof v === "function" ? v(s.showFindReplace) : v })),
  setShowOutlinePanel: (v) =>
    set((s) => ({ showOutlinePanel: typeof v === "function" ? v(s.showOutlinePanel) : v })),
  setShowAdvancedAi: (v) =>
    set((s) => ({ showAdvancedAi: typeof v === "function" ? v(s.showAdvancedAi) : v })),
}));
