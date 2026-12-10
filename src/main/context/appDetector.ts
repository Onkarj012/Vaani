import type { Settings } from "@shared/types";
import { nativeBridge } from "../nativeBridge";

const CASUAL_APPS = new Set([
  "com.tinyspeck.slackmacgap",
  "com.hnc.Discord",
  "com.apple.MobileSMS",
  "net.whatsapp.WhatsApp",
  "org.telegram.desktop",
  "ru.keepcoder.Telegram",
  "org.whispersystems.signal-desktop",
]);

export const EMAIL_APPS = new Set([
  "com.apple.mail",
  "com.superhuman.electron",
  "com.readdle.SparkDesktop",
  "com.readdle.smartemail-Mac",
  "com.mimestream.Mimestream",
  "com.microsoft.Outlook",
]);

const FORMAL_APPS = new Set([
  "com.apple.Notes",
  "com.microsoft.Word",
  "com.apple.Pages",
  "notion.id",
  "md.obsidian",
]);

const DEVELOPER_APPS = new Set([
  "com.microsoft.VSCode",
  "com.todesktop.230313mzl4w4u92",
  "com.t3tools.t3code",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "com.apple.dt.Xcode",
  "dev.warp.Warp-Stable",
  "com.mitchellh.ghostty",
  "com.panic.Nova",
  "dev.zed.Zed",
]);

export type AppContext = "casual" | "formal" | "developer" | "default";

export interface AppContextResult {
  appBundleId: string | null;
  appName: string | null;
  pid?: number | null;
  context: AppContext;
}

export function bundleIdToContext(bundleId: string | null): AppContext {
  if (!bundleId) return "default";
  if (CASUAL_APPS.has(bundleId)) return "casual";
  if (FORMAL_APPS.has(bundleId) || EMAIL_APPS.has(bundleId)) return "formal";
  if (DEVELOPER_APPS.has(bundleId)) return "developer";
  return "default";
}

export function resolveStylePreset(
  settings: Pick<Settings, "stylePreset" | "contextAwarenessEnabled">,
  appContext: AppContext,
  appBundleId: string | null,
  profileStylePreset?: Settings["stylePreset"],
): Settings["stylePreset"] {
  if (profileStylePreset !== undefined) return profileStylePreset;
  if (settings.stylePreset && settings.stylePreset !== "plain") return settings.stylePreset;
  if (settings.contextAwarenessEnabled) {
    if (appBundleId && EMAIL_APPS.has(appBundleId)) return "email";
    if (appContext === "developer") return "developer";
    if (appContext === "casual") return "casual";
    if (appContext === "formal") return "formal";
    return "plain";
  }
  return "plain";
}

export class AppDetector {
  getContext(): AppContextResult {
    try {
      const app = nativeBridge.getFrontmostApplication?.();
      const bundleId = app?.bundleId ?? null;
      return { appBundleId: bundleId, appName: app?.name ?? null, pid: app?.pid ?? null, context: bundleIdToContext(bundleId) };
    } catch {
      return { appBundleId: null, appName: null, context: "default" };
    }
  }
}
