// GENERATED from apps/shared/src/main.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./seer.css";
import { SessionProvider } from "./lib/session";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SessionProvider>
      <App />
    </SessionProvider>
  </StrictMode>,
);
