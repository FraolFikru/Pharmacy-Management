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
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = join(here, "..");
const repo = join(desktop, "..");
const web = join(desktop, "web");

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
// The same API as the web apps: the cloud one unless VITE_API_URL says otherwise.
const apiUrl = (process.env.VITE_API_URL || "https://pharmacy-management-0dwy.onrender.com").replace(/\/$/, "");
writeFileSync(join(web, "shell", "config.js"), `window.SEER_API_URL = ${JSON.stringify(apiUrl)};\n`);
const indexFile = join(web, "shell", "index.html");
writeFileSync(indexFile, readFileSync(indexFile, "utf8").replace("__API_ORIGIN__", new URL(apiUrl).origin));
// The shell uses the apps' own design (seer.css as built by Vite).
const assets = join(web, "counter", "assets");
const css = readdirSync(assets).find((f) => f.endsWith(".css"));
cpSync(join(assets, css), join(web, "shell", "seer.css"));
console.log("desktop/web is ready");
