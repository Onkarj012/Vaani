import type { App } from "electron";

type LoginItemApp = Pick<App, "isPackaged" | "getLoginItemSettings" | "setLoginItemSettings">;

// Applies a change the user just made to "Launch at login".
export function setLaunchAtLogin(app: LoginItemApp, enabled: boolean): void {
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled });
}

// Registers a saved "on" that macOS has never seen. Older versions only stored the setting.
// If the user turned Vaani off in System Settings, macOS reports "requires-approval" and it stays off.
export function registerSavedLaunchAtLogin(app: LoginItemApp, enabled: boolean): void {
  if (!enabled || !app.isPackaged) return;
  const { status } = app.getLoginItemSettings();
  if (status === "not-registered" || status === "not-found") setLaunchAtLogin(app, true);
}
