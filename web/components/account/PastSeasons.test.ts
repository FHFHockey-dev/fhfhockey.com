import {describe,expect,it} from "vitest";
import {isPastSeason,isPastSavedTeam,seasonStarts} from "./PastSeasons";
const jan=new Date("2027-01-15T12:00:00Z");
describe("Past seasons admission is display-only and never guesses",()=>{
  it("preserves provider year conventions, current and future seasons",()=>{
    expect(isPastSeason("yahoo",["2025"],jan)).toBe(true);
    expect(isPastSeason("yahoo",["2026"],jan)).toBe(false);
    expect(isPastSeason("espn",["2026"],jan)).toBe(true);
    expect(isPastSeason("espn",["2027"],jan)).toBe(false);
    expect(isPastSeason("espn",["2028"],jan)).toBe(false);
    expect(isPastSeason("fantrax",["2025"],jan)).toBe(true);
    expect(isPastSeason("fantrax",["2026"],jan)).toBe(false);
    expect(isPastSeason("fantrax",["2025-26"],jan)).toBe(true);
    expect(seasonStarts("fantrax","20252026")).toEqual([2025]);
  });
  it("keeps missing, invalid and conflicting seasons visible",()=>{
    for (const value of [null,undefined,"","NHL","477","2026-28","20252027"]) expect(isPastSeason("yahoo",[value],jan)).toBe(false);
    expect(isPastSeason("fantrax",["2020","2026"],jan)).toBe(false);
    expect(isPastSeason("fantrax",["2024","2025"],jan)).toBe(false);
    expect(isPastSeason("yahoo",["2020","2021"],jan)).toBe(false);
  });
  it("retains unknown saved teams without exact matching season evidence, including defaults",()=>{
    const team={is_default:false,provider:"yahoo",external_league_key:"a",settings_snapshot:{external_league_id:"row",league_metadata:{season:"2020"}}};
    const league={id:"row",external_league_key:"a",season_key:"2020",league_metadata:{}};
    expect(isPastSavedTeam(team,[league],jan)).toBe(true);
    expect(isPastSavedTeam({...team,is_default:true},[league],jan)).toBe(false);
    expect(isPastSavedTeam({...team,provider:null},[league],jan)).toBe(false);
    expect(isPastSavedTeam(team,[{...league,season_key:"2026"}],jan)).toBe(false);
    expect(isPastSavedTeam(team,[{...league,id:"other"}],jan)).toBe(false);
    expect(isPastSavedTeam(team,[league,{...league,id:"other"}],jan)).toBe(false);
    expect(isPastSavedTeam({...team,settings_snapshot:{}},[],jan)).toBe(false);
    expect(isPastSavedTeam({...team,settings_snapshot:{}},[league],jan)).toBe(true);
  });
});
