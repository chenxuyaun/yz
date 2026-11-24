import { useState } from "react";
import { SaiosShell } from "./SaiosShell";
import type { SaiosPageId } from "./saios-types";
import { SaiosHomePage } from "./pages/SaiosHomePage";
import { SaiosDialoguePage } from "./pages/SaiosDialoguePage";
import { SaiosImagePage } from "./pages/SaiosImagePage";
import { SaiosVideoPage } from "./pages/SaiosVideoPage";
import { SaiosMusicPage } from "./pages/SaiosMusicPage";
import { SaiosComicPage } from "./pages/SaiosComicPage";
import { SaiosNovelPage } from "./pages/SaiosNovelPage";
import { SaiosCharacterPage } from "./pages/SaiosCharacterPage";
import { SaiosAgentPlazaPage } from "./pages/SaiosAgentPlazaPage";
import { SaiosToolMarketPage } from "./pages/SaiosToolMarketPage";
import { SaiosKnowledgePage } from "./pages/SaiosKnowledgePage";
import { SaiosTaskCenterPage } from "./pages/SaiosTaskCenterPage";
import { SaiosResourcePage } from "./pages/SaiosResourcePage";
import { SaiosSettingsPage } from "./pages/SaiosSettingsPage";

export function SaiosApp({
  initialPage = "home",
  onExitSaios,
}: {
  initialPage?: SaiosPageId;
  onExitSaios: () => void;
}) {
  const [history, setHistory] = useState<SaiosPageId[]>([initialPage]);
  const activePage = history[history.length - 1] ?? "home";

  const navigate = (page: SaiosPageId) => {
    setHistory((prev) => (prev[prev.length - 1] === page ? prev : [...prev, page]));
  };

  const goBack = () => {
    setHistory((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  };

  return (
    <SaiosShell
      activePage={activePage}
      onNavigate={navigate}
      onBack={goBack}
      onExitSaios={onExitSaios}
    >
      {activePage === "home" && <SaiosHomePage onNavigate={navigate} />}
      {activePage === "dialogue" && <SaiosDialoguePage />}
      {activePage === "image" && <SaiosImagePage />}
      {activePage === "video" && <SaiosVideoPage />}
      {activePage === "music" && <SaiosMusicPage />}
      {activePage === "comic" && <SaiosComicPage />}
      {activePage === "novel" && <SaiosNovelPage />}
      {activePage === "character" && <SaiosCharacterPage />}
      {activePage === "agents" && <SaiosAgentPlazaPage />}
      {activePage === "tools" && <SaiosToolMarketPage />}
      {activePage === "knowledge" && <SaiosKnowledgePage />}
      {activePage === "tasks" && <SaiosTaskCenterPage />}
      {activePage === "resources" && <SaiosResourcePage />}
      {activePage === "settings" && <SaiosSettingsPage />}
    </SaiosShell>
  );
}
