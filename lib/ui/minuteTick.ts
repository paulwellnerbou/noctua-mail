import { useEffect, useRef } from "react";
import { useSyncedRef } from "./latestRef";

const MINUTE_MS = 60_000;

/**
 * Calls `onTick` on mount and then at the start of every wall-clock minute.
 * Anything that depends on the current day compares dates on this tick instead
 * of setting a timer for midnight: timers stand still while a computer sleeps,
 * so such a timer would fire hours late.
 */
export function useMinuteTick(onTick: () => void): void {
  const onTickRef = useRef(onTick);
  useSyncedRef(onTickRef, onTick);

  useEffect(() => {
    let intervalId: number | null = null;
    const tick = () => onTickRef.current();
    tick();
    const timeoutId = window.setTimeout(() => {
      tick();
      intervalId = window.setInterval(tick, MINUTE_MS);
    }, MINUTE_MS - (Date.now() % MINUTE_MS));
    return () => {
      window.clearTimeout(timeoutId);
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, []);
}
