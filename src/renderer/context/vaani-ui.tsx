import type { RecoveryReadiness } from "@shared/recoveryReadiness";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";
import type { DictationEntry, DictationState, Settings, UpdateNotificationPayload } from "@shared/types";
import type { RecoveryEntryView, RecoveryStorageUsage } from "@shared/recovery";
import { useLocalDay } from "@renderer/hooks/useLocalDay";
import { buildResetSettingsPatch } from "@renderer/lib/settingsReset";
import {
  computeEntryFacts,
  countWords,
  createHistoryHaystack,
  deriveStats,
  deriveWeeklyActivity,
  formatHistoryTime,
  mapDictionaryItems,
  type DictionaryItemView,
  type StatsView,
  type WeeklyActivityView,
} from "@renderer/lib/historyDerivations";

export type ThemeId = "aurora";

export interface HistoryItemView {
  id: string;
  group: string;
  time: string;
  text: string;
  duration: string;
  wordCount: number;
  app: string;
  traceId: string | null;
  injectionStatus: DictationEntry["injectionStatus"];
  language: string | null;
  detectedLanguage: string | null;
}

export interface WordHistoryView {
  id: string;
  text: string;
  timestamp: string;
  duration: string;
  app: string;
}

export interface UserDictionaryView {
  word: string;
  replacement: string;
  category: "technical" | "brand" | "correction";
}

export interface SnippetView {
  trigger: string;
  content: string;
}

interface UpdateState {
  available: boolean;
  version: string;
  status: "idle" | "checking" | "available" | "downloading" | "ready" | "error";
  message?: string;
}

interface HistoryModel {
  entries: DictationEntry[];
  loading: boolean;
  reload: () => Promise<void>;
  updateEntry: (id: string, cleanedText: string) => Promise<void>;
  deleteEntry: (id: string) => Promise<void>;
  reinjectEntry: (id: string) => Promise<void>;
  retryEntry: (id: string) => Promise<void>;
  clearAll: () => Promise<void>;
  recoveryEntries: RecoveryEntryView[];
  recoveryReadiness: RecoveryReadiness;
  retryRecoveryTranscription: (id: string) => Promise<void>;
  retryRecoveryFormatting: (id: string) => Promise<void>;
  useRawRecoveryTranscript: (id: string) => Promise<void>;
  retryRecoveryInsertion: (id: string) => Promise<void>;
  copyRecoveryEntry: (id: string) => Promise<boolean>;
  playRecoveryAudio: (id: string) => Promise<boolean>;
  deleteRecoveryAudio: (id: string) => Promise<boolean>;
  discardRecoveryEntry: (id: string) => Promise<boolean>;
  getRecoveryStorageUsage: () => Promise<RecoveryStorageUsage>;
  cleanupRecoveryAudio: () => Promise<RecoveryStorageUsage>;
  clearRecoveryAudio: () => Promise<RecoveryStorageUsage>;
}

interface VaaniUiContextValue {
  theme: ThemeId;
  setTheme: (theme: ThemeId) => void;
  settings: Settings;
  settingsLoading: boolean;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  settingsSaveError: string | null;
  dismissSettingsSaveError: () => void;
  resetSettings: () => Promise<void>;
  historyLoading: boolean;
  historyEntries: DictationEntry[];
  historyItems: HistoryItemView[];
  wordHistory: WordHistoryView[];
  stats: StatsView;
  weeklyActivity: WeeklyActivityView[];
  dictionaryItems: DictionaryItemView[];
  userDictionary: UserDictionaryView[];
  snippets: SnippetView[];
  reloadHistory: () => Promise<void>;
  updateHistoryEntry: (id: string, cleanedText: string) => Promise<void>;
  deleteHistoryEntry: (id: string) => Promise<void>;
  reinjectHistoryEntry: (id: string) => Promise<void>;
  retryHistoryEntry: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;
  recoveryEntries: RecoveryEntryView[];
  recoveryReadiness: RecoveryReadiness;
  retryRecoveryTranscription: (id: string) => Promise<void>;
  retryRecoveryFormatting: (id: string) => Promise<void>;
  useRawRecoveryTranscript: (id: string) => Promise<void>;
  retryRecoveryInsertion: (id: string) => Promise<void>;
  copyRecoveryEntry: (id: string) => Promise<boolean>;
  playRecoveryAudio: (id: string) => Promise<boolean>;
  deleteRecoveryAudio: (id: string) => Promise<boolean>;
  discardRecoveryEntry: (id: string) => Promise<boolean>;
  getRecoveryStorageUsage: () => Promise<RecoveryStorageUsage>;
  cleanupRecoveryAudio: () => Promise<RecoveryStorageUsage>;
  clearRecoveryAudio: () => Promise<RecoveryStorageUsage>;
  copyHistoryEntry: (text: string) => Promise<void>;
  addDictionaryWord: (input: { word: string; replacement?: string; category?: string }) => Promise<void>;
  removeDictionaryWord: (word: string) => Promise<void>;
  addSnippet: (input: { trigger: string; content: string }) => Promise<void>;
  removeSnippet: (trigger: string) => Promise<void>;
  updateStatus: UpdateState;
  checkForUpdates: () => Promise<void>;
  restartAndInstall: () => Promise<void>;
}

const VaaniUiContext = createContext<VaaniUiContextValue | null>(null);
const VaaniDictationContext = createContext<DictationState>({ status: "idle" });

export function VaaniUiProvider({
  children,
  dictation,
  settings,
  settingsLoading,
  updateSettings,
  settingsSaveError,
  dismissSettingsSaveError,
  history
}: {
  children: ReactNode;
  dictation: DictationState;
  settings: Settings;
  settingsLoading: boolean;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  settingsSaveError: string | null;
  dismissSettingsSaveError: () => void;
  history: HistoryModel;
}) {
  // Aurora is the only theme. Older settings values are migrated transparently.
  const theme: ThemeId = "aurora";

  const setTheme = useCallback((nextTheme: ThemeId) => {
    void updateSettings({ theme: nextTheme });
  }, [updateSettings]);

  // Apply accent color CSS variable whenever settings.accentColor changes
  useEffect(() => {
    const color = settings.accentColor;
    if (color && /^#[0-9a-fA-F]{6}$/.test(color)) {
      document.documentElement.style.setProperty("--accent", color);
    }
  }, [settings.accentColor]);

  const [updateStatus, setUpdateStatus] = useState<UpdateState>({
    available: false,
    version: "",
    status: "idle",
  });

  useEffect(() => {
    const unsub = window.vaani.onUpdateNotification((payload: UpdateNotificationPayload) => {
      if (payload.status === "no-update") {
        setUpdateStatus({ available: false, version: payload.version ?? "", status: "idle" });
        return;
      }
      setUpdateStatus({
        available: payload.status === "downloading" || payload.status === "ready",
        version: payload.version ?? "",
        status: payload.status === "checking" ? "checking" : payload.status === "downloading" ? "downloading" : payload.status === "ready" ? "ready" : payload.status === "error" ? "error" : "idle",
        message: payload.message,
      });
    });
    // Hydrate from main-process cache so we never miss an event that fired before the renderer mounted
    void window.vaani.getUpdateStatus().then((cached) => {
      if (!cached || cached.status === "no-update") return;
      setUpdateStatus((prev) => {
        // Don't overwrite if a live event already updated us past idle
        if (prev.status !== "idle") return prev;
        return {
          available: cached.status === "downloading" || cached.status === "ready",
          version: cached.version ?? "",
          status: cached.status === "downloading" ? "downloading" : cached.status === "ready" ? "ready" : "idle",
          message: cached.message,
        };
      });
    });
    return unsub;
  }, []);

  const checkForUpdates = useCallback(async () => {
    setUpdateStatus((prev) => ({ ...prev, status: "checking" }));
    try {
      const result = await window.vaani.checkForUpdates();
      setUpdateStatus((prev) => {
        // If the IPC handler already transitioned the state past checking
        // (e.g. to downloading), don't overwrite it.
        if (prev.status !== "checking") return prev;
        return {
          available: result.available,
          version: result.version,
          status: result.available ? "available" : "idle",
          message: result.available ? `Vaani ${result.version} is available` : undefined,
        };
      });
    } catch (err) {
      setUpdateStatus({
        available: false,
        version: "",
        status: "error",
        message: err instanceof Error ? err.message : "Update check failed",
      });
    }
  }, []);

  const restartAndInstall = useCallback(async () => {
    await window.vaani.restartAndInstall();
  }, []);

  const resetSettings = useCallback(async () => {
    await updateSettings(buildResetSettingsPatch(settings));
  }, [settings.providerApiKeys, updateSettings]);

  const copyHistoryEntry = useCallback(async (text: string) => {
    await window.vaani.copyText(text);
  }, []);

  const addDictionaryWord = useCallback(async ({
    word,
    replacement
  }: {
    word: string;
    replacement?: string;
    category?: string;
  }) => {
    const spokenNorm = normalizeDictionaryValue(word.trim());
    if (!spokenNorm) return;
    const writtenNorm = normalizeDictionaryValue(replacement?.trim() || spokenNorm);
    const current = settings.customCorrections ?? [];
    const exists = current.findIndex((c) => c.spoken.toLowerCase() === spokenNorm.toLowerCase());
    const next = exists >= 0
      ? current.map((c, index) => index === exists ? { ...c, written: writtenNorm } : c)
      : [...current, { spoken: spokenNorm, written: writtenNorm, source: "manual" as const }];
    await updateSettings({ customCorrections: next });
  }, [settings.customCorrections, updateSettings]);

  const removeDictionaryWord = useCallback(async (spoken: string) => {
    const next = (settings.customCorrections ?? []).filter(
      (correction) => correction.spoken.toLowerCase() !== spoken.trim().toLowerCase()
    );
    await updateSettings({ customCorrections: next });
  }, [settings.customCorrections, updateSettings]);

  const addSnippet = useCallback(async ({
    trigger,
    content
  }: {
    trigger: string;
    content: string;
  }) => {
    const t = normalizeSnippetValue(trigger.trim());
    if (!t) return;
    const c = normalizeSnippetValue(content.trim());
    const current = settings.snippets ?? [];
    const exists = current.findIndex((s) => s.trigger.toLowerCase() === t.toLowerCase());
    const next = exists >= 0
      ? current.map((s, index) => index === exists ? { ...s, content: c } : s)
      : [...current, { trigger: t, content: c }];
    await updateSettings({ snippets: next });
  }, [settings.snippets, updateSettings]);

  const removeSnippet = useCallback(async (trigger: string) => {
    const next = (settings.snippets ?? []).filter(
      (s) => s.trigger.toLowerCase() !== trigger.trim().toLowerCase()
    );
    await updateSettings({ snippets: next });
  }, [settings.snippets, updateSettings]);

  const localDay = useLocalDay();

  // Derived views are memoized lazily on read so pages like History never pay for unused Home/Dictionary scans on reload.
  const value = useMemo<VaaniUiContextValue>(() => {
    let cachedHistoryItems: HistoryItemView[] | undefined;
    let cachedWordHistory: WordHistoryView[] | undefined;
    let cachedEntryFacts: ReturnType<typeof computeEntryFacts> | undefined;
    let cachedHistoryHaystack: string | undefined;
    let cachedStats: StatsView | undefined;
    let cachedWeeklyActivity: WeeklyActivityView[] | undefined;
    let cachedDictionaryItems: DictionaryItemView[] | undefined;
    let cachedUserDictionary: UserDictionaryView[] | undefined;
    let cachedSnippets: SnippetView[] | undefined;

    const getEntryFacts = () => (cachedEntryFacts ??= computeEntryFacts(history.entries));
    const getHistoryHaystack = () => (cachedHistoryHaystack ??= createHistoryHaystack(history.entries));

    return {
      theme,
      setTheme,
      settings,
      settingsLoading,
      updateSettings,
      settingsSaveError,
      dismissSettingsSaveError,
      resetSettings,
      historyLoading: history.loading,
      historyEntries: history.entries,
      get historyItems() {
        return (cachedHistoryItems ??= mapHistoryItems(history.entries));
      },
      get wordHistory() {
        return (cachedWordHistory ??= mapWordHistory(history.entries));
      },
      get stats() {
        return (cachedStats ??= deriveStats(getEntryFacts()));
      },
      get weeklyActivity() {
        return (cachedWeeklyActivity ??= deriveWeeklyActivity(getEntryFacts()));
      },
      get dictionaryItems() {
        return (cachedDictionaryItems ??= mapDictionaryItems(settings.customCorrections ?? [], getHistoryHaystack()));
      },
      get userDictionary() {
        return (cachedUserDictionary ??= mapUserDictionary(settings.customCorrections ?? []));
      },
      get snippets() {
        return (cachedSnippets ??= mapSnippets(settings.snippets ?? []));
      },
      reloadHistory: history.reload,
      updateHistoryEntry: history.updateEntry,
      deleteHistoryEntry: history.deleteEntry,
      reinjectHistoryEntry: history.reinjectEntry,
      retryHistoryEntry: history.retryEntry,
      clearHistory: history.clearAll,
      copyHistoryEntry,
      recoveryEntries: history.recoveryEntries,
      recoveryReadiness: history.recoveryReadiness,
      retryRecoveryTranscription: history.retryRecoveryTranscription,
      retryRecoveryFormatting: history.retryRecoveryFormatting,
      useRawRecoveryTranscript: history.useRawRecoveryTranscript,
      retryRecoveryInsertion: history.retryRecoveryInsertion,
      copyRecoveryEntry: history.copyRecoveryEntry,
      playRecoveryAudio: history.playRecoveryAudio,
      deleteRecoveryAudio: history.deleteRecoveryAudio,
      discardRecoveryEntry: history.discardRecoveryEntry,
      getRecoveryStorageUsage: history.getRecoveryStorageUsage,
      cleanupRecoveryAudio: history.cleanupRecoveryAudio,
      clearRecoveryAudio: history.clearRecoveryAudio,
      addDictionaryWord,
      removeDictionaryWord,
      addSnippet,
      removeSnippet,
      updateStatus,
      checkForUpdates,
      restartAndInstall,
    };
  }, [
    addDictionaryWord,
    addSnippet,
    checkForUpdates,
    copyHistoryEntry,
    history,
    localDay,
    removeDictionaryWord,
    removeSnippet,
    resetSettings,
    restartAndInstall,
    settings,
    settingsLoading,
    setTheme,
    theme,
    updateSettings,
    settingsSaveError,
    dismissSettingsSaveError,
    updateStatus,
  ]);

  return (
    <VaaniDictationContext.Provider value={dictation}>
      <VaaniUiContext.Provider value={value}>{children}</VaaniUiContext.Provider>
    </VaaniDictationContext.Provider>
  );
}

export function useVaaniDictation(): DictationState {
  return useContext(VaaniDictationContext);
}

export function useVaaniUi(): VaaniUiContextValue {
  const context = useContext(VaaniUiContext);
  if (!context) {
    throw new Error("useVaaniUi must be used within a VaaniUiProvider");
  }
  return context;
}

// Theme is now stored in settings on disk — no localStorage needed.

function normalizeDictionaryValue(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeSnippetValue(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function mapSnippets(snippets: Array<{ trigger: string; content: string }>): SnippetView[] {
  return snippets.map(({ trigger, content }) => ({
    trigger: trigger.trim(),
    content: content.trim()
  }));
}

export function mapHistoryItems(entries: DictationEntry[], now = new Date()): HistoryItemView[] {
  return [...entries]
    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
    .map((entry) => ({
      id: entry.id,
      group: groupForTimestamp(entry.timestamp, now),
      time: formatHistoryTime(entry.timestamp, now),
      text: entry.cleanedText,
      duration: formatShortDuration(entry.durationSeconds),
      wordCount: countWords(entry.cleanedText),
      app: normalizeAppName(entry.appName),
      traceId: entry.traceId ?? null,
      injectionStatus: entry.injectionStatus,
      language: entry.language ?? null,
      detectedLanguage: entry.detectedLanguage ?? null,
    }));
}

function mapWordHistory(entries: DictationEntry[]): WordHistoryView[] {
  return [...entries]
    .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
    .map((entry) => ({
      id: entry.id,
      text: entry.cleanedText,
      timestamp: formatTerminalTimestamp(entry.timestamp),
      duration: formatLongDuration(entry.durationSeconds),
      app: normalizeTerminalApp(entry.appName)
    }));
}

function mapUserDictionary(corrections: Array<{ spoken: string; written: string }>): UserDictionaryView[] {
  return corrections.map(({ spoken, written }) => ({
    word: spoken,
    replacement: written,
    category: "correction" as const
  }));
}

function formatShortDuration(durationSeconds: number): string {
  const totalSeconds = Math.max(0, Math.round(durationSeconds));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatLongDuration(durationSeconds: number): string {
  const totalSeconds = Math.max(0, Math.round(durationSeconds));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

const SHORT_MONTHS_UPPER = [
  "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
  "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
] as const;

function formatTerminalTimestamp(timestamp: string, now = new Date()): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Invalid Date";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  const dayUtc = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const daysAgo = (todayUtc - dayUtc) / 86_400_000;
  if (daysAgo === 0) return `${hh}:${mm}:${ss}`;
  if (daysAgo === 1) return `YESTERDAY_${hh}:${mm}`;
  return `${SHORT_MONTHS_UPPER[date.getMonth()]} ${date.getDate()}`;
}

function groupForTimestamp(timestamp: string, now = new Date()): string {
  const date = new Date(timestamp);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (isSameDay(date, now)) {
    return "Today";
  }
  if (isSameDay(date, yesterday)) {
    return "Yesterday";
  }

  const startOfWeek = startOfDay(new Date(now));
  startOfWeek.setDate(now.getDate() - 6);
  return date >= startOfWeek ? "This Week" : "Earlier";
}

function normalizeAppName(appName: string | null): string {
  return appName?.trim() || "Unknown";
}

function normalizeTerminalApp(appName: string | null): string {
  return normalizeAppName(appName).replace(/\s+/g, "_").toUpperCase();
}

function isSameDay(left: Date, right: Date): boolean {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
