import type { RecoveryReadiness } from "@shared/recoveryReadiness";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DictationEntry } from "@shared/types";
import type { RecoveryEntryView, RecoveryStorageUsage } from "@shared/recovery";

export function pollRecoveryReadiness(reload: () => Promise<void>): () => void {
  let pending = false;
  const timer = setInterval(() => {
    if (pending) return;
    pending = true;
    void reload().finally(() => { pending = false; });
  }, 500);
  return () => clearInterval(timer);
}

export interface HistoryReloadState { generation: number }

export async function loadHistoryData(
  state: HistoryReloadState,
  api: Pick<Window["vaani"], "getHistory" | "getRecoveryReadiness" | "getRecoveryEntries">,
  update: {
    loading: (value: boolean) => void;
    entries: (value: DictationEntry[]) => void;
    readiness: (value: RecoveryReadiness) => void;
    recoveryEntries: (value: RecoveryEntryView[]) => void;
  },
): Promise<void> {
  const generation = ++state.generation;
  update.loading(true);
  try {
    try {
      const entries = await api.getHistory();
      if (generation !== state.generation) return;
      if (Array.isArray(entries)) update.entries(entries);
    } catch {
      // Keep the previous list when history IPC fails.
    }
    try {
      const readiness = await api.getRecoveryReadiness();
      if (generation !== state.generation) return;
      if (readiness.state === "ready") {
        const entries = await api.getRecoveryEntries();
        if (generation !== state.generation) return;
        if (Array.isArray(entries)) update.recoveryEntries(entries);
      } else {
        update.recoveryEntries([]);
      }
      update.readiness(readiness);
    } catch {
      if (generation === state.generation) update.readiness({ state: "degraded", entryCount: null });
    }
  } finally {
    if (generation === state.generation) update.loading(false);
  }
}

export async function runRecoveryMutation(action: () => Promise<boolean>, reload: () => Promise<void>): Promise<void> {
  if (!await action()) throw new Error("Recovery action could not be completed. Try again.");
  await reload();
}

export function useHistory() {
  const [recoveryReadiness, setRecoveryReadiness] = useState<RecoveryReadiness>({ state: "initializing", entryCount: null });
  const [entries, setEntries] = useState<DictationEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [recoveryEntries, setRecoveryEntries] = useState<RecoveryEntryView[]>([]);
  const reloadState = useRef<HistoryReloadState>({ generation: 0 });

  const reload = useCallback(() => loadHistoryData(reloadState.current, window.vaani, {
    loading: setLoading,
    entries: setEntries,
    readiness: setRecoveryReadiness,
    recoveryEntries: setRecoveryEntries,
  }), []);

  useEffect(() => { void reload(); }, [reload]);

  useEffect(() => {
    if (recoveryReadiness.state !== "initializing") return;
    return pollRecoveryReadiness(reload);
  }, [recoveryReadiness.state, reload]);

  const updateEntry = useCallback(async (id: string, cleanedText: string) => {
    await window.vaani.updateHistoryEntry(id, cleanedText);
    await reload();
  }, [reload]);

  const deleteEntry = useCallback(async (id: string) => {
    await window.vaani.deleteEntry(id);
    await reload();
  }, [reload]);

  const reinjectEntry = useCallback(async (id: string) => {
    await window.vaani.reinjectEntry(id);
  }, []);

  const retryEntry = useCallback(async (id: string) => {
    await window.vaani.retryHistoryEntry(id);
    await reload();
  }, [reload]);

  const retryRecoveryTranscription = useCallback(
    (id: string) => runRecoveryMutation(() => window.vaani.retryRecoveryTranscription(id), reload),
    [reload],
  );
  const retryRecoveryFormatting = useCallback(
    (id: string) => runRecoveryMutation(() => window.vaani.retryRecoveryFormatting(id), reload),
    [reload],
  );
  const useRawRecoveryTranscript = useCallback(
    (id: string) => runRecoveryMutation(() => window.vaani.useRawRecoveryTranscript(id), reload),
    [reload],
  );
  const retryRecoveryInsertion = useCallback(
    (id: string) => runRecoveryMutation(() => window.vaani.retryRecoveryInsertion(id), reload),
    [reload],
  );
  const copyRecoveryEntry = useCallback((id: string) => window.vaani.copyRecoveryEntry(id), []);
  const playRecoveryAudio = useCallback((id: string) => window.vaani.playRecoveryAudio(id), []);
  const deleteRecoveryAudio = useCallback(async (id: string) => {
    const result = await window.vaani.deleteRecoveryAudio(id);
    await reload();
    return result;
  }, [reload]);
  const discardRecoveryEntry = useCallback(async (id: string) => {
    const result = await window.vaani.discardRecoveryEntry(id);
    await reload();
    return result;
  }, [reload]);
  const getRecoveryStorageUsage = useCallback(
    (): Promise<RecoveryStorageUsage> => window.vaani.getRecoveryStorageUsage(),
    [],
  );
  const cleanupRecoveryAudio = useCallback(async (): Promise<RecoveryStorageUsage> => {
    const result = await window.vaani.cleanupRecoveryAudio();
    await reload();
    return result;
  }, [reload]);
  const clearRecoveryAudio = useCallback(async (): Promise<RecoveryStorageUsage> => {
    const result = await window.vaani.clearRecoveryAudio();
    await reload();
    return result;
  }, [reload]);
  const clearAll = useCallback(async () => {
    await window.vaani.clearHistory();
    await reload();
  }, [reload]);

  return useMemo(() => ({
    entries,
    loading,
    reload,
    updateEntry,
    deleteEntry,
    reinjectEntry,
    retryEntry,
    recoveryEntries,
    recoveryReadiness,
    retryRecoveryTranscription,
    retryRecoveryFormatting,
    useRawRecoveryTranscript,
    retryRecoveryInsertion,
    copyRecoveryEntry,
    playRecoveryAudio,
    deleteRecoveryAudio,
    discardRecoveryEntry,
    getRecoveryStorageUsage,
    cleanupRecoveryAudio,
    clearRecoveryAudio,
    clearAll,
  }), [
    entries,
    loading,
    reload,
    updateEntry,
    deleteEntry,
    reinjectEntry,
    retryEntry,
    recoveryEntries,
    recoveryReadiness,
    retryRecoveryTranscription,
    retryRecoveryFormatting,
    useRawRecoveryTranscript,
    retryRecoveryInsertion,
    copyRecoveryEntry,
    playRecoveryAudio,
    deleteRecoveryAudio,
    discardRecoveryEntry,
    getRecoveryStorageUsage,
    cleanupRecoveryAudio,
    clearRecoveryAudio,
    clearAll,
  ]);
}
