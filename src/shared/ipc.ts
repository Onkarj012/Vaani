export const enum IpcChannel {
  // Dictation lifecycle
  DictationState = "dictation:state",
  GetDictationState = "dictation:get-state",
  AudioLevel = "dictation:audio-level",
  SubmitAudioClip = "dictation:submit-audio",
  SubmitSpeechSegment = "dictation:submit-speech-segment",
  RecorderReady = "dictation:recorder-ready",
  RecorderStarted = "dictation:recorder-started",
  ReportAudioFrame = "dictation:report-audio-frame",
  RecorderFailure = "dictation:recorder-failure",
  RecorderSuspended = "dictation:recorder-suspended",
  PrepareRecordingInput = "dictation:prepare-recording-input",
  RestoreRecordingInput = "dictation:restore-recording-input",
  GetRecorderConfig = "dictation:get-recorder-config",
  ListAudioInputDevices = "dictation:list-audio-input-devices",
  RecorderConfigChanged = "dictation:recorder-config-changed",
  StartRecording = "dictation:start-recording",
  StopRecording = "dictation:stop-recording",
  AbortRecording = "dictation:abort-recording",
  SuspendRecording = "dictation:suspend-recording",
  ResumeRecording = "dictation:resume-recording",
  PauseCapture = "dictation:pause-capture",
  ResumeCapture = "dictation:resume-capture",

  // History
  GetHistory = "history:get",
  UpdateHistoryEntry = "history:update",
  ReinjectEntry = "history:reinject",
  RetryHistoryEntry = "history:retry",
  GetDictationTrace = "history:get-trace",
  ExportBugReport = "history:export-bug-report",
  DeleteEntry = "history:delete",
  ClearHistory = "history:clear",
  CopyText = "clipboard:copy-text",
  CopyRecoveryEntry = "recovery:copy-entry",
  GetRecoveryReadiness = "recovery:get-readiness",
  GetRecoveryEntries = "recovery:get-entries",
  RetryRecoveryTranscription = "recovery:retry-transcription",
  RetryRecoveryFormatting = "recovery:retry-formatting",
  UseRawRecoveryTranscript = "recovery:use-raw-transcript",
  RetryRecoveryInsertion = "recovery:retry-insertion",
  PlayRecoveryAudio = "recovery:play-audio",
  DeleteRecoveryAudio = "recovery:delete-audio",
  DiscardRecoveryEntry = "recovery:discard-entry",
  GetRecoveryStorageUsage = "recovery:get-storage-usage",
  CleanupRecoveryAudio = "recovery:cleanup-audio",
  ClearRecoveryAudio = "recovery:clear-audio",
  GetRecoveryRestored = "recovery:get-restored",

  // Settings
  GetSettings = "settings:get",
  UpdateSettings = "settings:update",
  SettingsChanged = "settings:changed",
  SetHotkeyCapture = "hotkeys:set-capture",

  // Navigation
  Navigation = "app:navigate",

  // Dictionary
  ShowDictionaryPrompt = "dictionary:show-prompt",
  PurgeAutoSuggestedCorrections = "dictionary:purge-auto-suggested",

  // macOS permissions
  GetPermissionStatus = "permissions:get-status",
  RequestMicrophonePermission = "permissions:request-microphone",
  RequestAccessibilityPermission = "permissions:request-accessibility",
  OpenPermissionSettings = "permissions:open-settings",
  PermissionStatusPush = "permissions:status-push",

  // App lifecycle / diagnostics
  RendererReady = "app:renderer-ready",
  RendererError = "app:renderer-error",
  RelaunchApp = "app:relaunch",

  // Phase 1: Providers
  TestApiKey = "providers:test-api-key",
  SetProviderApiKey = "providers:set-api-key",
  ClearProviderApiKey = "providers:clear-api-key",
  GetProviderStatus = "providers:get-status",

  // Updater notifications
  UpdateNotification = "updater:notification",
  CheckForUpdates = "updater:check",
  GetUpdateStatus = "updater:get-status",
  QuitAndInstall = "updater:quit-and-install",
  OpenReleasesPage = "updater:open-releases",

  // App info
  GetAppVersion = "app:get-version",

  // Demo transcription
  DemoTranscribe = "demo:transcribe",

  // Local Whisper model management
  WhisperListModels = "whisper:list-models",
  WhisperLoadModel = "whisper:load-model",
  WhisperFreeModel = "whisper:free-model",
  WhisperIsModelLoaded = "whisper:is-model-loaded",
}
