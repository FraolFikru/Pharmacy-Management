/**
 * SEER Pharmacy · Inventory app. One of three standalone apps (counter, inventory,
 * owner) that share one API and database, like SEER's restaurant apps. Each is
 * its own site; they stay in step through the API.
 */

export type Page = "counter" | "stock" | "inventory" | "temperature" | "dashboard" | "transactions" | "expenses" | "tax" | "payroll" | "settings" | "help";
export type AppId = "counter" | "inventory" | "owner";

interface AppDef {
  name: string; // shown under the SEER logo and in the browser tab
  icon: string;
  pages: Page[]; // first page is where the app opens
}

export const APPS: Record<AppId, AppDef> = {
  counter: { name: "Counter", icon: "cart", pages: ["counter", "help"] },
  inventory: { name: "Inventory", icon: "box", pages: ["inventory", "stock", "temperature", "help"] },
  owner: { name: "Owner", icon: "bars", pages: ["dashboard", "transactions", "expenses", "tax", "payroll", "settings", "help"] },
};

/** The app this build is. */
export const CURRENT_APP: AppId | null = "inventory";

/** Is this page part of this app? */
export function hasPage(p: Page): boolean {
  return CURRENT_APP ? APPS[CURRENT_APP].pages.includes(p) : true;
}
