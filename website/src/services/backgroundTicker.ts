/**
 * A timer that keeps its cadence while the tab is in the background.
 *
 * This exists for the one thing this app asks of a hidden tab: sit behind the
 * streaming tab for a whole episode and stay connected. A page's own
 * setInterval cannot be trusted with that. Chrome gives a hidden page a budget
 * of roughly one timer wake-up per minute once it has been out of sight for
 * five minutes, so a five-second health check quietly becomes a one-minute one
 * exactly when it is needed most.
 *
 * A dedicated worker runs on its own thread with its own timer, outside that
 * budget, so the tick keeps coming at the interval it was given. The worker is
 * built from a blob - nothing to serve, and nothing fetched from another origin
 * for a CSP to refuse. If Workers are unavailable for any reason the plain
 * interval is still better than no timer at all, so we fall back to it.
 */

const TICKER_WORKER_SOURCE = `
let timer = null;
self.onmessage = (event) => {
  const interval = (event.data && event.data.interval) || 5000;
  if (timer) clearInterval(timer);
  timer = setInterval(() => self.postMessage('tick'), interval);
};
`;

export interface BackgroundTicker {
  /** Stop ticking and release the worker. Safe to call more than once. */
  stop: () => void;
}

/** Start calling `onTick` every `intervalMs`, background tab or not. */
export function createBackgroundTicker(intervalMs: number, onTick: () => void): BackgroundTicker {
  if (typeof window !== 'undefined' && typeof Worker !== 'undefined') {
    try {
      const blob = new Blob([TICKER_WORKER_SOURCE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      worker.onmessage = () => onTick();
      worker.postMessage({ interval: intervalMs });
      return {
        stop: () => {
          worker.terminate();
          URL.revokeObjectURL(url);
        },
      };
    } catch {
      // Fall through to the main-thread timer below.
    }
  }

  const id = setInterval(onTick, intervalMs);
  return { stop: () => clearInterval(id) };
}
