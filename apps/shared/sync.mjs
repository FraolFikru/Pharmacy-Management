#!/usr/bin/env node
// apps/shared/src is the ONE place for the code the three apps share: sign-in,
// live data and the offline sales queue, money and pricing maths, translations,
// the design (seer.css) and the common screens.
//
// Each app is deployed on its own (one Vercel project per folder), so it keeps
// a copy in its own src/. This script writes those copies:
//
//   node apps/shared/sync.mjs           copy apps/shared/src into counter, inventory and owner
//   node apps/shared/sync.mjs --check   fail if any copy differs (run by CI and the desktop build)
//
// Edit the file in apps/shared/src, never the copy: a copy starts with a
// "GENERATED" line and is overwritten by the next sync.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "src");
const APPS = ["counter", "inventory", "owner"];
const check = process.argv.includes("--check");

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

function header(rel) {
  const note = `GENERATED from apps/shared/src/${rel}. Edit it there, then run: node apps/shared/sync.mjs`;
  return rel.endsWith(".css") ? `/* ${note} */\n` : `// ${note}\n`;
}

// Line endings don't count: Git on Windows checks files out with CRLF.
const lf = (text) => text.replace(/\r\n/g, "\n");

let stale = 0;
for (const file of files(src)) {
  const rel = relative(src, file).split("\\").join("/");
  const want = header(rel) + lf(readFileSync(file, "utf8"));
  for (const app of APPS) {
    const dest = join(here, "..", app, "src", rel);
    const have = existsSync(dest) ? lf(readFileSync(dest, "utf8")) : null;
    if (have === want) continue;
    if (check) {
      console.error(`apps/${app}/src/${rel} differs from apps/shared/src/${rel}`);
      stale++;
    } else {
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, want);
      console.log(`wrote apps/${app}/src/${rel}`);
    }
  }
}
if (check && stale) {
  console.error(`\n${stale} shared file(s) out of date. Edit apps/shared/src, then run: node apps/shared/sync.mjs`);
  process.exit(1);
}
if (check) console.log("shared code: all copies match apps/shared/src");
