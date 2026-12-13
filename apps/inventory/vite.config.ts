import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// SEER Pharmacy · Inventory. In dev the API runs on :8000 (python -m pharmacy_api serve).
export default defineConfig(({ command, mode }) => {
  // Every pharmacy has its own server, so a site published on Vercel must say
  // how it finds it, in the project's Environment Variables: VITE_API_URL (a
  // site for one pharmacy: its server) or VITE_CONTROL_URL (a site for every
  // pharmacy: SEER Control, where the code each browser is set up with is looked
  // up). Without either the build stops here and Vercel keeps serving the last
  // version that worked.
  const env = loadEnv(mode, ".", ""); // .env files and the build's environment
  if (command === "build" && env.VERCEL && !env.VITE_API_URL?.trim() && !env.VITE_CONTROL_URL?.trim()) {
    throw new Error(
      "Neither VITE_API_URL nor VITE_CONTROL_URL is set. Add one in Vercel → this project → Settings → " +
        "Environment Variables: VITE_API_URL = one pharmacy's server (https://api.yourpharmacy.et), or " +
        "VITE_CONTROL_URL = SEER Control (each browser is then set up with a pharmacy code). Then redeploy.",
    );
  }
  return {
    plugins: [react()],
    server: { port: 5173, proxy: { "/api": "http://localhost:8000" } },
  };
});
