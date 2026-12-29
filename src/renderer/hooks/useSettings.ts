import { useCallback, useEffect, useRef, useState } from "react";
import type { Settings } from "@shared/types";
import { DEFAULT_SETTINGS } from "@shared/defaults";

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [saveError, setSaveError] = useState<string | null>(null);

  const latestReload = useRef(0);

  const reload = useCallback(async () => {
    const id = ++latestReload.current;
    try {
      const s = await window.vaani.getSettings();
      if (id === latestReload.current) setSettings(s);
    } catch {
      /* use defaults */
    } finally {
      setLoading(false);
    }
  }, []);

  // Main also changes settings, for example when an overlay suggestion is accepted.
  // Saving over a stale copy here would delete those changes.
  useEffect(() => {
    void reload();
    return window.vaani.onSettingsChanged(() => void reload());
  }, [reload]);

  const updateSettings = useCallback(async (patch: Partial<Settings>) => {
    try {
      const updated = await window.vaani.updateSettings(patch);
      setSettings(updated);
      setSaveError(null);
    } catch (err) {
      setSaveError(readableIpcError(err));
    }
  }, []);

  const dismissSaveError = useCallback(() => setSaveError(null), []);

  return { settings, loading, updateSettings, reload, saveError, dismissSaveError };
}

// Electron prefixes main-process errors with "Error invoking remote method ...: Error: ".
function readableIpcError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}
