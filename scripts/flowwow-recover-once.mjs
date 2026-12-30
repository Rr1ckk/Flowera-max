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
// Translate only known internal failures. Unrecognized errors retain the current stage.
const reasons=new Map([
  ["Invalid Flowwow loader configuration","configuration"],
  ["Invalid Flowwow page request","page"],
  ["Flowwow request budget exhausted","budget"],
  ["Flowwow request failed","request-failed"],
  ["Flowwow transport retries exhausted","transport"],
  ["Invalid or expired Flowwow response","response"],
  ["Flowwow retry exceeds request budget","retry-budget"],
  ["Flowwow retries exhausted","retries"],
  ["Invalid pagination bounds","bounds"],
  ["Invalid or empty Flowwow snapshot","empty-or-invalid"],
  ["Flowwow total changed during pagination","total-drift"],
  ["Incomplete or oversized Flowwow page","page-size"],
  ["Invalid or duplicate Flowwow product ID","invalid-or-duplicate"],
  ["Flowwow pagination exceeded safe page limit","page-limit"],
  ["Invalid previous catalog structure","structure"],
  ["Unknown previous catalog fields","fields"],
  ["Invalid manual description override","description-invalid"],
  ["Inconsistent manual description override","description-conflict"],
  ["Invalid or duplicate previous catalog ID","invalid-or-duplicate"],
  ["Invalid previous catalog settings","settings"],
  ["Inconsistent previous catalog approval","approval"],
  ["Invalid hidden product IDs","hidden"],
  ["Invalid catalog snapshot","catalog-input"]
]);
function reason(error){
  try{
    const message=error?.message;
    if(typeof message!=="string")return;
    if(/^Flowwow API returned HTTP [0-9]{3}$/.test(message))return "http";
    if(/^Flowwow HTTP retries exhausted: [0-9]{3}$/.test(message))return "http-retries";
    return reasons.get(message);
  }catch{return;}
}

// Per invocation. Only local labels and counts cross the CLI error boundary.
export function diagnostics(){
  const counts={};
  let code="initialization";
  function at(label,numbers={}){
    code=label;
    for(const [key,n] of Object.entries(numbers))if(Number.isSafeInteger(n) && n>=0)counts[key]=n;
  }
  function check(ok,label,numbers){
    if(numbers || !ok)at(label,numbers);
    if(!ok)throw Error("Recovery refused");
  }
  function report(error){
    const detail=reason(error);
    return {code:detail?code+"-"+detail:code,...counts};
  }
  return {at,check,report};
}
const difference=(a,b)=>[...a].filter(k=>!b.has(k)).length;
function visible(d){
  const hidden=new Set(d.hiddenProductIds.map(String));
  return new Set(d.products.filter(p=>p.isActive===true && p.isArchived===false &&
    p.reviewStatus==="price_approved" && p.floweraPrice>0 && !hidden.has(id(p))).map(id));
}
function offers(xml,label,{at,check}){
  at(label+"-parse");
  const ids=new Set([...xml.matchAll(/<offer id="(\d+)"/g)].map(m=>m[1]));
  const tags=(xml.match(/<offer\s/g)||[]).length;
  check(ids.size>0 && ids.size===tags,label+"-format",{[label+"Tags"]:tags,[label+"Unique"]:ids.size});
  return ids;
}
function exactLoss(before,after,inactive,label,{check}){
  const expected=[...before].filter(k=>!inactive.has(k));
  const missing=difference(expected,after),unexpected=inactive.size-difference(inactive,after);
  check(!missing && !unexpected,label+(missing?"-missing":"-inactive-present"),
    {[label+"Expected"]:expected.length,[label+"Missing"]:missing,[label+"InactivePresent"]:unexpected});
}

// Pure with respect to the checkout. Existing feed generators use isolated temporary files.
export async function planRecovery({previous,seasonBytes,oldFeeds,makeLoader,shopId,syncedAt,revision},trace=diagnostics()){
  const {at,check}=trace;
  const old=index(previous.products),oldVisible=visible(previous),inactive=new Set();
  at("baseline-counts",{previous:old.size,expectedPrevious:147,previousVisible:oldVisible.size,
    expectedPreviousVisible:139});
  async function read(pass){
    at(pass+"-loader");
    const load=makeLoader();
    let pages=0,received=0;
    const rows=await collectFlowwowSnapshot(async request=>{
      at(pass+"-request");
      const page=await load(request);
      received+=Array.isArray(page?.items)?page.items.length:0;
      at(pass+"-pagination",{[pass+"Pages"]:++pages,[pass+"Received"]:received,
        [pass+"Declared"]:typeof page?.total==="string"?Number(page.total):page?.total});
      return page;
    });
    const snapshot=index(rows);
    const prior=[...old.keys()].map(k=>snapshot.get(k)).filter(Boolean);
    at(pass+"-complete",{[pass+"Total"]:rows.length,[pass+"Absent"]:old.size-prior.length,
      [pass+"Inactive"]:prior.filter(p=>p.isActive===false && p.isArchived===false).length,
      [pass+"Archived"]:prior.filter(p=>p.isArchived===true).length,
      [pass+"InvalidFlags"]:rows.filter(p=>typeof p.isActive!=="boolean" || typeof p.isArchived!=="boolean").length});
    return snapshot;
  }
  const source=await read("first");
  const second=await read("second");
  if(!isDeepStrictEqual(source,second)){
    const missing=difference(source.keys(),second),added=difference(second.keys(),source);
    const drift=[...source].filter(([k,p])=>second.has(k)&&!isDeepStrictEqual(p,second.get(k)));
    const changedIn=(...fields)=>drift.filter(([k,p])=>
      fields.some(field=>!isDeepStrictEqual(p[field],second.get(k)[field]))).length;
    check(false,missing||added?"source-membership":"source-content",{missing,added,changed:drift.length,
      changedFlags:changedIn("isActive","isArchived"),changedPrices:changedIn("price","pricef","currency_code"),
      changedImages:changedIn("images"),changedText:changedIn("name","description"),
      changedCategories:changedIn("categoryId","subCategoryId")});
  }
  check(old.size===147,"baseline-count");
  check(oldVisible.size===139,"baseline-visible");
  let absent=0,archived=0,invalid=0;
  for(const key of old.keys()){
    const p=source.get(key);
    if(!p)absent++;
    else if(p.isArchived===true)archived++;
    else if(p.isArchived!==false || typeof p.isActive!=="boolean")invalid++;
    else if(!p.isActive)inactive.add(key);
  }
  at("source-flags",{absent,archived,invalid,inactive:inactive.size,
    inactiveVisible:oldVisible.size-difference(oldVisible,inactive)});
  check(!absent,"source-absent");
  check(!archived,"source-archived");
  check(!invalid,"source-invalid-flags");
  // Only explicit deactivations shared by both snapshots may reduce the pinned baseline.
  const expectedRetained=difference(old.keys(),inactive);
  const expectedVisible=difference(oldVisible,inactive);
  at("recovery-scope",{expectedRetained,expectedVisible});
  check(inactive.size>0,"no-deactivations");
  check(expectedRetained>0 && expectedVisible>0,"empty-retained");
  at("retain-approvals",{previousApprovals:previous.retainedApprovals.length});
  // Use the normal retention policy for removed approvals. Never filter source rows.
  const removed=previous.products.filter(p=>inactive.has(id(p)));
  const retainedApprovals=buildCatalog([],{...previous,products:removed},syncedAt).retainedApprovals;
  const products=previous.products.filter(p=>!inactive.has(id(p)));
  const adjusted={...previous,products,total:products.length,retainedApprovals};
  at("source-order",{adjusted:products.length,adjustedApprovals:retainedApprovals.length});
  const items=[...source.values()].sort((a,b)=>id(a).localeCompare(id(b)));
  const candidate=await prepareFlowwowCandidate({
    readDraft:async()=>JSON.stringify(adjusted),shopId,syncedAt,minRetainedFraction:1,
    loadPage:async({page,limit})=>({total:items.length,items:items.slice(page*limit,(page+1)*limit)})
  },(label,counts)=>at("candidate-"+label,counts));
  const draft=candidate.draft, next=index(draft.products), shown=visible(draft);
  at("candidate-sets",{draft:next.size,shown:shown.size,visibleRetained:oldVisible.size-difference(oldVisible,shown)});
  exactLoss(old.keys(),next,inactive,"catalog",trace);
  exactLoss(oldVisible,shown,inactive,"visible",trace);
  check(products.length===expectedRetained,"retained-count");
  check([...oldVisible].filter(k=>shown.has(k)).length===expectedVisible,"visible-count");
  check(isDeepStrictEqual(draft.hiddenProductIds,previous.hiddenProductIds),"hidden-settings",
    {previousHidden:previous.hiddenProductIds.length,nextHidden:draft.hiddenProductIds.length});
  const settings=index([...draft.retainedApprovals,...draft.products]);
  let repriced=0,category=0,description=0,published=0,manual=0;
  for(const p of [...previous.products,...previous.retainedApprovals]){
    const q=settings.get(id(p));
    if(p.floweraCategory && q?.floweraCategory!==p.floweraCategory)category++;
    if(p.descriptionOverride!==undefined && q?.descriptionOverride!==p.descriptionOverride)description++;
    if(p.firstPublishedAt && q?.firstPublishedAt!==p.firstPublishedAt)published++;
    if(p.floweraPrice && p.priceMode!=="auto_flowwow_ratio"){
      if(!(q?.floweraPrice===p.floweraPrice && q.priceMode===p.priceMode && q.priceSource===p.priceSource))manual++;
    }
    if(next.has(id(p)) && q.floweraPrice!==p.floweraPrice)repriced++;
  }
  at("settings",{categoryMismatch:category,descriptionMismatch:description,publishedMismatch:published,
    manualMismatch:manual,repriced,nextApprovals:draft.retainedApprovals.length});
  check(!category,"category");
  check(!description,"description");
  check(!published,"first-published");
  check(!manual,"manual-price");
  at("season-json");
  const {artifacts,offers:exported}=await stageFlowwowArtifacts({candidate,previousDraft:adjusted,
    seasonalSettings:JSON.parse(seasonBytes),minRetainedFraction:1},at);
  for(const path of feeds){
    const name=path==="vk.yml"?"vk":"yandex";
    const prior=offers(oldFeeds[path],name+"Prior",trace);
    check(isDeepStrictEqual(prior,oldVisible),name+"-prior-membership",
      {[name+"PriorMissing"]:difference(oldVisible,prior),[name+"PriorExtra"]:difference(prior,oldVisible)});
    exactLoss(prior,offers(artifacts[path],name+"Next",trace),inactive,name,trace);
  }
  at("fingerprint",{exported});
  const summary={inactive:inactive.size,retained:products.length,visibleRetained:expectedVisible,
    added:draft.total-products.length,newlyVisible:shown.size-expectedVisible,repriced,exported};
  // Bind the exact outputs, ignoring only the generators' wall-clock minute.
  const xml=feeds.map(path=>artifacts[path].replace(/<yml_catalog date="[^"]+">/,"<yml_catalog>"));
  const digest=hash(JSON.stringify([revision,baseline,seasonBytes,items,candidate,xml]));
  return {summary,approval:syncedAt+"@"+digest,artifacts};
}

export function approvalTime(approval,now=Date.now(),{check}=diagnostics()){
  if(!approval)return new Date(now).toISOString();
  const [stamp,digest,...extra]=approval.split("@");
  const age=now-Date.parse(stamp);
  check(!extra.length && /^[a-f0-9]{64}$/.test(digest),"approval-format");
  check(age>=0,"approval-time");
  check(age<=1800000,"approval-expired");
  return stamp;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const trace=diagnostics(),{at,check}=trace;
  try{
    const {APPROVAL,MODE,GITHUB_SHA,FLOWWOW_SHOP_ID:shopId,FLOWWOW_API_TOKEN:token}=process.env;
    check((MODE==="preview" && !APPROVAL) || (MODE==="apply" && APPROVAL),"mode");
    check(/^[a-f0-9]{40}$/.test(GITHUB_SHA),"revision");
    at("baseline-read");
    const bytes=await readFile(catalog);
    check(hash(bytes)===baseline,"baseline-hash");
    at("baseline-validation");
    const previous=await loadPreviousDraft(async()=>bytes.toString());
    at("season-read");
    const seasonBytes=await readFile(season,"utf8"),oldFeeds={};
    for(const path of feeds){
      at(path==="vk.yml"?"vk-read":"yandex-read");
      oldFeeds[path]=await readFile(path,"utf8");
    }
    const plan=await planRecovery({previous,seasonBytes,oldFeeds,shopId,revision:GITHUB_SHA,
      syncedAt:approvalTime(APPROVAL,Date.now(),trace),makeLoader:()=>createFlowwowPageLoader({token,shopId})},trace);
    if(MODE==="apply"){
      check(APPROVAL===plan.approval,"approval-mismatch");
      approvalTime(APPROVAL,Date.now(),trace);
      at("baseline-recheck");
      check(hash(await readFile(catalog))===baseline,"baseline-changed");
      at("season-recheck");
      check(await readFile(season,"utf8")===seasonBytes,"season-changed");
      for(const [path,content] of Object.entries(plan.artifacts)){
        at(path===catalog?"write-draft":path===feeds[0]?"write-yandex":path===feeds[1]?"write-vk":"write-source");
        await writeFile(path,content);
      }
    }
    at("output");
    console.log(JSON.stringify({...plan.summary,approval:plan.approval}));
  }catch(error){
    console.error("Recovery refused. No publication permitted.",JSON.stringify(trace.report(error)));
    process.exitCode=1;
  }
}
