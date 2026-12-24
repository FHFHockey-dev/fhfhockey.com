import supabase from "lib/supabase/server";
import { createAccountabilityHandler } from "lib/forge-accountability/accountabilityApi.server";
import { cachedWindowLoader, loadAccountabilityDrift, loadAccountabilityWindow } from "lib/forge-accountability/accountabilityData.server";
import { cachedSeasonLoader, loadAccountabilitySeason, seasonReadiness } from "lib/forge-accountability/accountabilitySeason.server";

/** Public accuracy of the captured serving checkpoints: what the game-day snapshot saved from RSO, not what each visitor saw. Read-only. */
export default createAccountabilityHandler({
  loadWindow: cachedWindowLoader(request => loadAccountabilityWindow(supabase, request)),
  loadDrift: request => loadAccountabilityDrift(supabase, request),
  loadSeason: cachedSeasonLoader(range => loadAccountabilitySeason(supabase, range)),
  seasonReady: seasonReadiness(supabase),
});
