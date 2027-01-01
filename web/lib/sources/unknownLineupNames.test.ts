import {createHash} from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLinesCccSourceFromIftttEvent, toLinesCccRow, refreshLinesCccSourceFromPrimaryText } from "./linesCccIngestion";
import { collectUnresolvedNamesFromLineRows } from "./lineSourceProcessing";
import { buildTeamDirectory } from "./lineupSourceIngestion";

const teams = buildTeamDirectory([{id:901,name:"Test City Owls",abbreviation:"TST",logo:""},{id:902,name:"Example City Bears",abbreviation:"EXM",logo:""}]);
const roster = new Map([[901,[
  {playerId:90001,fullName:"Niko Fable",lastName:"Fable",teamId:901,position:"C",aliases:["Nicky Fable"]},
  {playerId:90002,fullName:"Rowan Morrow",lastName:"Morrow",teamId:901,position:"LW"},
]], [902,[{playerId:90003,fullName:"Milo Stone",lastName:"Stone",teamId:902,position:"RW"}]]]);
const date="2026-11-08T14:00:00Z";
const context={snapshotDate:"2026-11-08",teams,rosterByTeam:roster,inferenceRosterByTeam:roster,inferencePublishedAt:date};
function parse(text:string, dated=true) {
  return buildLinesCccSourceFromIftttEvent({...context,...(!dated?{inferenceRosterByTeam:undefined,inferencePublishedAt:undefined}:{}),
    event:{id:"invented-event",source:"ifttt",username:"invented_reporter",source_account:"invented_reporter",text,tweet_id:"101",
      link_to_tweet:"https://x.com/invented_reporter/status/101",tweet_created_at:date,created_at_label:null,received_at:date,raw_payload:{}}});
}
const newReviews=(source:any)=>(source.metadata?.name_inference_review??[]).filter((r:any)=>r.reason==="no_dated_match"&&r.candidatePlayerIds.length===0);
function publicParity(source: any) {
  const row=toLinesCccRow({source,rosterEntries:roster.get(901)});
  // Exclude only the newly authorized occurrence and its private-only publication clock; preserve other review evidence.
  function scrub(value:any) {
    const metadata={...value.metadata};
    if(Array.isArray(metadata.name_inference_review)){
      metadata.name_inference_review=metadata.name_inference_review.filter((r:any)=>!(r.reason==="no_dated_match"&&r.candidatePlayerIds.length===0&&r.rawName==="Tamsin Quartz"));
      if(!metadata.name_inference_review.length){delete metadata.name_inference_review;delete metadata.name_inference_published_at;}
    }
    return {...value,metadata};
  }
  return {source:scrub(source),row:scrub(row)};
}
beforeEach(()=>{vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED","true");vi.useFakeTimers();vi.setSystemTime(new Date(date));});
afterEach(()=>{vi.unstubAllEnvs();vi.useRealTimers();});
const positive=["TST: Tamsin Quartz recalled.","TST: Niko Fable and Tamsin Quartz recalled.","TST: Niko Fable, Tamsin Quartz and Rowan Morrow recalled."];
const negative=["TST: Niko Fable recalled.","TST: Nicky Fable recalled.","TST: Tamsin Fable recalled.","TST: Tamsin Quartzes recalled?","TST: Tamsin Quartz may be recalled.","TST: Tamsin Quartz not recalled.","TST: Coach Tamsin Quartz recalled.","TST: Milo Stone recalled.","TST: Tamsin Quartz recalled against EXM.","Tamsin Quartz recalled.","TST: https://x.com/TamsinQuartz recalled.","TST: Tamsin Quartz and Rowan Morrow are expected to be recalled."];
describe("CW6393 operator-only printed unknown names",()=>{
  it.each(positive)("queues one exact occurrence: %s",text=>{
    const source=parse(text); const name="Tamsin Quartz",start=text.indexOf(name);
    expect(newReviews(source)).toContainEqual({rawName:name,start,end:start+name.length,teamId:901,reason:"no_dated_match",candidatePlayerIds:[]});
    const row=toLinesCccRow({source,rosterEntries:roster.get(901)});
    const queue=collectUnresolvedNamesFromLineRows([row,row] as any).filter(q=>q.raw_name===name);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({raw_name:name,status:"pending",metadata:{occurrenceOnly:true,reason:"no_dated_match",candidates:[],evidence:{start,end:start+name.length,text:name}}});
    expect(source.matchedNames??[]).not.toContain(name); expect(source.unmatchedNames??[]).not.toContain(name);
  });
  it.each(negative)("does not invent an additional review: %s",text=>expect(newReviews(parse(text)).filter((r:any)=>r.rawName.startsWith("Tamsin")||r.rawName==="Milo Stone")).toEqual([]));
  it("does not queue without a dated roster",()=>expect(newReviews(parse(positive[0]!,false))).toEqual([]));
  it("keeps an independently refreshed primary report occurrence",()=>{
    const source=parse(positive[1]!);
    const refreshed=refreshLinesCccSourceFromPrimaryText({...context,source});
    expect(newReviews(refreshed)).toEqual(newReviews(source));
  });
  it("accepts a complete passive roster statement and separate printed unknown names",()=>{
    const text="TST: Tamsin Quartz and Jules Zephyr were recalled.";
    const review=newReviews(parse(text));
    expect(review.map((r:any)=>[r.rawName,r.start,r.end])).toEqual(["Tamsin Quartz","Jules Zephyr"].map(name=>[name,text.indexOf(name),text.indexOf(name)+name.length]));
  });
  it("uses the selected quoted primary text, not the wrapper offset or identity",()=>{
    const text="TST: Tamsin Quartz recalled.";
    const wrapper=parse("TST: Niko Fable recalled.");
    const source=refreshLinesCccSourceFromPrimaryText({...context,source:{...wrapper,primaryTextSource:"quoted_oembed",quotedRawText:text,quotedTweetId:"102",quotedTweetUrl:"https://x.com/invented_reporter/status/102",quotedAuthorHandle:"invented_reporter"}});
    const row=toLinesCccRow({source,rosterEntries:roster.get(901)});
    const entries=collectUnresolvedNamesFromLineRows([row,row] as any).filter(q=>q.raw_name==="Tamsin Quartz");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({context_text:text,metadata:{primaryTweetId:"102",evidence:{start:5,end:18,text:"Tamsin Quartz"}}});
  });
  it("does not duplicate structured or independently unresolved spans",()=>{
    const source=parse("TST lines tonight\nL1: Niko Fable – Tamsin Quartz – Rowan Morrow");
    const row=toLinesCccRow({source,rosterEntries:roster.get(901)});
    const entries=collectUnresolvedNamesFromLineRows([row,row] as any).filter(q=>q.raw_name==="Tamsin Quartz");
    expect(entries.length).toBeLessThanOrEqual(1);
  });
  it("public and authoritative interpretation parity, including legacy mode and mixed transaction claims",()=>{
    const inputs=[...positive,...negative,"TST: Niko Fable returns and Rowan Morrow is scratched.","TST: L1: Niko Fable – Tamsin Quartz – Rowan Morrow"];
    expect(inputs.map(text=>createHash("sha256").update(JSON.stringify(publicParity(parse(text)))).digest("hex"))).toMatchSnapshot("interpretation on");
    vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED","false");
    expect(inputs.map(text=>createHash("sha256").update(JSON.stringify(publicParity(parse(text)))).digest("hex"))).toMatchSnapshot("interpretation off");
  });
});
