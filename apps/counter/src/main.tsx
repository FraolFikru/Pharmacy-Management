// GENERATED from apps/shared/src/main.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./seer.css";
import { SERVER } from "./lib/api";
import { CONTROL, startFollowing } from "./lib/pharmacy";
import { SessionProvider } from "./lib/session";
import NotConnected from "./pages/NotConnected";
import PickPharmacy from "./pages/PickPharmacy";

// No server yet: a website for every pharmacy asks which pharmacy (its code);
// a copy built without any address says so instead of guessing.
if (SERVER !== null) startFollowing();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {SERVER === null ? (
      CONTROL ? <PickPharmacy /> : <NotConnected />
    ) : (
      <SessionProvider>
        <App />
      </SessionProvider>
    )}
  </StrictMode>,
);
