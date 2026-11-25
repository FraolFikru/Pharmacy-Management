import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// SEER Pharmacy · Inventory. In dev the API runs on :8000 (python -m pharmacy_api serve).
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:8000" } },
});
