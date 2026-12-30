import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {isDeepStrictEqual} from "node:util";
import {createFlowwowPageLoader} from "./flowwow-page-loader.mjs";
import {collectFlowwowSnapshot} from "./flowwow-snapshot-guard.mjs";
import {loadPreviousDraft} from "./flowwow-previous-draft-guard.mjs";
import {prepareFlowwowCandidate} from "./flowwow-candidate.mjs";
import {buildCatalog} from "./catalog-auto-sync.mjs";
import {stageFlowwowArtifacts} from "./flowwow-stage-artifacts.mjs";

const baseline="f7375afeb768514623cc543a50194c6dbf2221cbfe55d73a70ce00e3f94b6148";
const catalog="data/flowera-catalog-draft.json", season="assets/seasonal/settings.json";
const feeds=["yandex.yml","vk.yml"];
const hash=value=>createHash("sha256").update(value).digest("hex");
const id=p=>String(p.productId);
const index=items=>new Map(items.map(p=>[id(p),p]));
function check(ok){if(!ok)throw Error("Recovery refused");}
function visible(d){
  const hidden=new Set(d.hiddenProductIds.map(String));
  return new Set(d.products.filter(p=>p.isActive===true && p.isArchived===false &&
    p.reviewStatus==="price_approved" && p.floweraPrice>0 && !hidden.has(id(p))).map(id));
}
function offers(xml){
  const ids=new Set([...xml.matchAll(/<offer id="(\d+)"/g)].map(m=>m[1]));
  check(ids.size>0 && ids.size===(xml.match(/<offer\s/g)||[]).length);
  return ids;
}
function exactLoss(before,after,inactive){
  for(const key of before)check(after.has(key)===!inactive.has(key));
  for(const key of inactive)check(!after.has(key));
}

// Pure with respect to the checkout. Existing feed generators use isolated temporary files.
export async function planRecovery({previous,seasonBytes,oldFeeds,makeLoader,shopId,syncedAt,revision}){
  const read=async()=>index(await collectFlowwowSnapshot(makeLoader()));
  const source=await read();
  check(source.size===298 && isDeepStrictEqual(source,await read()));
  const inactive=new Set(), old=index(previous.products), oldVisible=visible(previous);
  check(old.size===147 && oldVisible.size===139);
  for(const key of old.keys()){
    const p=source.get(key);
    check(p && p.isArchived===false && typeof p.isActive==="boolean");
    if(!p.isActive)inactive.add(key);
  }
  check(inactive.size===49);
  // Use the normal retention policy for removed approvals. Never filter source rows.
  const removed=previous.products.filter(p=>inactive.has(id(p)));
  const retainedApprovals=buildCatalog([],{...previous,products:removed},syncedAt).retainedApprovals;
  const products=previous.products.filter(p=>!inactive.has(id(p)));
  const adjusted={...previous,products,total:products.length,retainedApprovals};
  const items=[...source.values()].sort((a,b)=>id(a).localeCompare(id(b)));
  const candidate=await prepareFlowwowCandidate({
    readDraft:async()=>JSON.stringify(adjusted),shopId,syncedAt,minRetainedFraction:1,
    loadPage:async({page})=>{check(page===0);return {total:items.length,items};}
  });
  const draft=candidate.draft, next=index(draft.products), shown=visible(draft);
  exactLoss(old.keys(),next,inactive);
  exactLoss(oldVisible,shown,inactive);
  check(products.length===98 && [...oldVisible].filter(k=>shown.has(k)).length===91);
  check(isDeepStrictEqual(draft.hiddenProductIds,previous.hiddenProductIds));
  const settings=index([...draft.retainedApprovals,...draft.products]);
  let repriced=0;
  for(const p of [...previous.products,...previous.retainedApprovals]){
    const q=settings.get(id(p));
    if(p.floweraCategory)check(q?.floweraCategory===p.floweraCategory);
    if(p.descriptionOverride!==undefined)check(q?.descriptionOverride===p.descriptionOverride);
    if(p.firstPublishedAt)check(q?.firstPublishedAt===p.firstPublishedAt);
    if(p.floweraPrice && p.priceMode!=="auto_flowwow_ratio"){
      check(q?.floweraPrice===p.floweraPrice && q.priceMode===p.priceMode && q.priceSource===p.priceSource);
    }
    if(next.has(id(p)) && q.floweraPrice!==p.floweraPrice)repriced++;
  }
  const {artifacts,offers:exported}=await stageFlowwowArtifacts({candidate,previousDraft:adjusted,
    seasonalSettings:JSON.parse(seasonBytes),minRetainedFraction:1});
  for(const path of feeds){
    const prior=offers(oldFeeds[path]);
    check(isDeepStrictEqual(prior,oldVisible));
    exactLoss(prior,offers(artifacts[path]),inactive);
  }
  const summary={inactive:inactive.size,retained:products.length,visibleRetained:91,
    added:draft.total-products.length,newlyVisible:shown.size-91,repriced,exported};
  // Bind the exact outputs, ignoring only the generators' wall-clock minute.
  const xml=feeds.map(path=>artifacts[path].replace(/<yml_catalog date="[^"]+">/,"<yml_catalog>"));
  const digest=hash(JSON.stringify([revision,baseline,seasonBytes,items,candidate,xml]));
  return {summary,approval:syncedAt+"@"+digest,artifacts};
}

export function approvalTime(approval,now=Date.now()){
  if(!approval)return new Date(now).toISOString();
  const [stamp,digest,...extra]=approval.split("@");
  const age=now-Date.parse(stamp);
  check(!extra.length && /^[a-f0-9]{64}$/.test(digest) && age>=0 && age<=1800000);
  return stamp;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {APPROVAL,MODE,GITHUB_SHA,FLOWWOW_SHOP_ID:shopId,FLOWWOW_API_TOKEN:token}=process.env;
    check((MODE==="preview" && !APPROVAL) || (MODE==="apply" && APPROVAL));
    check(/^[a-f0-9]{40}$/.test(GITHUB_SHA));
    const bytes=await readFile(catalog);
    check(hash(bytes)===baseline);
    const previous=await loadPreviousDraft(async()=>bytes.toString());
    const seasonBytes=await readFile(season,"utf8"),oldFeeds={};
    for(const path of feeds)oldFeeds[path]=await readFile(path,"utf8");
    const plan=await planRecovery({previous,seasonBytes,oldFeeds,shopId,revision:GITHUB_SHA,
      syncedAt:approvalTime(APPROVAL),makeLoader:()=>createFlowwowPageLoader({token,shopId})});
    if(MODE==="apply"){
      check(APPROVAL===plan.approval);
      approvalTime(APPROVAL);
      check(hash(await readFile(catalog))===baseline && await readFile(season,"utf8")===seasonBytes);
      for(const [path,content] of Object.entries(plan.artifacts))await writeFile(path,content);
    }
    console.log(JSON.stringify({...plan.summary,approval:plan.approval}));
  }catch{
    console.error("Recovery refused. No publication permitted.");
    process.exitCode=1;
  }
}
