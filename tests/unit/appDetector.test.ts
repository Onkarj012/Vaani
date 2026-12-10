import { describe, expect, it } from "vitest";
import { bundleIdToContext, resolveStylePreset } from "@main/context/appDetector";

describe("appDetector & resolveStylePreset", () => {
  it("maps casual, developer, email, and formal bundle IDs", () => {
    expect(bundleIdToContext("com.tinyspeck.slackmacgap")).toBe("casual");
    expect(bundleIdToContext("org.whispersystems.signal-desktop")).toBe("casual");
    expect(bundleIdToContext("com.todesktop.230313mzl4w4u92")).toBe("developer");
    expect(bundleIdToContext("com.t3tools.t3code")).toBe("developer");
    expect(bundleIdToContext("com.mitchellh.ghostty")).toBe("developer");
    expect(bundleIdToContext("dev.zed.Zed")).toBe("developer");
    expect(bundleIdToContext("com.apple.Notes")).toBe("formal");
    expect(bundleIdToContext("notion.id")).toBe("formal");
    expect(bundleIdToContext("md.obsidian")).toBe("formal");
    expect(bundleIdToContext("com.apple.mail")).toBe("formal");
    expect(bundleIdToContext("com.example.Unknown")).toBe("default");
  });

  it("enforces style precedence: profile > explicit global > contextAwareness > plain", () => {
    // Profile "plain" overrides explicit global "formal".
    expect(
      resolveStylePreset(
        { stylePreset: "formal", contextAwarenessEnabled: true },
        "casual",
        "com.tinyspeck.slackmacgap",
        "plain",
      ),
    ).toBe("plain");

    // Explicit non-plain global overrides contextAwareness app mapping.
    expect(
      resolveStylePreset(
        { stylePreset: "formal", contextAwarenessEnabled: true },
        "casual",
        "com.tinyspeck.slackmacgap",
      ),
    ).toBe("formal");

    // Context awareness off + plain global -> always "plain".
    expect(
      resolveStylePreset(
        { stylePreset: "plain", contextAwarenessEnabled: false },
        "developer",
        "com.t3tools.t3code",
      ),
    ).toBe("plain");
  });

  it("maps apps to styles when contextAwarenessEnabled is true and global stylePreset is plain", () => {
    const aware = { stylePreset: "plain" as const, contextAwarenessEnabled: true };

    expect(resolveStylePreset(aware, bundleIdToContext("com.tinyspeck.slackmacgap"), "com.tinyspeck.slackmacgap")).toBe("casual");
    expect(resolveStylePreset(aware, bundleIdToContext("com.todesktop.230313mzl4w4u92"), "com.todesktop.230313mzl4w4u92")).toBe("developer");
    expect(resolveStylePreset(aware, bundleIdToContext("com.t3tools.t3code"), "com.t3tools.t3code")).toBe("developer");
    expect(resolveStylePreset(aware, bundleIdToContext("com.apple.Notes"), "com.apple.Notes")).toBe("formal");

    for (const emailBundle of [
      "com.apple.mail",
      "com.superhuman.electron",
      "com.readdle.SparkDesktop",
      "com.readdle.smartemail-Mac",
      "com.mimestream.Mimestream",
      "com.microsoft.Outlook",
    ]) {
      expect(resolveStylePreset(aware, bundleIdToContext(emailBundle), emailBundle)).toBe("email");
    }

    expect(resolveStylePreset(aware, "default", "com.example.Unknown")).toBe("plain");
  });
});
