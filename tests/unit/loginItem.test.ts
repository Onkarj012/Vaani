import { describe, expect, it, vi } from "vitest";
import type { LoginItemSettings } from "electron";
import { registerSavedLaunchAtLogin, setLaunchAtLogin } from "@main/loginItem";

function fakeApp(status: string, isPackaged = true) {
  return {
    isPackaged,
    getLoginItemSettings: () => ({ status }) as LoginItemSettings,
    setLoginItemSettings: vi.fn(),
  };
}

describe("launch at login", () => {
  it.each([true, false])("passes %s on to macOS", (enabled) => {
    const app = fakeApp("not-registered");
    setLaunchAtLogin(app, enabled);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: enabled });
  });

  it("registers a saved preference macOS has never seen", () => {
    const app = fakeApp("not-registered");
    registerSavedLaunchAtLogin(app, true);
    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true });
  });

  it.each([["requires-approval", true], ["enabled", true], ["not-registered", false]])("leaves status %s with preference %s alone at startup", (status, enabled) => {
    const app = fakeApp(status);
    registerSavedLaunchAtLogin(app, enabled);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });

  it("never registers a development run", () => {
    const app = fakeApp("not-registered", false);
    setLaunchAtLogin(app, true);
    registerSavedLaunchAtLogin(app, true);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  });
});
