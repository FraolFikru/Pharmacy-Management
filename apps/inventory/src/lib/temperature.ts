// GENERATED from apps/shared/src/lib/temperature.ts. Edit it there, then run: node apps/shared/sync.mjs
// Temperature checks: one shared status for the reminder banner and the log page.
//
// The server works out which checks are due (see api/pharmacy_api/temperature.py).
// The apps poll /temperature/status every minute while open, and right away after
// a reading is saved, so the banner clears as soon as the check is done.
import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";

export type SlotState = "upcoming" | "soon" | "due" | "overdue" | "missed" | "done";
export interface Slot { time: string; state: SlotState; reading_c: number | null; in_range: boolean | null }
export interface Range { min: number; max: number }
export interface TempStatus {
  now: string;
  times: string[];
  ranges: { fridge: Range; room: Range };
  slots: Slot[];
  due: Slot | null;
  next: string | null;
  last_fridge: { reading_c: number; in_range: boolean; recorded_at: string } | null;
  out_of_range: boolean;
}
export interface Reading {
  id: number; place: "fridge" | "room"; reading_c: number; in_range: boolean; note: string | null;
  recorded_at: string; recorded_by: string | null;
}

let status: TempStatus | null = null;
const listeners = new Set<() => void>();

export function setTempStatus(s: TempStatus) {
  status = s;
  listeners.forEach((l) => l());
}

export async function refreshTempStatus() {
  try {
    setTempStatus(await api<TempStatus>("/temperature/status"));
  } catch {
    /* offline or asleep: keep the last status; the next minute tries again */
  }
}

/** Save a reading ({fridge: 4.5, room: 22, note}) and update the shared status. */
export async function recordTemperature(body: { fridge?: string; room?: string; note?: string }) {
  const res = await api<{ status: TempStatus }>("/temperature", { body, timeoutMs: 30_000 });
  setTempStatus(res.status);
  return res;
}

let polling = 0;

/** The current status, kept fresh while any component uses it. */
export function useTempStatus(enabled: boolean): TempStatus | null {
  const s = useSyncExternalStore((fn) => { listeners.add(fn); return () => listeners.delete(fn); }, () => status);
  useEffect(() => {
    if (!enabled) return;
    if (polling++ === 0) void refreshTempStatus();
    const id = setInterval(() => void refreshTempStatus(), 60_000);
    const onVisible = () => document.visibilityState === "visible" && void refreshTempStatus();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      polling--;
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
  return s;
}

export const fmtC = (v: number) => `${v.toFixed(1)} °C`;
export const rangeText = (r: Range) => `${r.min}–${r.max} °C`;

// ---------------------------------------------------------------------------
// Desktop notifications (optional, per device). They show while the app is open
// in a tab, even when that tab is in the background.
// ---------------------------------------------------------------------------
const NOTIFIED_KEY = "pm.temp-notified";

export const notificationsSupported = () => typeof window !== "undefined" && "Notification" in window;
export const notificationsOn = () => notificationsSupported() && Notification.permission === "granted";

export async function askForNotifications(): Promise<boolean> {
  if (!notificationsSupported()) return false;
  if (Notification.permission === "granted") return true;
  return (await Notification.requestPermission()) === "granted";
}

/** Notify once per check (and once more when it becomes overdue). */
export function notifyIfDue(s: TempStatus, title: string, body: string) {
  if (!s.due || !notificationsOn()) return;
  const key = `${s.now.slice(0, 10)} ${s.due.time} ${s.due.state}`;
  try {
    if (localStorage.getItem(NOTIFIED_KEY) === key) return;
    localStorage.setItem(NOTIFIED_KEY, key);
  } catch {
    /* private mode: notify anyway */
  }
  try {
    new Notification(title, { body, tag: "pm-temperature", icon: "/favicon.png" });
  } catch {
    /* some mobile browsers only allow notifications from a service worker */
  }
}
