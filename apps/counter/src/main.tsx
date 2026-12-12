// GENERATED from apps/shared/src/main.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./seer.css";
import { SERVER } from "./lib/api";
import { SessionProvider } from "./lib/session";
import NotConnected from "./pages/NotConnected";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {SERVER === null ? (
      <NotConnected />
    ) : (
      <SessionProvider>
        <App />
      </SessionProvider>
    )}
  </StrictMode>,
);
