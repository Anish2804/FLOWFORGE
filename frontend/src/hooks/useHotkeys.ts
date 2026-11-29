import { useEffect, useRef } from "react";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl";

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/**
 * Keyboard shortcuts: "mod+s", "mod+enter", "?", "f", or two-key sequences such as "g d".
 * Plain keys are ignored while the user is typing in a field; "mod+" combos always fire.
 */
export function useHotkeys(map: Record<string, (e: KeyboardEvent) => void>, enabled = true) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    let prefix = "";
    let prefixTimer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod && typing(e.target)) return;
      const key = e.key.toLowerCase();
      const combo = `${mod ? "mod+" : ""}${key}`;
      const seq = prefix ? `${prefix} ${key}` : "";
      const handler = (seq && ref.current[seq]) || ref.current[combo];
      if (handler) {
        e.preventDefault();
        prefix = "";
        handler(e);
        return;
      }
      if (!mod && Object.keys(ref.current).some((k) => k.startsWith(`${key} `))) {
        prefix = key;
        clearTimeout(prefixTimer);
        prefixTimer = setTimeout(() => { prefix = ""; }, 900);
      } else prefix = "";
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(prefixTimer);
    };
  }, [enabled]);
}
