import { useEffect, useState } from "react";
import { planningDay, planningDayEnd } from "lib/rosterScheduleOptimizer/planningDates";

/** The grid's today (yyyy-MM-dd), kept right on a page left open: it moves on at 3:00 a.m. New York time, and is checked
 * again when a hidden or sleeping tab comes back, because timers can stop there. */
export default function useGridDay(): string {
  const [day, setDay] = useState(() => planningDay(new Date().toISOString()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const now = new Date(), today = planningDay(now.toISOString());
      setDay(today);
      timer = setTimeout(check, Math.max(1, Date.parse(planningDayEnd(today)) - now.getTime()));
    };
    const visible = () => { if (document.visibilityState === "visible") check(); };
    check();
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", check);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", visible); window.removeEventListener("focus", check); };
  }, []);
  return day;
}
