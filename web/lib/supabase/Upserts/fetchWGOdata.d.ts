// /web/types/fetchWGOdata.d.ts

declare module "lib/supabase/Upserts/fetchWGOdata.js" {
  /** The 11 per-date team report URLs in NHL's canonical stats filter. */
  export function buildWgoTeamDateUrls(formattedDate: string, gameTypeId: 2 | 3): string[];
  export function main(options?: {
    /** Process all dates for each season in scope */
    allDates?: boolean;
    /** Process only from last processed date up to today (default) */
    recent?: boolean;
    /** Process a single specific date (YYYY-MM-DD) */
    date?: string;
    /** Include all seasons (historical + current) */
    allSeasons?: boolean;
  }): Promise<{
    /** Dates the run budget left for the next run, oldest first: a planned stop, not a failure. */
    deferredDates: string[];
  }>;
}
