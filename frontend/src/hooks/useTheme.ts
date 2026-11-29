import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export type ThemePref = "light" | "dark" | "system";
const KEY = "ff-theme";

function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

const listeners = new Set<() => void>();
const mq = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function resolved(): "light" | "dark" {
  const attr = document.documentElement.dataset.theme;
  if (attr === "light" || attr === "dark") return attr;
  return mq?.matches ? "dark" : "light";
}

/** The theme actually in effect; charts subscribe so they re-read their CSS tokens. */
export function useResolvedTheme(): "light" | "dark" {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      mq?.addEventListener?.("change", cb);
      return () => {
        listeners.delete(cb);
        mq?.removeEventListener?.("change", cb);
      };
    },
    resolved,
    () => "light",
  );
}

export function useThemePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(readPref);
  useEffect(() => {
    const root = document.documentElement;
    if (pref === "system") delete root.dataset.theme;
    else root.dataset.theme = pref;
    try {
      if (pref === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, pref);
    } catch {
      /* storage unavailable: the choice lasts for this page view */
    }
    listeners.forEach((l) => l());
  }, [pref]);
  return [pref, useCallback((p: ThemePref) => setPref(p), [])];
}
