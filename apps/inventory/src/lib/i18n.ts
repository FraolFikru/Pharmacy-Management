// GENERATED from apps/shared/src/lib/i18n.ts. Edit it there, then run: node apps/shared/sync.mjs
// Localization and appearance (language, light/dark theme).
// English strings are the keys, so a missing entry falls back to English
// instead of breaking the UI. Amharic and Afaan Oromoo live in locales.ts.
import { useSyncExternalStore } from "react";
import { DICT } from "./locales";

export type Lang = "en" | "am" | "om";
export type Theme = "dark" | "light";

export const LANGS: { code: Lang; short: string; name: string }[] = [
  { code: "en", short: "EN", name: "English" },
  { code: "am", short: "አማ", name: "አማርኛ" },
  { code: "om", short: "OM", name: "Afaan Oromoo" },
];

const KEY = "seer-pharmacy-prefs";
interface Prefs { lang: Lang; theme: Theme }

function load(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>;
    return {
      lang: raw.lang === "am" || raw.lang === "om" ? raw.lang : "en",
      theme: raw.theme === "light" ? "light" : "dark", // dark by default
    };
  } catch {
    return { lang: "en", theme: "dark" };
  }
}

let prefs = load();
const listeners = new Set<() => void>();

function apply() {
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.lang = prefs.lang;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", prefs.theme === "dark" ? "#141415" : "#fafafa");
}
apply();

function set(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
  apply();
  listeners.forEach((l) => l());
}

// Language or theme changed in another window of the same site: follow it.
window.addEventListener("storage", (e) => {
  if (e.key !== null && e.key !== KEY) return;
  prefs = load();
  apply();
  listeners.forEach((l) => l());
});

export const setLang = (lang: Lang) => set({ lang });
export const setTheme = (theme: Theme) => set({ theme });
export const getPrefs = () => prefs;

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Re-renders the caller when language or theme changes. */
export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, () => prefs);
}

/** Translate an English UI string. `{name}` placeholders are filled from vars. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const lang = prefs.lang;
  let s = lang === "en" ? key : DICT[key]?.[lang] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.split(`{${k}}`).join(String(v));
  return s;
}

/** Hook form: subscribe to language changes and get t(). */
export function useT() {
  usePrefs();
  return t;
}

const LOCALE: Record<Lang, string> = { en: "en-GB", am: "am-ET", om: "om-ET" };
export const dateLocale = () => LOCALE[prefs.lang];

/** English needs singular/plural; Amharic and Oromo phrases cover both. */
export const itemsLabel = (n: number) => (n === 1 ? t("1 item") : t("{n} items", { n }));
export const batchesLabel = (n: number) => (n === 1 ? t("1 batch") : t("{n} batches", { n }));
