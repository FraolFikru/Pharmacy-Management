// GENERATED from apps/shared/src/lib/unsaved.ts. Edit it there, then run: node apps/shared/sync.mjs
// Unsaved work on a screen (a cart with items, a half-filled delivery). The
// desktop app asks window.seerHasUnsavedWork() before it closes an app that has
// not been looked at for a while, so nothing typed in is ever thrown away.
import { useEffect } from "react";

const busy = new Set<string>();

declare global {
  interface Window { seerHasUnsavedWork?: () => boolean }
}
if (typeof window !== "undefined") window.seerHasUnsavedWork = () => busy.size > 0;

/** Mark this screen as having unsaved work while `dirty` is true. */
export function useUnsavedWork(name: string, dirty: boolean) {
  useEffect(() => {
    if (dirty) busy.add(name);
    else busy.delete(name);
    return () => { busy.delete(name); };
  }, [name, dirty]);
}
