import type { ComicPanel, ComicProject } from "../../saios-api";

export const COMIC_PANELS_PER_PAGE = 4;

/** 规范化分格显示编号（1..N），保证删除、新增或重排后编号与页序立刻一致。 */
export function normalizeComicPanels(panels: ComicPanel[]): ComicPanel[] {
  return panels.map((p, idx) => ({ ...p, index: idx + 1 }));
}

/** 按稳定 ID 删除分格并重算显示编号。 */
export function deleteComicPanelById(panels: ComicPanel[], panelId: string): ComicPanel[] {
  if (panels.length <= 1) return panels;
  return normalizeComicPanels(panels.filter((p) => p.id !== panelId));
}

/** 按稳定 ID 上下移动分格并重算显示编号。 */
export function moveComicPanelById(panels: ComicPanel[], panelId: string, delta: -1 | 1): ComicPanel[] {
  const idx = panels.findIndex((p) => p.id === panelId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= panels.length) return panels;
  const copy = [...panels];
  const [item] = copy.splice(idx, 1);
  copy.splice(target, 0, item);
  return normalizeComicPanels(copy);
}

/** 计算指定分格当前所在的 1-based 页码与页内格序。 */
export function locateComicPanelPage(
  panels: ComicPanel[],
  panelId: string,
  panelsPerPage = COMIC_PANELS_PER_PAGE,
): { page: number; slotInPage: number } | null {
  const idx = panels.findIndex((p) => p.id === panelId);
  if (idx < 0) return null;
  return {
    page: Math.floor(idx / panelsPerPage) + 1,
    slotInPage: (idx % panelsPerPage) + 1,
  };
}

/**
 * 仅将单格生成/挂起恢复的图像路径回填到最新工程的对应分格 ID，
 * 绝不覆盖等待期间用户对其他分格或本分格对白/画面描述的未保存编辑。
 */
export function patchComicPanelImage(
  latestProject: ComicProject,
  panelId: string,
  imagePath: string,
): ComicProject {
  return {
    ...latestProject,
    panels: latestProject.panels.map((p) =>
      p.id === panelId ? { ...p, imagePath } : p,
    ),
  };
}
