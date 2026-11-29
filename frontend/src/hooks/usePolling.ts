import { useCallback, useEffect, useRef, useState } from "react";

export interface PollState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  refresh: () => Promise<void>;
}

/**
 * Fetches `load` immediately and then every `intervalMs` while `active` is true.
 * Displays only persisted backend state; there is no client-side simulation.
 */
export function usePolling<T>(load: () => Promise<T>, intervalMs: number, deps: unknown[], active = true): PollState<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const refresh = useCallback(async () => {
    try {
      const value = await loadRef.current();
      setData(value);
      setError(undefined);
    } catch (e) {
      setError(e as Error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void refresh();
    if (!active) return;
    const timer = setInterval(() => {
      if (!cancelled && document.visibilityState !== "hidden") void refresh();
    }, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, active, intervalMs]);

  return { data, error, loading, refresh };
}
