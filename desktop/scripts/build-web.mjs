// Builds the Counter, Inventory and Owner apps for the desktop app and copies
// them, with the desktop shell, into desktop/web:
//
//   web/shell/       sign-in screen and the app bar (from desktop/shell)
//   web/counter/     apps/counter built with relative paths
//   web/inventory/   apps/inventory
//   web/owner/       apps/owner
//
// All four are served from one address (seer://app/...), so they share one
// sign-in and one language / theme choice, exactly like one website.
import { execSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "..");
const repo = join(desktop, "..");
const web = join(desktop, "web");
const { normalizeServer } = createRequire(import.meta.url)("../server.js");

// SEER Control's address (where pharmacy codes are looked up), built into the
// installer. GitHub Actions passes it from the repo variable SEER_CONTROL_URL.
const controlRaw = (process.env.SEER_CONTROL_URL || "").trim();
const control = controlRaw ? normalizeServer(controlRaw) : null;
if (control && !control.ok) {
  console.error(`SEER_CONTROL_URL is not a usable address (${control.reason}): ${controlRaw}`);
  process.exit(1);
}

rmSync(web, { recursive: true, force: true });
mkdirSync(web, { recursive: true });

const run = (cmd, cwd) => {
  console.log(`> ${cmd}   (${cwd.replace(repo, ".")})`);
  execSync(cmd, { cwd, stdio: "inherit" });
};

// The shared code must match apps/shared/src in every app before building.
run("node shared/sync.mjs --check", join(repo, "apps"));

for (const app of ["counter", "inventory", "owner"]) {
  const dir = join(repo, "apps", app);
  if (!existsSync(join(dir, "node_modules"))) run("npm install --no-audit --no-fund", dir);
  run("npx tsc --noEmit", dir);
  run(`npx vite build --base=./ --emptyOutDir --outDir "${join(web, app)}"`, dir);
}

cpSync(join(desktop, "shell"), join(web, "shell"), { recursive: true });
// No pharmacy's server is built in: each PC is told its pharmacy once, and
// main.js hands its server to the shell and the apps as they load (/runtime-config.js).
if (control) {
  writeFileSync(join(web, "control.json"), `${JSON.stringify({ url: control.url })}\n`);
  console.log(`PCs are set up with a pharmacy code, looked up at ${control.url}`);
} else {
  console.log("No SEER_CONTROL_URL: PCs are set up with their pharmacy's server address.");
}
// The shell uses the apps' own design (seer.css as built by Vite).
const assets = join(web, "counter", "assets");
const css = readdirSync(assets).find((f) => f.endsWith(".css"));
cpSync(join(assets, css), join(web, "shell", "seer.css"));
console.log("desktop/web is ready");
