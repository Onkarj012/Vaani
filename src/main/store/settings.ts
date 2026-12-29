import { dataPath } from "@main/dataPaths";
import { DEFAULT_SETTINGS, STT_DEFAULT_VERSION, isHiddenProvider } from "@shared/defaults";
import { modelEntries, modelForProvider } from "@shared/modelList";
import type { Settings } from "@shared/types";
import { error } from "@main/log";
import { JsonFileReadError, readJsonFile, writeJsonFile } from "./base";

type StoredSettings = Partial<Settings> & {
  nativeCaptureOptIn?: boolean;
  preWarmMicOptIn?: boolean;
  failedAudioRetentionOptIn?: boolean;
};

const LEGACY_DEFAULT_FILLER_WORDS = [
  "um", "uh", "like", "basically", "you know", "sort of", "kind of", "actually", "literally",
];

// Fillers that shipped as defaults in old versions but delete real words far
// too often ("like", "kind of"...). Pruned from stored lists unless the user
// has explicitly edited their filler list since the flag was introduced.
const LEGACY_AGGRESSIVE_FILLERS = new Set(
  LEGACY_DEFAULT_FILLER_WORDS.filter((word) => word !== "um" && word !== "uh"),
);

export function pruneLegacyFillerWords(fillerWords: unknown, customized: boolean | undefined): string[] | null {
  if (customized || !Array.isArray(fillerWords)) return null;
  const pruned = fillerWords
    .filter((word): word is string => typeof word === "string")
    .filter((word) => !LEGACY_AGGRESSIVE_FILLERS.has(word.toLowerCase().trim()));
  return pruned.length === fillerWords.length ? null : pruned;
}

export class SettingsStore {
  private cached: Settings | null = null;
  private readonly filePath: string;
  private pendingWrite: Promise<void> = Promise.resolve();
  private nativeCaptureOptedIn = false;
  private preWarmMicOptedIn = false;
  private failedAudioRetentionOptedIn = false;
  private readError: JsonFileReadError | null = null;
  private onChange: (() => void) | null = null;

  constructor(filePath = dataPath("settings.json")) {
    this.filePath = filePath;
  }

  get(): Settings {
    if (this.cached) return this.cached;
    return { ...DEFAULT_SETTINGS };
  }

  private async load(): Promise<Settings> {
    const stored = await readJsonFile<StoredSettings>(this.filePath, {}, isPlainObject);
    const migrated = await this.migrateSettings(stored);
    this.nativeCaptureOptedIn = migrated.nativeCaptureOptIn === true;
    this.preWarmMicOptedIn = migrated.preWarmMicOptIn === true;
    this.failedAudioRetentionOptedIn = migrated.failedAudioRetentionOptIn === true;
    const publicSettings = { ...migrated };
    delete publicSettings.nativeCaptureOptIn;
    delete publicSettings.preWarmMicOptIn;
    delete publicSettings.failedAudioRetentionOptIn;
    this.cached = { ...DEFAULT_SETTINGS, ...publicSettings, theme: "aurora" };
    return this.cached;
  }

  private async migrateSettings(stored: StoredSettings): Promise<StoredSettings> {
    let changed = false;
    const next = { ...stored };

    // silenceThreshold 0.02 → 0.005 (pre-v1.0.4 users had broken audio)
    if (next.silenceThreshold !== undefined && next.silenceThreshold > 0.01 && next.silenceThreshold <= 0.025) {
      next.silenceThreshold = DEFAULT_SETTINGS.silenceThreshold;
      changed = true;
    }

    if (arraysEqual(next.fillerWords, LEGACY_DEFAULT_FILLER_WORDS)) {
      next.fillerWords = DEFAULT_SETTINGS.fillerWords;
      next.extraFillerWords = DEFAULT_SETTINGS.extraFillerWords;
      changed = true;
    }

    const prunedFillers = pruneLegacyFillerWords(next.fillerWords, next.fillerWordsCustomized);
    if (prunedFillers) {
      next.fillerWords = prunedFillers;
      changed = true;
    }

    if (next.captureBackend === "native" && next.nativeCaptureOptIn !== true) {
      next.captureBackend = DEFAULT_SETTINGS.captureBackend;
      changed = true;
    }

    // Unknown capture processing values fall back to the default processing.
    if (next.captureProcessing !== undefined && next.captureProcessing !== "default" && next.captureProcessing !== "unprocessed") {
      next.captureProcessing = DEFAULT_SETTINGS.captureProcessing;
      changed = true;
    }

    if (next.preWarmMic === true && next.preWarmMicOptIn !== true) {
      next.preWarmMic = DEFAULT_SETTINGS.preWarmMic;
      changed = true;
    }

    // Old builds defaulted this preference to true behind a disabled gate.
    // An inherited value is not consent to retain audio when recovery is enabled.
    if (next.retainFailedAudio === true && next.failedAudioRetentionOptIn !== true) {
      next.retainFailedAudio = false;
      changed = true;
    }

    // Retire hidden providers once, while preserving saved providers and their credentials.
    if ((next.sttDefaultVersion ?? 0) < STT_DEFAULT_VERSION) {
      if (isHiddenProvider(next.transcriptionProvider)) {
        next.transcriptionProvider = DEFAULT_SETTINGS.transcriptionProvider;
        next.transcriptionModel = DEFAULT_SETTINGS.transcriptionModel;
        changed = true;
      }
      next.sttDefaultVersion = STT_DEFAULT_VERSION;
      if (next.transcriptionProvider !== undefined) changed = true;
    }

    // Always Offline only ever routed to the hidden local provider, so it moves to Auto.
    if (next.offlineMode === "always-offline") {
      next.offlineMode = DEFAULT_SETTINGS.offlineMode;
      changed = true;
    }

    if (Array.isArray(next.appProfiles) && next.appProfiles.some((profile) => isHiddenProvider(profile.transcriptionProvider))) {
      next.appProfiles = next.appProfiles.map((profile) => isHiddenProvider(profile.transcriptionProvider)
        ? { ...profile, transcriptionProvider: DEFAULT_SETTINGS.transcriptionProvider }
        : profile);
      changed = true;
    }

    // Retired or unlisted models move to the provider's default. Files with no model settings are left alone.
    if (next.transcriptionProvider !== undefined || next.transcriptionModel !== undefined) {
      const transcriptionModel = modelForProvider("transcription", next.transcriptionProvider ?? DEFAULT_SETTINGS.transcriptionProvider, next.transcriptionModel ?? "");
      if (transcriptionModel !== next.transcriptionModel) {
        next.transcriptionModel = transcriptionModel;
        changed = true;
      }
    }

    // Cleanup moves to the default provider only when its saved provider or model is retired or missing.
    if ((next.formattingProvider !== undefined || next.formattingModel !== undefined) && !isListedCleanupChoice(next.formattingProvider, next.formattingModel)) {
      next.formattingProvider = DEFAULT_SETTINGS.formattingProvider;
      next.formattingModel = DEFAULT_SETTINGS.formattingModel;
      changed = true;
    }

    if (changed) {
      await writeJsonFile(this.filePath, next);
    }
    return next;
  }

  // Throws, changing nothing, while an unreadable settings file blocks saving.
  update(patch: Partial<Settings>): Settings {
    if (this.readError) throw this.readError;
    const next: Settings = { ...this.get(), ...patch, theme: "aurora" };
    if (patch.fillerWords !== undefined || patch.extraFillerWords !== undefined) {
      next.fillerWordsCustomized = true;
    }
    this.cached = next;
    const persisted: StoredSettings = { ...next };
    if (patch.captureBackend === "native") {
      this.nativeCaptureOptedIn = true;
    } else if (patch.captureBackend === "renderer") {
      this.nativeCaptureOptedIn = false;
    }
    if (this.nativeCaptureOptedIn && persisted.captureBackend === "native") {
      persisted.nativeCaptureOptIn = true;
    }
    if (patch.preWarmMic === true) {
      this.preWarmMicOptedIn = true;
    } else if (patch.preWarmMic === false) {
      this.preWarmMicOptedIn = false;
    }
    if (this.preWarmMicOptedIn && persisted.preWarmMic === true) {
      persisted.preWarmMicOptIn = true;
    }
    if (patch.retainFailedAudio !== undefined) {
      this.failedAudioRetentionOptedIn = patch.retainFailedAudio;
    }
    if (this.failedAudioRetentionOptedIn && persisted.retainFailedAudio) {
      persisted.failedAudioRetentionOptIn = true;
    }
    this.pendingWrite = this.pendingWrite
      .catch(() => undefined)
      .then(() => writeJsonFile(this.filePath, persisted));
    void this.pendingWrite.catch((err) => {
      error("settings", `Failed to persist settings to ${this.filePath}: ${err instanceof Error ? err.message : String(err)}`);
    });
    this.onChange?.();
    return next;
  }

  /** Called after every update, including ones the open window did not make. */
  setChangeListener(listener: () => void): void {
    this.onChange = listener;
  }

  // Why saving is blocked, or null when settings can be saved.
  saveBlockedReason(): string | null {
    return this.readError?.message ?? null;
  }

  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  // An unreadable file keeps defaults in memory and blocks writes until restart.
  async init(): Promise<void> {
    try {
      await this.load();
    } catch (err) {
      if (!(err instanceof JsonFileReadError)) throw err;
      this.readError = err;
    }
  }
}

// True when the provider lists this cleanup model. A missing provider never matches.
function isListedCleanupChoice(provider: string | undefined, model: string | undefined): boolean {
  return provider !== undefined && modelEntries("cleanup", provider).some((entry) => entry.modelId === model);
}

function isPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function arraysEqual(left: unknown, right: string[]): left is string[] {
  return Array.isArray(left) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index]);
}
