import { app } from "electron";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { APP_DATA_DIR } from "@shared/defaults";

const TEST_DATA_DIR = ".vaani-test";

/** True in "Vaani Test". Vite fixes the value at build time, so reopening the app can't lose it. */
export function isTestBuild(): boolean {
  return process.env.VAANI_TEST_BUILD === "1";
}

/** A path inside Vaani's data folder. */
export function dataPath(...parts: string[]): string {
  return join(app.getPath("home"), isTestBuild() ? TEST_DATA_DIR : APP_DATA_DIR, ...parts);
}

export function startupLogPath(): string {
  return isTestBuild() ? dataPath("vaani-startup.log") : join(tmpdir(), "vaani-startup.log");
}

export function defaultRecordingsPath(): string {
  return isTestBuild() ? dataPath("recordings") : join(homedir(), "Documents", "Vaani Recordings");
}
