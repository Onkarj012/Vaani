import { useCallback, useEffect, useRef, useState } from "react";
import { createLatestResponse } from "@renderer/lib/latestResponse";
import type { Settings } from "@shared/types";
import { DEFAULT_SETTINGS } from "@shared/defaults";

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);

  const latest = useRef(createLatestResponse()).current;
  // Counted apart from `latest`: main announces each save, so a reload often overtakes its response.
  const newestSave = useRef(0);

  const apply = useCallback((next: Settings) => {
    setSettings(next);
    setLoading(false);
  }, []);

  const reload = useCallback(async () => {
    try {
      await latest.run(() => window.vaani.getSettings(), apply);
    } catch {
      setLoading(false); // use defaults
    }
  }, [latest, apply]);

  // Main also changes settings, for example when an overlay suggestion is accepted.
  // Saving over a stale copy here would delete those changes.
  useEffect(() => {
    void reload();
    return window.vaani.onSettingsChanged(() => void reload());
  }, [reload]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    const save = ++newestSave.current;
    try {
      await latest.run(() => window.vaani.updateSettings(patch), apply);
      if (save === newestSave.current) setSaveError(null);
    } catch (err) {
      if (save === newestSave.current) setSaveError(readableIpcError(err));
      void reload();
    }
  }, [latest, apply, reload]);

  const dismissSaveError = useCallback(() => setSaveError(null), []);

  return { settings, loading, updateSettings, reload, saveError, dismissSaveError };
}

// Electron prefixes main-process errors with "Error invoking remote method ...: Error: ".
function readableIpcError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}
