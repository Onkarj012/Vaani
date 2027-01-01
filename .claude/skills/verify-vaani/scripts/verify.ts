// Drives the real Vaani Test app the way a user does and saves proof. See ../SKILL.md.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { DictationEntry, DictationTrace, PermissionStatus } from "../../../../src/shared/types";

const ROOT = resolve(import.meta.dirname, "../../../..");
const APP = join(homedir(), "Applications", "Vaani Test.app");
const DATA = join(homedir(), ".vaani-test");
const TEST_APP = join(ROOT, "scripts", "test-app.sh");
const MAC = join(ROOT, "out", "verify", "mac");
const PORT = 9333;
const SENTENCE = "The quick brown fox jumps over the lazy dog.";
const PAGES = ["Dashboard", "History", "Snippets", "Dictionary", "Insights"];

const proofDir = join(ROOT, "out", "verify", new Date().toISOString().replace(/[:.]/g, "-"));
const failures: string[] = [];

function run(command: string, ...args: string[]): string {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

function check(name: string, passed: boolean, detail = ""): void {
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!passed) failures.push(name);
}

async function waitFor<T>(what: string, timeoutMs: number, read: () => T | undefined | false): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = read();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000} s waiting for ${what}.`);
}

function readJson<T>(file: string): T[] {
  const path = join(DATA, file);
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T[]) : [];
}

function newestSourceTime(dir = join(ROOT, "src")): number {
  return Math.max(...readdirSync(dir, { withFileTypes: true }).map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? newestSourceTime(path) : statSync(path).mtimeMs;
  }));
}

function buildMacHelper(): void {
  const source = join(import.meta.dirname, "mac.swift");
  if (!existsSync(MAC) || statSync(MAC).mtimeMs < statSync(source).mtimeMs) run("swiftc", "-O", source, "-o", MAC);
}

/** The app's main window, over Electron's debug port. */
class MainWindow {
  private nextId = 0;
  private constructor(private readonly socket: WebSocket) {}

  static async open(): Promise<MainWindow> {
    const pages = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()) as { url: string; webSocketDebuggerUrl: string }[];
    const page = pages.find((candidate) => candidate.url.includes("/main_window/"));
    if (!page) throw new Error("Vaani Test has no main window.");
    const socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
    return new MainWindow(socket);
  }

  private send<T>(method: string, params: object): Promise<T> {
    const id = ++this.nextId;
    return new Promise((done, failed) => {
      const onMessage = (event: MessageEvent): void => {
        const reply = JSON.parse(String(event.data)) as { id?: number; result?: T; error?: { message: string } };
        if (reply.id !== id) return;
        this.socket.removeEventListener("message", onMessage);
        if (reply.result) done(reply.result);
        else failed(new Error(reply.error?.message ?? `${method} failed`));
      };
      this.socket.addEventListener("message", onMessage);
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string): Promise<T> {
    const reply = await this.send<{ result: { value: T } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    return reply.result.value;
  }

  async openPage(name: string): Promise<string> {
    const clicked = await this.evaluate<boolean>(
      `(() => { const link = [...document.querySelectorAll("nav a, aside a")].find((a) => a.textContent.includes(${JSON.stringify(name)}) || a.title === ${JSON.stringify(name)} || a.ariaLabel === ${JSON.stringify(name)}); link?.click(); return !!link; })()`,
    );
    if (!clicked) throw new Error(`No sidebar link named ${name}.`);
    await sleep(800);
    return this.evaluate<string>("document.body.innerText");
  }

  async screenshot(name: string): Promise<void> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(proofDir, `${name}.png`), Buffer.from(data, "base64"));
  }

  close(): void {
    this.socket.close();
  }
}

function startApp(): void {
  const clip = join(proofDir, "spoken.wav");
  // The silence stands in for a person who waits for the overlay before speaking.
  run("say", "-v", "Samantha", "-o", clip, "--data-format=LEI16@48000", `[[slnc 2000]] ${SENTENCE}`);
  // Chromium's audio sandbox cannot read the clip, and then the microphone plays silence.
  run(TEST_APP, "start", `--remote-debugging-port=${PORT}`, "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${clip}%noloop`, "--disable-features=AudioServiceSandbox");
}

/** Answers "is this app worth driving?" before anything touches the screen. */
async function doctor(window: MainWindow): Promise<boolean> {
  const permissions = await window.evaluate<PermissionStatus>("window.vaani.getPermissionStatus()");
  check("app was built after the last source change", statSync(join(APP, "Contents/Resources/app.asar")).mtimeMs > newestSourceTime(), "else run scripts/test-app.sh build");
  check("Vaani Test has Microphone permission", permissions.microphone === "granted", permissions.microphone);
  check("Vaani Test has Accessibility permission", permissions.accessibility === "granted", permissions.accessibility);
  check("this terminal can read windows and take screenshots", run(MAC, "trusted").trim() === "true");
  return failures.length === 0;
}

function captureWindow(id: number, name: string): void {
  run("screencapture", "-x", "-o", `-l${id}`, join(proofDir, `${name}.png`));
}

function windowsOf(pid: string): { id: number; layer: number; title: string }[] {
  return JSON.parse(run(MAC, "windows", pid)) as { id: number; layer: number; title: string }[];
}

function pidOf(pattern: string): string | undefined {
  try {
    return run("pgrep", "-f", pattern).trim().split("\n")[0];
  } catch {
    return undefined;
  }
}

const OVERLAY_LAYER = 1000;
const words = (text: string): string => text.toLowerCase().replace(/[^a-z ]/g, "").trim();

/** Main path: hold the hotkey in TextEdit, speak, release, and the words appear once at the cursor. */
async function dictation(window: MainWindow): Promise<void> {
  const document = join(proofDir, `vaani-verify-${process.pid}.txt`);
  const title = basename(document);
  const textEditWasRunning = pidOf("/TextEdit.app/Contents/MacOS/TextEdit") !== undefined;
  const vaani = pidOf(`^${APP}/Contents/MacOS/Vaani`) ?? "";
  writeFileSync(document, "");
  run("open", "-a", "TextEdit", document);
  try {
    await waitFor("TextEdit to come to the front", 10_000, () => run(MAC, "front").trim() === "com.apple.TextEdit");
    await sleep(500);
    const clipboardBefore = run(MAC, "clipboard");

    const hotkey = spawn(MAC, ["hold", "6000"]);
    const released = new Promise((done) => hotkey.on("exit", done));
    await sleep(3_500);
    const overlay = windowsOf(vaani).find((candidate) => candidate.layer === OVERLAY_LAYER);
    check("overlay shows while speaking", overlay !== undefined);
    if (overlay) captureWindow(overlay.id, "1-overlay-while-speaking");
    await released;

    const trace = await waitFor("the dictation to finish", 30_000, () => readJson<DictationTrace>("dictation-traces.json").find((item) => item.completedAt));
    await sleep(1_000);
    const text = run(MAC, "text", title);
    const target = windowsOf(pidOf("/TextEdit.app/Contents/MacOS/TextEdit") ?? "").find((candidate) => candidate.title.startsWith(title));
    if (target) captureWindow(target.id, "2-text-in-textedit");

    check("the spoken words are in TextEdit exactly once", words(text) === words(SENTENCE), JSON.stringify(text));
    check("Vaani reports the text as inserted", trace.outcome === "verified", `${trace.outcome}${trace.userMessage ? `: ${trace.userMessage}` : ""}`);
    check("the clipboard is unchanged", run(MAC, "clipboard") === clipboardBefore);
    check("History saved the same text", readJson<DictationEntry>("history.json").some((entry) => entry.cleanedText.trim() === text.trim() && text.trim() !== ""));
    check("the History page shows it", text.trim() !== "" && (await window.openPage("History")).includes(text.trim()));
    await window.screenshot("3-history-page");
    if (trace.hotkeyReleasedAt && trace.completedAt) {
      console.log(`INFO  release to finished: ${Date.parse(trace.completedAt) - Date.parse(trace.hotkeyReleasedAt)} ms, ${trace.providerAttempts?.length ?? 0} speech request(s)`);
    }
  } finally {
    run(MAC, "close", "vaani-verify-");
    const textEdit = pidOf("/TextEdit.app/Contents/MacOS/TextEdit");
    if (!textEditWasRunning && textEdit) process.kill(Number(textEdit));
  }
}

async function main(): Promise<void> {
  const [command = "", page = ""] = process.argv.slice(2);
  if (!["doctor", "dictation"].includes(command) && !(command === "page" && PAGES.includes(page))) {
    console.error(`Usage: bun verify.ts doctor | dictation | page ${PAGES.join("|")}`);
    process.exit(2);
  }
  mkdirSync(proofDir, { recursive: true });
  buildMacHelper();
  startApp();
  try {
    const window = await MainWindow.open();
    const ready = await doctor(window);
    if (ready && command === "dictation") await dictation(window);
    if (ready && command === "page") {
      await window.openPage(page);
      // The sidebar always holds every page name, so only the page's own heading counts.
      const headings = await window.evaluate<string>('[...document.querySelectorAll("main h1, main h2")].map((h) => h.textContent).join(" | ")');
      check(`${page} page opens`, headings.includes(page), headings);
      await window.screenshot(page.toLowerCase());
    }
    window.close();
  } catch (error) {
    check("run finished", false, error instanceof Error ? error.message : String(error));
  } finally {
    run(TEST_APP, "stop");
  }
  console.log(`\n${failures.length === 0 ? "PASSED" : `FAILED: ${failures.join("; ")}`}\nProof: ${proofDir}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

await main();
