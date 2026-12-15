import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { a1Inventory as inventory, a1Oracle as oracle } from "../../../../fixtures/playerAliasGrouped/qualificationOracle";
import { aliasFixtureAdapter, connectAliasFixture } from "../../../../fixtures/playerAliasGrouped/postgres";
import { seedAliasNewsReader } from "../../../../fixtures/playerAliasGrouped/seedAliasNewsReader";
import { caseyOriginals, fixtureAliasOriginal, fixtureIdentityPlayers, CASEY_ID } from "lib/sources/fixtures/groupedAliasIdentityFixture";
import { runAliasDecisionJob } from "lib/sources/aliasReview/worker";
import handler from "pages/api/v1/db/player-name-aliases";
import { createPlayerAliasReviewToken, createPlayerAliasQueueReviewToken } from "lib/sources/playerAliasReviewToken";
import { fetchNewsFeedItems, type NewsFeedItem } from "lib/newsFeed";
import { readTweetBacklog } from "lib/cron/tweetReviewBacklog.server";
import type { TweetPlayerEvent } from "lib/sources/tweetPlayerEvents";
import { timestampMicros } from "lib/projections/evidenceTime";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TweetBacklogSection } from "components/CronReportEmail/TweetBacklogSection";
import "lib/sources/aliasReview/switches.server";
vi.mock("lib/featureSwitches", () => import("lib/sources/aliasReview/switchesFromEnv.testDouble"));

const context=vi.hoisted(()=>({db:null as any}));
vi.mock("lib/supabase/server",()=>({get default(){return context.db;}}));
vi.mock("lib/supabase",()=>({createClientWithToken:(token:string)=>({
  auth:{getUser:async()=>({data:{user:token==="reviewer-a"||token==="reviewer-b"?{id:token}:null},error:null})},
  from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{role:"admin"}})})})})
})}));

const running=Boolean(process.env.FHFH_ALIAS_PG_FIXTURE);
describe.skipIf(!running)("grouped alias review through the public handler and disposable PostgreSQL",()=>{
  let pool:any,db:any;
  beforeAll(()=>{
    pool=connectAliasFixture();db=aliasFixtureAdapter(pool);context.db=db;
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REVIEW_ENABLED","true");vi.stubEnv("TWEET_PIPELINE_INTERPRETATION_ENABLED","true");
    vi.stubEnv("PLAYER_ALIAS_REVIEW_TOKEN_SECRET","offline-fixture-only");
    vi.stubEnv("CRON_SECRET","fixture-worker");
    vi.stubGlobal("fetch",async()=>{throw Error("External calls are disabled in this fixture.");});
  });
  afterAll(async()=>{await pool?.end();vi.unstubAllGlobals();vi.unstubAllEnvs();});
  beforeEach(async()=>{
    await pool.query("truncate player_alias_review_queue_history,player_alias_review_events,player_alias_review_reader_editions,player_alias_review_corrections,player_alias_rule_versions,player_alias_review_targets,player_alias_review_decisions,player_alias_review_previews,lineup_unresolved_player_names,lineup_player_name_aliases,tweet_pipeline_jobs,players,teams,games,seasons,rosters,tweet_player_memberships,line_source_snapshots,lines_ccc,tweet_pattern_review_items,news_feed_items,news_feed_item_players restart identity cascade");
    await pool.query("insert into teams(id,abbreviation,name) values(6,'BOS','Boston Bruins'),(8,'MTL','Montréal Canadiens'),(1,'NJD','New Jersey Devils'); insert into seasons values (20262027)");
  });
  async function api(method:string,params:any,token:string|null="reviewer-a"){
    let status=200;let value:any;
    const request:any={method,headers:token?{authorization:"Bearer "+token}:{},query:method==="GET"?params:{},body:method==="POST"?params:undefined};
    const res:any={setHeader:()=>{},status(n:number){status=n;return this;},json(body:any){value=body;return this;},end(){}};
    await handler(request,res);
    return {status,value};
  }
  async function preview(params:any){
    let r=await api("POST",{action:"preview",scope:"pending",...params});
    while(r.value?.pendingPreview){r=await api("POST",{action:"continue_preview",previewId:r.value.pendingPreview.id});}
    expect(r.status,JSON.stringify(r.value)).toBe(200);
    const first=r.value.preview;
    const targets=[...first.targets],targetPageSizes=[first.targets.length];
    let next=first.nextTargetOffset;
    while(next!=null){
      const page=await api("GET",{view:"preview",previewId:first.id,offset:String(next),limit:"50"});
      expect(page.status,JSON.stringify(page.value)).toBe(200);
      expect(page.value.preview.targetOffset).toBe(next);
      targets.push(...page.value.preview.targets);targetPageSizes.push(page.value.preview.targets.length);
      next=page.value.preview.nextTargetOffset;
    }
    return {...first,targets,targetPageSizes};
  }
  async function confirm(p:any){return api("POST",{action:"confirm",previewId:p.id,idempotencyKey:p.idempotencyKey});}
  async function insert(table:string,obj:Record<string,any>){
    const keys=Object.keys(obj),values=keys.map(k=>typeof obj[k]==="object"&&obj[k]!==null?JSON.stringify(obj[k]):obj[k]);
    await pool.query('insert into "'+table+'" ('+keys.map(k=>'"'+k+'"').join(",")+') values ('+keys.map((_,i)=>"$"+(i+1)).join(",")+')',values);
  }
  async function players(rows:readonly any[]){
    for(const p of rows){
      await insert("players",{id:p.id,fullName:p.fullName,lastName:p.lastName,position:p.position,team_id:p.club});
      await insert("rosters",{playerId:p.id,teamId:p.club,seasonId:20262027,created_at:"2026-10-01",ended_at:null,is_current:true});
    }
  }
  async function capture(c:any,replace=false){
    const quote=c.originalRole==="quoted", carrier=c.carrierStatusId;
    const url="https://x.com/"+c.originalAuthor+"/status/"+c.originalStatusId;
    const carrierUrl="https://x.com/"+c.carrierAuthor+"/status/"+carrier;
    const rec={capture_key:c.captureKey,source:c.sourceKey,source_handle:c.carrierAuthor.toLowerCase(),tweet_id:carrier,
      tweet_url:carrierUrl,source_url:carrierUrl,quoted_tweet_id:quote?c.originalStatusId:null,quoted_tweet_url:quote?url:null,
      quoted_author_handle:quote?c.originalAuthor.toLowerCase():null,primary_text_source:c.primaryTextSource,raw_text:c.carrierBody,
      enriched_text:c.carrierBody,quoted_raw_text:quote?c.originalBody:null,quoted_enriched_text:quote?c.originalBody:null,
      tweet_posted_at:c.carrierPublishedAt,observed_at:c.receivedAt,updated_at:replace?"2026-12-04T18:03:00.000001Z":"2026-12-04T18:00:00.000001Z",
      metadata:quote?{quotedPostedAt:c.publishedAt}:{},raw_payload:{},snapshot_date:"2026-12-04",nhl_filter_status:"rejected_ambiguous"};
    if(replace) await pool.query("delete from line_source_snapshots where capture_key=$1",[c.captureKey]);
    await insert("line_source_snapshots",rec);
  }
  async function mention(row:any,c:any){
    await insert("lineup_unresolved_player_names",{id:row.id,dedupe_key:row.id,raw_name:row.rawName,normalized_name:row.normalizedName,
      source:c.sourceKey,source_url:"https://x.com/"+c.carrierAuthor+"/status/"+c.carrierStatusId,tweet_id:c.carrierStatusId,team_id:row.teamId,
      context_text:c.originalBody,created_at:row.revision,updated_at:row.revision,metadata:{sourcePublishedAt:c.publishedAt,
        originalTweetId:c.originalStatusId,primaryTweetId:c.originalStatusId,captureKey:c.captureKey,occurrenceOnly:true,
        evidence:{start:row.span.start,end:row.span.end,text:row.span.literal}}});
  }
  async function seedInventory(){
    await players([{id:inventory.selectedPlayerId,fullName:"Casey Mittelstadt",lastName:"Mittelstadt",position:"C",club:6},
      {id:8499002,fullName:"Luke Mittelstadt",lastName:"Mittelstadt",position:"D",club:8}]);
    for(const c of inventory.captures) await capture(c);
    for(const row of inventory.rows){
      const c=inventory.captures.find(c=>c.captureKey===row.captureKey)!;await mention(row,c);
      if(oracle.s0.eligibleIds.includes(row.id)){
        await seedAliasNewsReader(pool,{key:row.newsKey,captureKey:c.captureKey,originalId:c.originalStatusId,author:c.originalAuthor,
          publishedAt:c.publishedAt!,body:c.originalBody,literal:"Mittelstadt",start:row.span.start,teamId:6,
          carrierId:c.originalRole==="quoted"?c.carrierStatusId:undefined});
      }
    }
  }
  async function enumerate(limit:number,snapshot?:string) {
    const ids:string[]=[],sizes:number[]=[];let offset=0;let pinned=snapshot;
    for(;;){const {status,value}=await api("GET",{view:"mentions",name:"mittelstadt",limit,offset,snapshot:pinned});
      expect(status,JSON.stringify(value)).toBe(200);pinned=value.snapshot;sizes.push(value.items.length);
      ids.push(...value.items.map((r:any)=>r.id));if(value.nextOffset==null) break;offset=value.nextOffset;}
    return {ids,sizes,snapshot:pinned};
  }
  async function drain(){
    const results=[];
    for(let i=0;i<8;i++){const result=await runAliasDecisionJob(db);if(!result.claimed) break;
      results.push(result);await pool.query("update tweet_pipeline_jobs set next_attempt_at=now() where status='pending'");}
    return results;
  }
  async function beforeAfterSnapshot(){
    const [queue,captures,physicalCards,links,feed]=await Promise.all([
      pool.query("select to_jsonb(q) row from lineup_unresolved_player_names q order by id"),
      pool.query("select to_jsonb(c) row from line_source_snapshots c order by capture_key"),
      pool.query("select to_jsonb(n) row from news_feed_items n order by id"),
      pool.query("select to_jsonb(l) row from news_feed_item_players l order by id"),
      fetchNewsFeedItems({supabase:db,status:"published",limit:20}),
    ]);
    return {queue:queue.rows.map((x:any)=>x.row),captures:captures.rows,physicalCards:physicalCards.rows,links:links.rows,
      feed:new Map(feed.map(card=>[card.headline,card]))};
  }
  async function persistedWrites(){
    const totals=await pool.query(`select
      (select count(*) from player_alias_review_decisions)::int decisions,
      (select count(*) from tweet_pipeline_jobs)::int jobs,
      (select count(*) from lineup_player_name_aliases)::int aliases,
      (select count(*) from player_alias_review_corrections)::int corrections,
      (select count(*) from player_alias_review_reader_editions)::int editions,
      (select count(*) from player_alias_review_targets where queue_id is null)::int archived`);
    const targets=await pool.query(`select t.queue_id,j.job_key,t.state,t.frozen->>'revision' revision,
      t.frozen->'original' original,t.correction_id,edition.reader_key
      from player_alias_review_targets t left join tweet_pipeline_jobs j on j.payload->>'decisionId'=t.decision_id::text
      left join player_alias_review_reader_editions edition on edition.correction_id=t.correction_id order by t.queue_id`);
    return {totals:totals.rows[0],targets:targets.rows};
  }
  function claimEvents(card:NewsFeedItem|undefined):TweetPlayerEvent[]{
    return (card?.metadata?.interpretation as {events?:TweetPlayerEvent[]}|undefined)?.events??[];
  }
  async function compareA1Effects(before:Awaited<ReturnType<typeof beforeAfterSnapshot>>,expected:typeof oracle.arrivalOnly.writes,
    approved:ReadonlyArray<{id:string;revision:string}>,decisionId:string){
    const stored=await persistedWrites();
    expect(stored.totals).toEqual({decisions:expected.decisions,jobs:expected.decisions,aliases:expected.aliasWrites,
      corrections:expected.targetIds.length,editions:expected.readerEffects.length,archived:expected.archiveTargetIds.length});
    expect(stored.targets.map((target:any)=>target.queue_id)).toEqual(expected.targetIds);
    expect(stored.targets.filter((target:any)=>target.job_key===`alias-decision:${decisionId}`).map((target:any)=>target.queue_id)).toEqual(expected.jobTargetIds);
    const after=await beforeAfterSnapshot();
    expect(after.captures).toEqual(before.captures);expect(after.physicalCards).toEqual(before.physicalCards);expect(after.links).toEqual(before.links);
    const eligible=new Set(expected.targetIds);
    expect(after.queue.filter((row:any)=>!eligible.has(row.id))).toEqual(before.queue.filter((row:any)=>!eligible.has(row.id)));
    for(const original of before.queue.filter((row:any)=>eligible.has(row.id))){
      const current=after.queue.find((row:any)=>row.id===original.id);
      expect(current).toEqual({...original,status:"resolved",resolved_player_id:inventory.selectedPlayerId,updated_at:expect.any(String)});
      expect(current.updated_at).not.toBe(original.updated_at);
    }
    const verified=await pool.query(`select e.queue_id,e.data->'readers' readers from player_alias_review_events e
      where e.decision_id=$1 and kind='verified' order by e.queue_id`,[decisionId]);
    expect(verified.rows.map((row:any)=>row.queue_id)).toEqual(expected.targetIds);
    for(const [index,entry] of expected.readerEffects.entries()){
      const line=stored.targets[index];const prior=before.feed.get(entry.news.key);const current=after.feed.get(entry.news.key);
      const source=inventory.rows.find(row=>row.id===entry.id)!;
      expect(line).toMatchObject({state:"verified",reader_key:prior?.id,
        original:{start:source.span.start,end:source.span.end,literal:source.span.literal}});
      expect(timestampMicros(line.revision)).toBe(timestampMicros(approved.find(target=>target.id===entry.id)!.revision));
      expect(current).toMatchObject({headline:prior?.headline,blurb:prior?.blurb,published_at:prior?.published_at,
        source_posted_at:prior?.source_posted_at,source_attribution:prior?.source_attribution,card_status:entry.news.collateral.visibility});
      expect(prior?.players.find(link=>link.player_name===source.span.literal)?.player_id).toBe(entry.news.playerLink.before);
      expect(current?.players.find(link=>link.player_id===entry.news.playerLink.after)).toMatchObject({role:"subject"});
      const collateral=(card:NewsFeedItem|undefined)=>claimEvents(card).filter(event=>event.playerId!==inventory.selectedPlayerId);
      expect(collateral(current)).toEqual(collateral(prior));
      expect(collateral(current).map(event=>event.playerName)).toEqual(expect.arrayContaining([
        expect.stringContaining(entry.news.collateral.starter),expect.stringContaining(entry.news.collateral.injurySubject),
      ]));
      expect(claimEvents(current).find(event=>event.playerId===entry.news.playerLink.after)?.modality)
        .toBe(entry.news.collateral.claim==="conditional"?"tentative":entry.news.collateral.claim);
      expect(current?.alias_correction_ids).toEqual([line.correction_id]);
      expect(verified.rows[index].readers).toMatchObject([
        {surface:"news",key:prior?.id,changes:1,state:"verified",correctionId:line.correction_id},
        {surface:"lines",changes:entry.lines.readerChanges,state:"verified",correctionId:line.correction_id},
      ]);
      expect(verified.rows[index].readers[1].reason).toContain("no applicable unit");
    }
  }
  it("A1/A5 pages all 241 mentions, preserves arrivals and rejects the stale off-page target",async()=>{
    await seedInventory();
    const groups=await api("GET",{view:"groups"});expect(groups.value.items).toMatchObject([{spelling:"mittelstadt",mentions:241,posts:61}]);
    const fifty=await enumerate(50);expect(fifty.sizes).toEqual(oracle.pageSizes[50]);expect(fifty.ids).toEqual(oracle.s0.orderedIds);
    const two=await enumerate(200,fifty.snapshot);expect(two.sizes).toEqual(oracle.pageSizes[200]);expect(two.ids).toEqual(fifty.ids);
    const request={mode:"apply",spelling:"mittelstadt",playerId:inventory.selectedPlayerId};
    const read=db.rpc;const captures=new Set<string>();
    db.rpc=(name:string,args:any)=>{
      if(name==="alias_review_read_dependency"&&args.p_dep.table==="line_source_snapshots"&&args.p_dep.where.capture_key) captures.add(args.p_dep.where.capture_key);
      return read(name,args);
    };
    let frozen:any;
    try{frozen=await preview(request);}finally{db.rpc=read;}
    expect([...captures].sort()).toEqual([...oracle.s0.captureKeys].sort());
    expect(frozen.targetPageSizes).toEqual(oracle.pageSizes[50]);
    expect(frozen.targets.map((target:any)=>target.key)).toEqual(oracle.s0.orderedIds);
    for(const [classification,ids] of [["eligible",oracle.s0.eligibleIds],["held",oracle.s0.held.map(x=>x.id)],
      ["unavailable",oracle.s0.unavailable.map(x=>x.id)],["unchanged",oracle.s0.unchangedIds]] as const){
      expect(frozen.targets.filter((target:any)=>target.classification===classification).map((target:any)=>target.key).sort()).toEqual([...ids].sort());
    }
    expect(frozen.counts).toEqual({eligible:3,held:237,unavailable:1,unchanged:0});
    await capture(inventory.arrival.capture);await mention(inventory.arrival.row,inventory.arrival.capture);
    expect((await enumerate(200,fifty.snapshot)).ids).toEqual(fifty.ids);
    await capture(inventory.changedP220Capture,true);
    const changed=inventory.changedP220;
    await pool.query("update lineup_unresolved_player_names set context_text=$2,updated_at=$3,metadata=jsonb_set(metadata,'{evidence}',$4::jsonb),team_id=8 where id=$1",
      [changed.id,inventory.changedP220Capture.originalBody,changed.revision,JSON.stringify({start:changed.span.start,end:changed.span.end,text:"Mittelstadt"})]);
    const before=await beforeAfterSnapshot();
    expect((await confirm(frozen)).status).toBe(409);
    expect(await persistedWrites()).toEqual({totals:{decisions:0,jobs:0,aliases:0,corrections:0,editions:0,archived:0},targets:[]});
    expect(await beforeAfterSnapshot()).toEqual(before);
    const refreshed=await preview(request);
    expect(refreshed.targets.map((target:any)=>target.key)).toEqual(oracle.changedOffPage.rePreview.orderedIds);
    expect(refreshed.targets.filter((t:any)=>t.classification==="eligible").map((t:any)=>t.key)).toEqual(oracle.changedOffPage.rePreview.eligibleIds);
    const decision=await confirm(refreshed);expect(decision.status,JSON.stringify(decision.value)).toBe(200);
    expect((await confirm(refreshed)).value.decisionId).toEqual(decision.value.decisionId);
    const runs=await drain();expect(runs.map(x=>x.verifiedClears),JSON.stringify(runs)).toContain(2);
    expect((await enumerate(200)).ids.sort()).toEqual([...oracle.changedOffPage.rePreview.retainedOpenIds].sort());
    await compareA1Effects(before,oracle.changedOffPage.rePreview.writes,oracle.changedOffPage.rePreview.approved,decision.value.decisionId);
  },120000);
  it("A1 applies the frozen three when the only change is a late arrival",async()=>{
    await seedInventory();const frozen=await preview({mode:"apply",spelling:"mittelstadt",playerId:inventory.selectedPlayerId});
    await capture(inventory.arrival.capture);await mention(inventory.arrival.row,inventory.arrival.capture);
    const before=await beforeAfterSnapshot();
    const r=await confirm(frozen);expect(r.status,JSON.stringify(r.value)).toBe(200);const runs=await drain();
    expect(runs.reduce((n,x)=>n+(x.verifiedClears??0),0),JSON.stringify(runs)).toBe(3);
    expect((await enumerate(200)).ids.sort()).toEqual([...oracle.arrivalOnly.retainedOpenIds].sort());
    await compareA1Effects(before,oracle.arrivalOnly.writes,oracle.s0.approved,r.value.decisionId);
  },120000);
  async function seedSource(body:string,literal:string,number:number,options:{status?:"published"|"draft";news?:boolean;publishedAt?:string}={}){
    const {row,capture}=fixtureAliasOriginal(body,literal,number,options.publishedAt??"2026-12-04T16:53:01.052Z");
    await insert("line_source_snapshots",{...capture,snapshot_date:"2026-12-04"});
    await insert("lineup_unresolved_player_names",{...row,dedupe_key:row.id,metadata:{...row.metadata,sourcePublishedAt:capture.tweet_posted_at}});
    if(options.news!==false) await seedAliasNewsReader(pool,{key:"fixture-card-"+number,captureKey:capture.capture_key,originalId:capture.tweet_id,author:capture.source_handle,
      publishedAt:capture.tweet_posted_at!,body,literal,start:body.indexOf(literal),cardStatus:options.status});
    return row;
  }
  async function eventCount(kind:string){return (await pool.query("select count(*)::int n from player_alias_review_events where kind=$1",[kind])).rows[0].n;}
  async function withStaleNewsEditions<T>(work:()=>Promise<T>){
    const from=db.from;
    db.from=(table:string)=>{
      if(table!=="player_alias_review_reader_editions") return from(table);
      const q:any={select:()=>q,eq:()=>q,in:()=>q,order:()=>q,range:()=>q,lte:()=>q,then:(ok:any)=>Promise.resolve({data:[],error:null}).then(ok)};
      return q;
    };
    try{return await work();}finally{db.from=from;}
  }
  async function briefing(render=false){
    const now=(await pool.query("select clock_timestamp()+interval '1 second' report_time")).rows[0].report_time;
    const backlog=await readTweetBacklog({client:db,now,writeSnapshot:false});
    if(render){
      const section=renderToStaticMarkup(createElement(TweetBacklogSection,{backlog}));
      expect(section).toMatch(/1 decision(?:s were| was) recorded/);
      expect(section).toContain("The worker made 4 target attempts.");
      expect(section).toContain("2 mentions cleared and 2 reader changes were verified.");
    }
    return backlog.aliasReview;
  }
  it("A2 clears both synthetic original spans with one decision and guards the rest of each post",async()=>{
    await players(fixtureIdentityPlayers);
    const qualified=[];
    for(const [i,source] of caseyOriginals.entries()) qualified.push(await seedSource(source.body,source.literal,20+i));
    await seedSource("Montréal's Mittelstadt may return tomorrow.","Mittelstadt",22,{news:false});
    await seedSource("Boston's Mittelstadt played last year.","Mittelstadt",23,{news:false});
    await seedSource("Mittelstadt may return tomorrow.","Mittelstadt",24,{news:false});
    const baseline=await beforeAfterSnapshot();
    const p=await preview({spelling:"mittelstadt",mode:"apply",playerId:CASEY_ID});
    expect(p.counts,JSON.stringify(p.targets.map((t:any)=>[t.key,t.classification,t.reason]))).toEqual({eligible:2,held:3,unavailable:0,unchanged:0});
    const eligible=p.targets.filter((t:any)=>t.classification==="eligible");
    expect(eligible.map((t:any)=>[t.original.hash,t.original.start,t.original.end]).sort()).toEqual(caseyOriginals.map(s=>[s.hash,s.start,s.end]).sort());
    const accepted=await confirm(p);expect(accepted.status,JSON.stringify(accepted.value)).toBe(200);
    expect(await briefing()).toMatchObject({decisions:1,workerAttempts:0,verifiedMentions:0,readerChanges:0,awaiting:2,liveMentions:5});
    const stale=await withStaleNewsEditions(()=>runAliasDecisionJob(db));
    expect(stale).toMatchObject({examined:2,verifiedClears:0});
    expect(await briefing()).toMatchObject({decisions:1,workerAttempts:2,verifiedMentions:0,readerChanges:0,awaiting:2,liveMentions:5});
    for(const target of stale.outcomes??[]){
      expect((await api("POST",{action:"retry",targetId:target.id,reason:"The native reader refreshed."})).status).toBe(200);
    }
    const runs=await drain();expect(runs.reduce((n,r)=>n+(r.verifiedClears??0),0),JSON.stringify(runs)).toBe(2);
    expect(await briefing(true)).toMatchObject({decisions:1,workerAttempts:4,verifiedMentions:2,readerChanges:2,awaiting:0,liveMentions:3});
    expect(await eventCount("recorded")).toBe(1);expect(await eventCount("verified")).toBe(2);
    expect((await pool.query("select count(*)::int n from lineup_player_name_aliases")).rows[0].n).toBe(0);
    const after=await pool.query("select e.data->'readers' readers,q.context_text from player_alias_review_events e join lineup_unresolved_player_names q on q.id=e.queue_id where kind='verified'");
    expect(after.rows.map((v:any)=>v.context_text).sort()).toEqual(caseyOriginals.map(s=>s.body).sort());
    for(const row of after.rows){
      const news=row.readers.find((r:any)=>r.surface==="news");
      expect(news.changes).toBe(1);expect(JSON.stringify(news.observed)).toContain("possible_return");
      expect(JSON.stringify(news.observed)).toContain("Pastrnak");expect(JSON.stringify(news.observed)).toContain("Swayman");
    }
    const readback=await beforeAfterSnapshot();
    expect(readback.captures).toEqual(baseline.captures);expect(readback.physicalCards).toEqual(baseline.physicalCards);
    expect(readback.links).toEqual(baseline.links);
    const approvedIds=qualified.map(row=>row.id).sort();
    expect((await pool.query("select queue_id from player_alias_review_targets where decision_id=$1 order by queue_id",[accepted.value.decisionId]))
      .rows.map((target:any)=>target.queue_id)).toEqual(approvedIds);
    expect(readback.queue.filter((row:any)=>!approvedIds.includes(row.id))).toEqual(baseline.queue.filter((row:any)=>!approvedIds.includes(row.id)));
    for(const [key,original] of baseline.feed){
      const current=readback.feed.get(key);
      expect(current).toMatchObject({blurb:original.blurb,source_attribution:original.source_attribution,
        published_at:original.published_at,source_posted_at:original.source_posted_at});
      expect(claimEvents(current).filter(event=>event.playerId!==CASEY_ID)).toEqual(claimEvents(original));
      expect(claimEvents(current).find(event=>event.playerId===CASEY_ID)).toMatchObject({state:"possible_return",modality:"tentative"});
    }
    expect((await enumerate(50)).ids).toHaveLength(3);
  });
  it.each(["apply","save_apply"])("A4 verifies two pending mentions with history inaccessible in %s mode",async(mode)=>{
    await players(fixtureIdentityPlayers);
    const reusable=mode==="save_apply", name=reusable?"JHughes":"Mittelstadt", playerId=reusable?8481559:CASEY_ID;
    const nameKey=name.toLowerCase();
    const hot=reusable?"New Jersey Devils forward JHughes may return tomorrow. Jack Hughes is listed as JHughes.":"Boston's Mittelstadt may return tomorrow.";
    const a=await seedSource(hot,name,41,{news:false});
    const b=await seedSource(hot,name,42,{news:false,publishedAt:"2026-11-24T15:22:11Z"});
    const hold=await seedSource(name+" may return tomorrow.",name,43,{news:false});
    const sentinel=fixtureAliasOriginal(hot,name,44);await insert("line_source_snapshots",sentinel.capture);
    const previousRpc=db.rpc;
    let archiveRequests=0;
    db.rpc=async(n:string,args:any)=>{if(n.includes("archive")){archiveRequests++;return {data:null,error:{code:"08006",message:"History partition offline"}};}return previousRpc(n,args);};
    const p=await preview({mode,spelling:nameKey,queueId:a.id,playerId});
    expect(p.counts,JSON.stringify(p.targets.map((t:any)=>t.reason))).toEqual({eligible:2,held:1,unavailable:0,unchanged:0});
    const result=await confirm(p);expect(result.status,JSON.stringify(result.value)).toBe(200);
    const jobs=await drain();expect(jobs.reduce((n,j)=>n+(j.verifiedClears??0),0),JSON.stringify(jobs)).toBe(2);
    expect(archiveRequests).toBe(0);
    const left=await api("GET",{view:"mentions",name:nameKey});expect(left.value.items.map((r:any)=>r.id)).toEqual([hold.id]);
    const effects=(await pool.query("select queue_id from player_alias_review_targets order by queue_id")).rows.map((r:any)=>r.queue_id);
    expect(effects).toEqual([a.id,b.id].sort());
    expect((await pool.query("select count(*)::int n from lineup_player_name_aliases")).rows[0].n).toBe(Number(reusable));
    db.rpc=previousRpc;
  });
  it("A7 holds an early queue write behind a stale ordinary reader and finalizes its original correction once",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",51);
    const p=await preview({mode:"mention",scope:"pending",queueId:row.id,playerId:CASEY_ID});
    expect(p.counts.eligible,JSON.stringify(p.targets)).toBe(1);await confirm(p);
    // Only the ordinary feed's edition fetch is stale. Authoritative receipt and write paths still use PostgreSQL.
    const first=await withStaleNewsEditions(()=>runAliasDecisionJob(db));
    expect(first.verifiedClears,JSON.stringify(first)).toBe(0);
    const persisted=await pool.query("select t.id,t.correction_id,t.reason,q.status from player_alias_review_targets t join lineup_unresolved_player_names q on q.id=t.queue_id");
    const t=persisted.rows[0];expect(t.status).toBe("resolved");expect(t.reason).toBe("Awaiting verification — reader stale");
    expect((await api("GET",{view:"groups"})).value.items[0].mentions).toBe(1);expect((await api("GET",{view:"mention",unresolvedId:row.id})).value.item.open).toBe(true);
    expect(await eventCount("verified")).toBe(0);expect((await api("GET",{view:"progress"})).value.progress.decisions).toBe(0);
    const noop=await pool.query("update lineup_unresolved_player_names set status='resolved' where id=$1 and updated_at=$2 returning id",[row.id,row.updated_at]);
    expect(noop.rowCount).toBe(0);
    const retry=await api("POST",{action:"retry",targetId:t.id,reason:"Normal reader refreshed."});expect(retry.status).toBe(200);
    const last=await runAliasDecisionJob(db);expect(last.verifiedClears,JSON.stringify(last)).toBe(1);
    expect((await pool.query("select id from player_alias_review_corrections")).rows).toEqual([{id:t.correction_id}]);
    expect((await runAliasDecisionJob(db)).claimed).toBe(false);expect(await eventCount("verified")).toBe(1);
  });
  it("carries verified and ignored receipts through compatible source refreshes and keeps material source changes open",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",62);
    const quote=inventory.captures.find(candidate=>candidate.originalRole==="quoted")!;
    const ignoredRow=inventory.rows.find(candidate=>candidate.captureKey===quote.captureKey)!;
    await capture(quote);await mention(ignoredRow,quote);
    const correction=await confirm(await preview({mode:"mention",queueId:row.id,playerId:CASEY_ID}));
    expect(correction.status).toBe(200);expect((await runAliasDecisionJob(db)).verifiedClears).toBe(1);
    const ignored=await confirm(await preview({mode:"ignore",queueId:ignoredRow.id,reason:"Preserve the exact historical disposition."}));
    expect(ignored.status).toBe(200);
    const state=async()=>Object.fromEntries((await pool.query(`select distinct on (queue_id) queue_id,open,disposition
      from player_alias_review_queue_history where queue_id in ($1,$2) order by queue_id,seq desc`,[row.id,ignoredRow.id]))
      .rows.map((entry:any)=>[entry.queue_id,[entry.open,entry.disposition]]));
    const closed={[row.id]:[false,"verified"],[ignoredRow.id]:[false,"ignored"]};
    expect(await state()).toEqual(closed);
    await pool.query("update line_source_snapshots set metadata=metadata||'{\"parseAttempt\":2}',updated_at=clock_timestamp() where capture_key=$1",[row.metadata!.captureKey]);
    await pool.query("update line_source_snapshots set raw_text='A refreshed wrapper caption',enriched_text='A refreshed wrapper caption',updated_at=clock_timestamp() where capture_key=$1",[quote.captureKey]);
    expect(await state()).toEqual(closed);
    const creditBefore=(await api("GET",{view:"progress"})).value.progress;
    await pool.query("update line_source_snapshots set raw_text=raw_text||' The credited body changed.',updated_at=clock_timestamp() where capture_key=$1",[row.metadata!.captureKey]);
    await pool.query("update line_source_snapshots set metadata=metadata-'quotedPostedAt',updated_at=clock_timestamp() where capture_key=$1",[quote.captureKey]);
    const reopened={[row.id]:[true,"source_reopened"],[ignoredRow.id]:[true,"source_reopened"]};
    expect(await state()).toEqual(reopened);
    await pool.query("update lineup_unresolved_player_names set metadata=metadata||'{\"deliveryNote\":\"unchanged source\"}' where id in ($1,$2)",[row.id,ignoredRow.id]);
    expect(await state()).toEqual(reopened);
    expect((await api("GET",{view:"progress"})).value.progress).toMatchObject({mentions:creditBefore.mentions,reopens:2,liveMentions:2});
    expect(await eventCount("verified")).toBe(1);expect(await eventCount("ignored")).toBe(1);
  });
  it("requires the issued confirmation key and rejects reuse across different frozen intents",async()=>{
    const one=await seedSource("A synthetic non-player phrase: Review Token.","Review Token",63,{news:false});
    const two=await seedSource("Keep this older Review Token pending.","Review Token",64,{news:false});
    const first=await preview({mode:"ignore",queueId:one.id,reason:"Ignore this one literal."});
    const other=await preview({mode:"defer",queueId:two.id,reason:"Leave this other literal open."});
    expect((await confirm({...first,idempotencyKey:randomUUID()})).status).toBe(409);
    expect((await confirm({...other,idempotencyKey:first.idempotencyKey})).status).toBe(409);
    expect((await persistedWrites()).totals).toEqual({decisions:0,jobs:0,aliases:0,corrections:0,editions:0,archived:0});
    const accepted=await confirm(first);expect(accepted.status,JSON.stringify(accepted.value)).toBe(200);
    expect((await confirm(first)).value).toMatchObject({decisionId:accepted.value.decisionId,reused:true});
    const before=await persistedWrites();
    expect((await confirm({...other,idempotencyKey:first.idempotencyKey})).status).toBe(409);
    expect((await confirm({...first,idempotencyKey:randomUUID()})).status).toBe(409);
    expect((await api("POST",{action:"confirm",previewId:first.id,idempotencyKey:first.idempotencyKey,queueId:two.id,mode:"apply"})).status).toBe(409);
    expect(await persistedWrites()).toEqual(before);
  });
  it("keeps a target open when an editor changes the reader after its verified response",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",65);
    const selection=await preview({mode:"mention",queueId:row.id,playerId:CASEY_ID});
    expect((await confirm(selection)).status).toBe(200);
    const rpc=db.rpc;let editorWrites=0;
    db.rpc=async(name:string,args:any)=>{
      if(name==="alias_review_finish_target"&&args.p_state==="verified"){
        const written=await pool.query("update news_feed_items set headline='Latest editor headline',updated_at=clock_timestamp() where source_tweet_id=$1",[row.tweet_id]);
        editorWrites+=written.rowCount??0;
      }
      return rpc(name,args);
    };
    let result:Awaited<ReturnType<typeof runAliasDecisionJob>>;
    try{result=await runAliasDecisionJob(db);}finally{db.rpc=rpc;}
    expect(editorWrites).toBe(1);
    expect(result).toMatchObject({verifiedClears:0,outcomes:[{state:"conflict"}]});
    expect((await api("GET",{view:"mention",unresolvedId:row.id})).value.item.open).toBe(true);
    expect(await eventCount("verified")).toBe(0);
    expect(await briefing()).toMatchObject({decisions:1,workerAttempts:1,verifiedMentions:0,readerChanges:0,failed:1});
    expect((await fetchNewsFeedItems({supabase:db,status:"published",limit:10}))[0]?.headline).toBe("Latest editor headline");
  });
  it("requires the exact edition frontier when resuming a correction already shown by the reader",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",66);
    expect((await confirm(await preview({mode:"mention",queueId:row.id,playerId:CASEY_ID}))).status).toBe(200);
    const rpc=db.rpc;let omitted=0;
    db.rpc=(name:string,args:any)=>{
      if(name==="alias_review_finish_target"&&args.p_state==="verified"){
        const witnesses=args.p_witness.map((w:any)=>{
          if(w.surface!=="news") return w;
          omitted+=w.guards.length;
          return {...w,guards:[]};
        });
        return rpc(name,{...args,p_witness:witnesses});
      }
      return rpc(name,args);
    };
    let attempt:Awaited<ReturnType<typeof runAliasDecisionJob>>;
    try{attempt=await runAliasDecisionJob(db);}finally{db.rpc=rpc;}
    expect(omitted).toBe(1);
    expect(attempt).toMatchObject({verifiedClears:0,outcomes:[{state:"awaiting"}]});
    const target=(await pool.query("select id,correction_id,reason from player_alias_review_targets")).rows[0];
    expect(target.reason).toContain("no matching reader edition frontier");
    expect((await api("GET",{view:"mention",unresolvedId:row.id})).value.item.open).toBe(true);
    expect(await eventCount("verified")).toBe(0);
    expect((await api("POST",{action:"retry",targetId:target.id,reason:"Reverify the exact edition frontier."})).status).toBe(200);
    expect(await runAliasDecisionJob(db)).toMatchObject({verifiedClears:1});
    expect((await pool.query("select id from player_alias_review_corrections")).rows).toEqual([{id:target.correction_id}]);
    expect((await runAliasDecisionJob(db)).claimed).toBe(false);
  });
  it("A5 fences concurrent source and roster writers and exposes the database grants",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",61,{news:false});
    const request={mode:"mention",scope:"pending",queueId:row.id,playerId:CASEY_ID};
    for(const query of [
      ["update line_source_snapshots set updated_at=clock_timestamp() where capture_key=$1",row.metadata!.captureKey],
      ['update rosters set "sweaterNumber"=37 where "playerId"=$1',CASEY_ID],
    ]){
      const selection=await preview(request), writer=await pool.connect();
      try{
        await writer.query("begin");await writer.query(query[0],[query[1]]);
        expect((await confirm(selection)).status).toBe(409);
      }finally{await writer.query("rollback");writer.release();}
    }
    const grants=await pool.query("select has_table_privilege('anon','player_alias_review_targets','select') a, has_table_privilege('authenticated','player_alias_review_corrections','insert') h, has_function_privilege('authenticated','alias_review_confirm(uuid,jsonb,uuid)','execute') rpc,has_function_privilege('service_role','alias_review_confirm(uuid,jsonb,uuid)','execute') service,has_table_privilege('service_role','player_alias_review_events','update') edit,has_function_privilege('service_role','alias_review_projection_original(jsonb)','execute') original,has_function_privilege('anon','alias_review_projection_original(jsonb)','execute') anon_original");
    // Production's owner-only function default: the Lines projection index needs this grant (Dec 6-8 outage).
    expect(grants.rows[0]).toEqual({a:false,h:false,rpc:false,service:true,edit:false,original:true,anon_original:false});
    expect(await eventCount("recorded")).toBe(0);
  });
  it("A6 verifies a private News disposition against a healthy control without publishing a claim",async()=>{
    await players(fixtureIdentityPlayers);
    const row=await seedSource(caseyOriginals[0].body,"Mittelstadt",62,{status:"draft"});
    await seedSource("Boston's Mittelstadt may return tomorrow.","Mittelstadt",63);
    const p=await preview({mode:"mention",scope:"pending",queueId:row.id,playerId:CASEY_ID});
    expect(p.targets[0].readers.map((r:any)=>r.outcome)).toEqual(["withheld","not_applicable"]);
    expect((await confirm(p)).status).toBe(200);const run=await runAliasDecisionJob(db);
    expect(run.verifiedClears,JSON.stringify(run)).toBe(1);
    const events=await pool.query("select data->'readers' readers from player_alias_review_events where kind='verified'");
    expect(events.rows[0].readers.map((r:any)=>r.changes)).toEqual([0,0]);
    expect((await pool.query("select card_status from news_feed_items where source_tweet_id=$1",[row.tweet_id])).rows[0].card_status).toBe("draft");
    const returned=await api("GET",{view:"mention",unresolvedId:row.id});expect(returned.value.item.open).toBe(false);
  });
  it("A9 reverses the still-owned alias effects, retains a later manual edit, and retries the same undo",async()=>{
    await players(fixtureIdentityPlayers);
    const text="New Jersey Devils forward JHughes may return tomorrow. Jack Hughes is listed as JHughes.";
    const one=await seedSource(text,"JHughes",71,{news:false}), two=await seedSource(text,"JHughes",72,{news:false});
    const intent=await preview({mode:"save_apply",scope:"pending",spelling:"jhughes",queueId:one.id,playerId:8481559});
    expect(intent.counts.eligible).toBe(2);
    const saved=await confirm(intent);expect(saved.status,JSON.stringify(saved.value)).toBe(200);
    expect((await runAliasDecisionJob(db)).verifiedClears).toBe(2);
    const version=(await pool.query("select * from player_alias_rule_versions")).rows[0];
    const asOf=await pool.query("select alias,team_id,position_group from alias_review_rules_at(array[1],$1,0,20)",[version.effective_at.toISOString().slice(0,-1)+"999Z"]);
    expect(asOf.rows[0]?.alias).toBe("JHughes");
    await pool.query("update lineup_unresolved_player_names set resolved_player_id=8482684,updated_at=clock_timestamp() where id=$1",[two.id]);
    const rev=await preview({mode:"undo",scope:"pending",decisionId:saved.value.decisionId,reason:"Verified report correction"});
    expect(rev.targets.map((t:any)=>[t.key,t.classification])).toEqual([[one.id,"eligible"],[two.id,"held"]]);
    const accepted=await confirm(rev);expect(accepted.status,JSON.stringify(accepted.value)).toBe(200);
    const job=await runAliasDecisionJob(db);expect(job.outcomes,JSON.stringify(job)).toMatchObject([{state:"reopened",newClears:0}]);
    const rows=await pool.query("select id,status,resolved_player_id from lineup_unresolved_player_names order by id");
    expect(rows.rows).toEqual([{id:one.id,status:"pending",resolved_player_id:null},{id:two.id,status:"resolved",resolved_player_id:8482684}]);
    expect((await pool.query("select count(*)::int n from alias_review_rules_at(array[1],clock_timestamp(),0,20)")).rows[0].n).toBe(0);
    expect((await pool.query("select count(*)::int n from alias_review_rules_at(array[1],(select effective_at from player_alias_rule_versions),0,20)")).rows[0].n).toBe(1);
    expect((await confirm(rev)).value.decisionId).toBe(accepted.value.decisionId);expect(await eventCount("reopened")).toBe(1);
  });
  it("R6/A5 requires a separate replacement for a different scope, preserves old clocks, and can restore it",async()=>{
    await players(fixtureIdentityPlayers);
    const text="New Jersey Devils forward JHughes may return tomorrow. Jack Hughes is listed as JHughes.";
    const row=await seedSource(text,"JHughes",79,{news:false});
    const old=await pool.query("insert into lineup_player_name_aliases(alias,normalized_alias,player_id,player_name,team_id,position_group,source,updated_at) values('JHughes','jhughes',8481559,'Jack Hughes',8,'D','manual','2026-10-01') returning id");
    const req={scope:"pending",queueId:row.id,spelling:"jhughes",playerId:8481559};
    const ordinary=await preview({...req,mode:"save"});expect(ordinary.existingRule).toMatchObject({aliasId:old.rows[0].id,teamId:8,positionGroup:"D"});
    expect((await confirm(ordinary)).status).toBe(409);
    const change=await preview({...req,mode:"replace",reason:"Correct this future rule using the current retained original."});
    const confirmed=await confirm(change);expect(confirmed.status,JSON.stringify(confirmed.value)).toBe(200);
    const current=await pool.query("select source,team_id,position_group from alias_review_rules_at(array[1,8],clock_timestamp(),0,50)");
    expect(current.rows).toEqual([{source:"grouped_review",team_id:1,position_group:"F"}]);
    const earlier=await pool.query("select source,team_id,position_group from alias_review_rules_at(array[1,8],'2026-11-01',0,50)");
    expect(earlier.rows).toEqual([{source:"manual",team_id:8,position_group:"D"}]);
    const before=await pool.query("select updated_at::text as stamp from lineup_player_name_aliases where id=$1",[old.rows[0].id]);
    const same=await confirm(await preview({...req,mode:"save"}));expect(same.status).toBe(200);
    expect((await pool.query("select updated_at::text as stamp from lineup_player_name_aliases where id=$1",[old.rows[0].id])).rows).toEqual(before.rows);
    expect((await pool.query("select status from lineup_unresolved_player_names where id=$1",[row.id])).rows[0].status).toBe("pending");
    expect((await pool.query("select count(*)::int n from tweet_pipeline_jobs")).rows[0].n).toBe(0);
    const back=await preview({scope:"pending",mode:"undo",decisionId:confirmed.value.decisionId,reason:"Restore earlier scope for future use"});
    expect((await confirm(back)).status).toBe(200);
    expect((await pool.query("select source,team_id,position_group from alias_review_rules_at(array[1,8],clock_timestamp(),0,50)")).rows).toEqual(earlier.rows);
  });
  it("A1 uses the spelling index for a complete snapshot and sorts the matching rows by original publication", async () => {
    await pool.query(`insert into player_alias_review_queue_history(queue_id,spelling,original_id,published_at,open,disposition,kind,row_data)
      select gen_random_uuid(),case when n<=241 then 'sample' else 'unrelated-'||n end,n::text,
        case when n=50 then null else '2026-12-04T12:00:00Z'::timestamptz+(n%3)*interval '1 minute' end,
        true,'open','arrival','{}' from generate_series(1,6000) n`);
    await pool.query("analyze player_alias_review_queue_history");
    // EXPLAIN the installed SQL body so the function-call wrapper cannot hide its planned predicates.
    const {rows:[fn]}=await pool.query("select prosrc from pg_proc where oid='public.alias_review_open_at(bigint,text)'::regprocedure");
    const selectOpen=fn.prosrc.replace(/\bp_snapshot\b/g,"$1::bigint").replace(/\bp_name\b/g,"$2::text");
    const {rows}=await pool.query(`explain (analyze,format json) select * from (${selectOpen}) q
      order by published_at desc nulls last,original_id collate "C" nulls last,queue_id limit 50`,["9223372036854775807","sample"]);
    const plan=rows[0]["QUERY PLAN"][0].Plan;
    const nodes:any[]=[];
    const visit=(node:any)=>{nodes.push(node);(node.Plans??[]).forEach(visit);};
    visit(plan);
    expect(plan["Actual Rows"]).toBe(50);
    expect(nodes.some(node=>node["Index Name"]==="player_alias_review_history_group")).toBe(true);
    expect(nodes.some(node=>node["Sort Key"]?.some((key:string)=>key.includes("published_at")))).toBe(true);
    expect(nodes.filter(node=>node["Node Type"]==="Seq Scan"&&node["Relation Name"]==="player_alias_review_queue_history")).toEqual([]);
  });

  it("keeps the queue inspectable and parks new review decisions during a scheduler handoff", async () => {
    const source=inventory.captures[0]!;
    await capture(source);
    await mention(inventory.rows[0],source);
    vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY","false");
    try {
      const page=await api("GET",{view:"mentions",name:"mittelstadt"});
      expect(page.status).toBe(200);
      expect(page.value.writesReady).toBe(false);
      const stopped=await api("POST",{action:"preview",scope:"pending",mode:"apply",spelling:"mittelstadt",playerId:8479999});
      expect(stopped.status).toBe(409);
      expect(stopped.value.message).toMatch(/read-only/);
      const count=await pool.query("select count(*)::int as n from player_alias_review_previews");
      expect(count.rows[0].n).toBe(0);
    } finally {
      vi.stubEnv("PLAYER_ALIAS_GROUPED_REPLAY_POST_READY","true");
    }
  });
  it("A5 uses the signed-in actor and limits email authority to its one UUID",async()=>{
    const [one,two]=inventory.rows;
    const token=createPlayerAliasReviewToken({unresolvedId:one!.id})!;
    const former=createPlayerAliasQueueReviewToken()!;
    const source=inventory.captures[0]!;
    await capture(source);await mention(one,source);await mention(two,source);
    expect((await api("GET",{view:"mention",unresolvedId:one!.id,reviewToken:token},null)).status).toBe(200);
    expect((await api("GET",{view:"mention",unresolvedId:two!.id,reviewToken:token},null)).status).toBe(401);
    expect((await api("GET",{view:"groups",reviewToken:former},null)).status).toBe(401);
    expect((await api("GET",{view:"groups",unresolvedId:one!.id,reviewToken:token},null)).status).toBe(403);
    expect((await api("GET",{view:"groups"},"fixture-worker")).status).toBe(403);
    expect((await api("POST",{action:"save_prospective_alias"},"fixture-worker")).status).toBe(403);
    const s=await api("POST",{action:"preview",scope:"pending",mode:"ignore",reason:"Confirmed non-player",queueId:one!.id,unresolvedId:one!.id,reviewToken:token},null);
    expect(s.status,JSON.stringify(s.value)).toBe(200);
    const saved=await api("POST",{action:"confirm",previewId:s.value.preview.id,idempotencyKey:s.value.preview.idempotencyKey,unresolvedId:one!.id,reviewToken:token},null);
    expect(saved.status,JSON.stringify(saved.value)).toBe(200);
    const actor=await pool.query("select actor from player_alias_review_decisions");expect(actor.rows[0].actor).toEqual({kind:"link",id:one!.id});
    const admin=await api("POST",{action:"preview",mode:"defer",scope:"pending",queueId:two!.id,unresolvedId:two!.id,
      reviewToken:createPlayerAliasReviewToken({unresolvedId:two!.id}),reason:"More evidence needed"});
    await confirm(admin.value.preview);expect((await pool.query("select actor from player_alias_review_decisions where mode='defer'")).rows[0].actor.id).toBe("reviewer-a");
    expect((await api("POST",{action:"confirm",previewId:admin.value.preview.id,idempotencyKey:s.value.preview.idempotencyKey},null)).status).toBe(401);
  });
});
