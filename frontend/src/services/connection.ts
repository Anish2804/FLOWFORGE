// Tracks whether the API is reachable from the outcome of real requests (no extra pings).
// Two consecutive network failures mark the connection as interrupted; one success restores it.
export interface ConnectionState {
  online: boolean;
  since: number;
  failures: number;
}

let state: ConnectionState = { online: true, since: Date.now(), failures: 0 };
const listeners = new Set<() => void>();

export function reportConnection(ok: boolean) {
  let next: ConnectionState;
  if (ok) {
    if (state.online && state.failures === 0) return;
    next = { online: true, since: state.online ? state.since : Date.now(), failures: 0 };
  } else {
    const failures = state.failures + 1;
    const online = failures < 2;
    next = { online, since: state.online && !online ? Date.now() : state.since, failures };
  }
  state = next;
  listeners.forEach((l) => l());
}

export const connection = {
  get: () => state,
  subscribe: (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
};
