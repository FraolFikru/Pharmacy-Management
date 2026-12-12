import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

// SEER Pharmacy · Inventory. In dev the API runs on :8000 (python -m pharmacy_api serve).
export default defineConfig(({ command, mode }) => {
  // Every pharmacy has its own server, so a site published on Vercel must say
  // which one: VITE_API_URL in the project's Environment Variables. Without it
  // the build stops here and Vercel keeps serving the last version that worked.
  const env = loadEnv(mode, ".", ""); // .env files and the build's environment
  if (command === "build" && env.VERCEL && !env.VITE_API_URL?.trim()) {
    throw new Error(
      "VITE_API_URL is not set. Add it in Vercel → this project → Settings → Environment Variables " +
        "(the pharmacy's server address, for example https://api.yourpharmacy.et), then redeploy.",
    );
  }
  return {
    plugins: [react()],
    server: { port: 5173, proxy: { "/api": "http://localhost:8000" } },
  };
});
