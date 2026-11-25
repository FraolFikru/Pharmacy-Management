import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// One codebase, three apps: `vite build --mode counter | inventory | owner`.
// No mode = the all-in-one app. See src/apps.ts.
const NAMES: Record<string, string> = { counter: "Counter", inventory: "Inventory", owner: "Owner" };

// In dev, the API runs on :8000 (python -m pharmacy_api serve) and Vite proxies /api.
export default defineConfig(({ mode }) => {
  const name = NAMES[mode];
  return {
    plugins: [
      react(),
      {
        // Name the home-screen icon and tab after the app, so the three don't look the same on a phone.
        name: "seer-app-title",
        transformIndexHtml: (html: string) =>
          name
            ? html
                .replace("<title>SEER · Pharmacy</title>", `<title>SEER · ${name}</title>`)
                .replace('content="SEER Pharmacy"', `content="SEER ${name}"`)
            : html,
      },
    ],
    server: {
      port: 5173,
      proxy: { "/api": "http://localhost:8000" },
    },
  };
});
