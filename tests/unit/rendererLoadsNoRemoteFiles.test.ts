import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The renderer must load fonts and other files from the app itself. A remote load delays
// first paint, and on a slow or blocked network it can hold up the dictation hotkey.
const RENDERER_ROOT = resolve("src/renderer");
const ABSOLUTE_REMOTE = /https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])[^\s"'`)<>]+/g;
const PROTOCOL_RELATIVE = /(?:href|src)\s*=\s*["']\/\/|url\(\s*["']?\/\/|@import\s+["']?\/\//g;

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("renderer HTML and CSS", () => {
  it("load nothing from an http(s) address except localhost", () => {
    const pages = filesUnder(RENDERER_ROOT).filter((file) => /\.(html|css)$/.test(file));
    expect(pages.length).toBeGreaterThan(0);

    const remote = pages.flatMap((file) => {
      const text = readFileSync(file, "utf8");
      const hits = [...(text.match(ABSOLUTE_REMOTE) ?? []), ...(text.match(PROTOCOL_RELATIVE) ?? [])];
      return hits.map((hit) => `${relative(resolve("."), file)}: ${hit}`);
    });
    expect(remote).toEqual([]);
  });
});
