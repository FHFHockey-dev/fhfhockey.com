import { useMemo, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
};

export function useRouter() {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  const query = useMemo(() => Object.fromEntries(new URLSearchParams(search)), [search]);
  return {
    pathname: "/rankings", query, isReady: true,
    replace: async (to: { query: Record<string, string> }) => {
      window.history.replaceState(null, "", `?${new URLSearchParams(to.query)}`);
      listeners.forEach((listener) => listener());
      return true;
    },
  };
}

export const useCurrentSeasonQuery = () => ({
  data: { seasonId: 20262027 }, isError: false, isSuccess: true, isFetching: false, refetch: async () => undefined,
});
export const Head = () => null;
