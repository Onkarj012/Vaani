import { afterEach, describe, expect, it, vi } from "vitest";
import { dataPath, defaultRecordingsPath, startupLogPath } from "@main/dataPaths";
import { CredentialsStore, MemoryCredentialBackend, ReadOnlyCredentialBackend } from "@main/store/credentials";

describe("data paths", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the user's data folder in a normal build", () => {
    vi.stubEnv("VAANI_TEST_BUILD", "");
    expect(dataPath("settings.json")).toBe("/tmp/vaani-test/home/.vaani/settings.json");
  });

  it("keeps everything a test build writes in its own folder", () => {
    vi.stubEnv("VAANI_TEST_BUILD", "1");
    for (const path of [dataPath("settings.json"), defaultRecordingsPath(), startupLogPath()]) {
      expect(path.startsWith("/tmp/vaani-test/home/.vaani-test/")).toBe(true);
    }
  });
});

describe("ReadOnlyCredentialBackend", () => {
  it("reads saved keys but never changes or deletes them", async () => {
    const saved = new MemoryCredentialBackend();
    await saved.set("groq", "real-key");
    await saved.set("openrouter", "real-key-2");
    const store = new CredentialsStore(new ReadOnlyCredentialBackend(saved));

    expect(await store.get("groq")).toBe("real-key");
    await store.set("groq", "changed");
    await store.delete("openrouter");

    expect(await store.get("groq")).toBe("changed");
    expect(await store.get("openrouter")).toBeNull();
    expect(await saved.get("groq")).toBe("real-key");
    expect(await saved.get("openrouter")).toBe("real-key-2");
  });
});
