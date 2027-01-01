// Moves each entry in decisions.md to its own file in decisions/.
// Usage: bun scripts/split-decisions.ts [other decisions.md]   A file you name is only read, never changed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const INBOX = "decisions.md";
const FOLDER = "decisions";
const source = process.argv[2] ?? INBOX;

const [header = "", ...entries] = readFileSync(source, "utf8").split(/^(?=## \d{4}-\d{2}-\d{2} — )/m);
const left: string[] = [];
let moved = 0;

for (const entry of entries) {
  const [heading = "", ...body] = entry.trim().split("\n");
  const [, date = "", title = ""] = heading.match(/^## (\d{4}-\d{2}-\d{2}) — (.+)$/) ?? [];
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").split("-").slice(0, 8).join("-");
  const file = join(FOLDER, `${date}-${slug}.md`);
  const text = `# ${title}\n\n${body.join("\n").trim()}\n`;
  if (!existsSync(file)) {
    writeFileSync(file, text);
    moved += 1;
  } else if (readFileSync(file, "utf8") !== text) {
    left.push(entry);
    console.error(`Left in place, ${file} already exists with different text: ${title}`);
  }
}

if (source === INBOX && entries.length > 0) writeFileSync(INBOX, [header.trimEnd(), ...left.map((entry) => entry.trim())].join("\n\n") + "\n");
console.log(`${entries.length} entries read, ${moved} new files.`);
process.exit(left.length > 0 ? 1 : 0);
