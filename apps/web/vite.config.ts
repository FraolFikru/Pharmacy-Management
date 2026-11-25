import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The all-in-one app (every page) that the API serves on the shop PC: `npm run ship`.
// The three hosted apps live in apps/counter, apps/inventory and apps/owner.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:8000" } },
});
