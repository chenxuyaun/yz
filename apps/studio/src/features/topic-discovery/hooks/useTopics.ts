import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyzeTopicWithAI } from "../services/topicAnalysisService";
import {
  buildManualTopic,
  loadAllTopics,
  saveTopicDiscoveryState,
  type CreateManualTopicInput,
  type TopicDiscoveryPersistedState,
} from "../services/topicService";
import type {
  Topic,
  TopicCategory,
  TopicSortBy,
  TopicSourceTab,
} from "../types/topic";

export interface UseTopicsFilters {
  sourceTab: TopicSourceTab;
  category: TopicCategory | "全部";
  searchInput: string;
  sortBy: TopicSortBy;
}

export function filterAndSortTopics(
  topics: Topic[],
  filters: {
    sourceTab: TopicSourceTab;
    category: TopicCategory | "全部";
    debouncedQuery: string;
    sortBy: TopicSortBy;
  },
): Topic[] {
  const q = filters.debouncedQuery.trim().toLowerCase();

  const filtered = topics.filter((topic) => {
    if (filters.sourceTab === "douyin" && topic.platform !== "douyin") return false;
    if (filters.sourceTab === "xiaohongshu" && topic.platform !== "xiaohongshu") return false;
    if (filters.sourceTab === "low-follower" && !topic.isLowFollowerViral) return false;
    if (filters.sourceTab === "hotspot" && !topic.isHotspot) return false;
    if (filters.sourceTab === "favorites" && !topic.collected) return false;

    if (filters.category !== "全部" && topic.category !== filters.category) return false;

    if (q) {
      const hay = [
        topic.title,
        topic.summary,
        topic.hook,
        topic.category,
        topic.authorName ?? "",
        topic.notes ?? "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (filters.sortBy) {
      case "favoriteRatio":
        return (b.favoriteRatio ?? -1) - (a.favoriteRatio ?? -1);
      case "likes":
        return (b.likes ?? -1) - (a.likes ?? -1);
      case "latest":
        return b.publishedAt - a.publishedAt;
      case "popularity":
      default:
        // 用户手动新建的排在综合热度最前或按综合热度降序
        if (a.sourceType === "manual" && b.sourceType !== "manual") return -1;
        if (b.sourceType === "manual" && a.sourceType !== "manual") return 1;
        return b.popularityScore - a.popularityScore;
    }
  });
}

export function useTopics() {
  const [topics, setTopics] = useState<Topic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [sourceTab, setSourceTab] = useState<TopicSourceTab>("all");
  const [category, setCategory] = useState<TopicCategory | "全部">("全部");
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [sortBy, setSortBy] = useState<TopicSortBy>("popularity");

  const persistedRef = useRef<TopicDiscoveryPersistedState>({
    version: 1,
    favoriteIds: [],
    manualTopics: [],
    deletedIds: [],
    analysisCache: {},
  });

  // 搜索防抖（220ms）
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(searchInput), 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { topics: loaded, state } = await loadAllTopics();
      persistedRef.current = state;
      setTopics(loaded);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载选题列表失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const persist = useCallback(async (nextState: TopicDiscoveryPersistedState) => {
    persistedRef.current = nextState;
    try {
      await saveTopicDiscoveryState(nextState);
    } catch {
      // 忽略写入失败以避免打断当前浏览，错误由调用方按需提示
    }
  }, []);

  const toggleFavorite = useCallback(
    async (topicId: string): Promise<boolean> => {
      const current = persistedRef.current;
      const exists = current.favoriteIds.includes(topicId);
      const nextFavs = exists
        ? current.favoriteIds.filter((id) => id !== topicId)
        : [topicId, ...current.favoriteIds];

      setTopics((prev) =>
        prev.map((t) => (t.id === topicId ? { ...t, collected: !exists } : t)),
      );
      await persist({ ...current, favoriteIds: nextFavs });
      return !exists;
    },
    [persist],
  );

  const createTopic = useCallback(
    async (input: CreateManualTopicInput): Promise<{ ok: boolean; topic?: Topic; error?: string }> => {
      const cleanTitle = input.title.trim();
      if (!cleanTitle) {
        return { ok: false, error: "选题标题不能为空" };
      }
      // 防重复创建：同名选题校验
      const dup = topics.find(
        (t) => t.title.trim().toLowerCase() === cleanTitle.toLowerCase(),
      );
      if (dup) {
        return { ok: false, error: "列表中已存在相同标题的选题，请勿重复创建" };
      }

      const nextTopic = buildManualTopic(input);
      const current = persistedRef.current;
      const nextState: TopicDiscoveryPersistedState = {
        ...current,
        manualTopics: [nextTopic, ...current.manualTopics],
        favoriteIds: current.favoriteIds.includes(nextTopic.id)
          ? current.favoriteIds
          : [nextTopic.id, ...current.favoriteIds],
      };

      setTopics((prev) => [nextTopic, ...prev]);
      await persist(nextState);
      return { ok: true, topic: nextTopic };
    },
    [persist, topics],
  );

  const deleteTopic = useCallback(
    async (topicId: string) => {
      const current = persistedRef.current;
      const nextState: TopicDiscoveryPersistedState = {
        ...current,
        manualTopics: current.manualTopics.filter((t) => t.id !== topicId),
        favoriteIds: current.favoriteIds.filter((id) => id !== topicId),
        deletedIds: current.deletedIds.includes(topicId)
          ? current.deletedIds
          : [...current.deletedIds, topicId],
      };
      setTopics((prev) => prev.filter((t) => t.id !== topicId));
      await persist(nextState);
    },
    [persist],
  );

  const runAnalysis = useCallback(
    async (topicId: string, forceRefresh = false) => {
      const target = topics.find((t) => t.id === topicId);
      if (!target) return;
      if (!forceRefresh && target.analysis && target.analysisStatus === "done") return;

      setTopics((prev) =>
        prev.map((t) =>
          t.id === topicId ? { ...t, analysisStatus: "analyzing", analysisError: null } : t,
        ),
      );

      try {
        const result = await analyzeTopicWithAI(target);
        setTopics((prev) =>
          prev.map((t) =>
            t.id === topicId
              ? { ...t, analysisStatus: "done", analysis: result, analysisError: null }
              : t,
          ),
        );
        const current = persistedRef.current;
        await persist({
          ...current,
          analysisCache: { ...current.analysisCache, [topicId]: result },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setTopics((prev) =>
          prev.map((t) =>
            t.id === topicId ? { ...t, analysisStatus: "error", analysisError: msg } : t,
          ),
        );
      }
    },
    [persist, topics],
  );

  const visibleTopics = useMemo(
    () =>
      filterAndSortTopics(topics, {
        sourceTab,
        category,
        debouncedQuery,
        sortBy,
      }),
    [topics, sourceTab, category, debouncedQuery, sortBy],
  );

  const clearAllFilters = useCallback(() => {
    setSourceTab("all");
    setCategory("全部");
    setSearchInput("");
    setDebouncedQuery("");
  }, []);

  const favoriteCount = useMemo(() => topics.filter((t) => t.collected).length, [topics]);

  return {
    topics,
    visibleTopics,
    loading,
    error,
    reload,
    sourceTab,
    setSourceTab,
    category,
    setCategory,
    searchInput,
    setSearchInput,
    sortBy,
    setSortBy,
    favoriteCount,
    toggleFavorite,
    createTopic,
    deleteTopic,
    runAnalysis,
    clearAllFilters,
  };
}
