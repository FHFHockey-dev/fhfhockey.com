import { expect, it } from "vitest";
import { fetchSeasonSkaterRowsPage } from "./seasonSkaterRows";

function fixture(rows: unknown[]) {
  const calls: Array<[string,...unknown[]]> = [];
  const builder: any = {};
  for (const method of ["select","eq","gt","gte","lte","or","order","limit"]) {
    builder[method] = (...args: unknown[]) => { calls.push([method,...args]); return builder; };
  }
  builder.then = (resolve: (value: unknown)=>unknown) => Promise.resolve({data:rows,error:null,count:rows.length}).then(resolve);
  return { client:{ from: () => builder }, calls };
}
const row = (id: number) => ({ player_id:id, date:"2026-10-07", season_id:20262027, games_played:1 });

it("uses date equality without an OR on the first page of a known day", async () => {
  const {client,calls}=fixture([row(1),row(2)]);
  await fetchSeasonSkaterRowsPage(client,20262027,{date:"2026-10-07",playerId:0},900);
  expect(calls).toContainEqual(["eq","date","2026-10-07"]);
  expect(calls).not.toContainEqual(["gt","player_id",0]);
  expect(calls.some(([method])=>method==="or")).toBe(false);
  expect(calls).toContainEqual(["limit",900]);
});
it("continues only within the same date and after its previous player number", async () => {
  const {client,calls}=fixture([row(801)]);
  await fetchSeasonSkaterRowsPage(client,20262027,{date:"2026-10-07",playerId:800},900);
  expect(calls).toContainEqual(["eq","date","2026-10-07"]);
  expect(calls).toContainEqual(["gt","player_id",800]);
  expect(calls.some(([method])=>method==="or")).toBe(false);
});
