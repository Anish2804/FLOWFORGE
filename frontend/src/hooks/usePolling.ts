import { useCallback, useEffect, useRef, useState } from "react";
import { SNAPSHOT } from "../services/api";

export interface PollState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  refresh: () => Promise<void>;
}

const MAX_BACKOFF_MS = 30_000;

/**
 * Fetches `load` immediately and then every `intervalMs` while `active` is true.
 * Shows only persisted backend state (no client-side simulation) and protects the backend:
 *  - never overlaps requests; pauses while the tab is hidden and refreshes when it returns;
 *  - backs off exponentially (up to 30 s) while requests fail;
 *  - keeps the previous object when the payload is unchanged, so React skips the re-render.
 */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[], active = true): PollState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;
  const lastJson = useRef<string>("");
  const inFlight = useRef(false);
  const failures = useRef(0);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    const gen = generation.current;
    try {
      const value = await loadRef.current();
      if (gen !== generation.current) return; // deps changed while in flight
      failures.current = 0;
      const json = JSON.stringify(value) ?? "";
      if (json !== lastJson.current) {
        lastJson.current = json;
        setData(value);
      }
      setError(undefined);
    } catch (e) {
      if (gen !== generation.current) return;
      failures.current += 1;
      setError(e as Error);
    } finally {
      if (gen === generation.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    generation.current += 1;
    inFlight.current = false;
    failures.current = 0;
    setLoading(true);
    void refresh();
    if (!active || SNAPSHOT) return; // recorded data never changes
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const schedule = () => {
      const delay = Math.min(MAX_BACKOFF_MS, intervalMs * 2 ** failures.current);
      timer = setTimeout(async () => {
        if (stopped) return;
        if (document.visibilityState !== "hidden") await refresh();
        if (!stopped) schedule();
      }, delay);
    };
    schedule();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, active, intervalMs]);

  return { data, error, loading, refresh };
}
