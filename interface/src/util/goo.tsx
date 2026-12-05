import { useEffect, useState } from "react";

// goo's http server (serves session videos, stills and the health check)
export const GOO_URL =
  process.env.REACT_APP_GOO_URL ?? `http://${window.location.hostname}:8089`;

const HEALTH_INTERVAL_MS = 3000;
const HEALTH_TIMEOUT_MS = 2000;

// Polls goo's /health endpoint. Returns null until the first check completes,
// then true/false for whether the last check succeeded.
export function useGooHealth(): boolean | null {
  const [healthy, setHealthy] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), HEALTH_TIMEOUT_MS);
      try {
        const resp = await fetch(`${GOO_URL}/health`, { cache: "no-store", signal: ctrl.signal });
        if (!cancelled) setHealthy(resp.ok);
      } catch {
        if (!cancelled) setHealthy(false);
      } finally {
        clearTimeout(timer);
      }
    };

    check();
    const interval = setInterval(check, HEALTH_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return healthy;
}
