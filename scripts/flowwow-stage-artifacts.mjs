// Isolated staging only. No API credentials, repository writes, commits or publication.
import {mkdtemp,mkdir,readFile,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createHash} from "node:crypto";
import {validatePreviousDraft} from "./flowwow-previous-draft-guard.mjs";
const exec=promisify(execFile);
const categoryIds=new Map([["Авторские букеты",1],["Монобукеты",2],["Свадебные букеты",3],["Композиции",4],["Цветы поштучно",5],["Открытки",6]]);
const json=v=>JSON.stringify(v,null,2)+"\n";
const sha=v=>createHash("sha256").update(v).digest("hex");
// The storefront and VK retain the original category; only Yandex uses the
// curated seasonal category. Check each channel against its own policy.
async function yandexExpectedOffers(expected){
  const search=JSON.parse(await readFile(new URL("../assets/seasonal/search-compositions.json",import.meta.url),"utf8"));
  const seasonalIds=new Set(search.productIds);
  return new Map([...expected].map(([id,[price,category]])=>[id,[price,
    category===categoryIds.get("Композиции") && seasonalIds.has(id) ? search.yandexCategoryId : category]]));
}
function expectedOffers(d){
  const hidden=new Set(d.hiddenProductIds.map(String));
  return new Map(d.products.filter(p=>p.isActive===true && p.isArchived!==true &&
    !hidden.has(String(p.productId)) && p.reviewStatus==="price_approved" &&
    Number.isSafeInteger(p.floweraPrice) && p.floweraPrice>0 && categoryIds.has(p.floweraCategory) &&
    Array.isArray(p.images) && p.images.some(u=>typeof u==="string" && /^https:\/\//i.test(u)))
    .map(p=>[String(p.productId),[p.floweraPrice,categoryIds.get(p.floweraCategory)]]));
}
function verifyGeneratedOffers(xml,expected,name,at){
  at(name+"-format",{[name+"Offers"]:(xml.match(/<offer\s/g)||[]).length});
  // The format is produced by our own generators; verify offer membership and prices.
  // This is not a general XML parser.
  if(!xml.startsWith('<?xml version="1.0"') || !xml.trimEnd().endsWith("</yml_catalog>") ||
     /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(xml))
    throw new Error("Invalid generated feed");
  const found=new Set();
  for(const m of xml.matchAll(/<offer id="(\d+)"(?: available="true")?>([\s\S]*?)<\/offer>/g)){
    const [,id,body]=m;const entry=expected.get(id);
    if(!entry || found.has(id) || !body.includes("<price>"+entry[0]+"</price>") ||
       !body.includes("<categoryId>"+entry[1]+"</categoryId>")){
      const reason=!entry?"extra":found.has(id)?"duplicate":!body.includes("<price>"+entry[0]+"</price>")?"price":"category";
      at(name+"-"+reason,{[name+"Verified"]:found.size});
      throw new Error("Generated feed does not match candidate");
    }
    found.add(id);
  }
  at(name+"-incomplete",{[name+"Verified"]:found.size});
  if(found.size!==expected.size || (xml.match(/<offer\s/g)||[]).length!==expected.size)
    throw new Error("Generated feed is incomplete");
}
export async function stageFlowwowArtifacts({candidate,previousDraft,seasonalSettings,minRetainedFraction},at=()=>{}){
  at("feeds-draft");
  const draft=validatePreviousDraft(candidate?.draft);
  at("feeds-previous");
  const old=validatePreviousDraft(previousDraft);
  at("feeds-input");
  const feed=candidate.feed;
  if(!feed || !Array.isArray(feed.products) || feed.total!==feed.products.length ||
     feed.syncedAt!==draft.syncedAt || Date.parse(draft.syncedAt)<=Date.parse(old.syncedAt) ||
     !Number.isFinite(minRetainedFraction) || minRetainedFraction<=0 || minRetainedFraction>1 ||
     !seasonalSettings || !["auto","newyear","off"].includes(seasonalSettings.mode))
    throw new Error("Invalid staging input");
  const expected=expectedOffers(draft),oldOffers=expectedOffers(old);
  const retained=[...oldOffers.keys()].filter(id=>expected.has(id)).length;
  at(expected.size?"feeds-retention":"feeds-empty",{exportRequired:oldOffers.size,exportRetained:retained,exportExpected:expected.size});
  if(!expected.size || (oldOffers.size && retained/oldOffers.size<minRetainedFraction))
    throw new Error("Unexpected loss of exportable products");
  at("yandex-season");
  const expectedYandex=await yandexExpectedOffers(expected);
  at("feeds-staging");
  const artifacts={"data/flowwow-products.json":json(feed),"data/flowera-catalog-draft.json":json(draft)};
  const dir=await mkdtemp(join(tmpdir(),"flowera-flowwow-stage-"));
  try{
    await mkdir(join(dir,"data"));
    await mkdir(join(dir,"assets","seasonal"),{recursive:true});
    await writeFile(join(dir,"data","flowera-catalog-draft.json"),artifacts["data/flowera-catalog-draft.json"]);
    await writeFile(join(dir,"assets","seasonal","settings.json"),json(seasonalSettings));
    for(const name of ["yandex","vk"]){
      at(name+"-generate");
      const script=fileURLToPath(new URL("./generate-"+name+"-yml.mjs",import.meta.url));
      try{await exec(process.execPath,[script],{cwd:dir,env:{},timeout:15000,maxBuffer:65536});}
      catch{throw new Error("Failed to generate "+name+" feed");}
      const path=name+".yml";
      at(name+"-output");
      artifacts[path]=await readFile(join(dir,path),"utf8");
      verifyGeneratedOffers(artifacts[path],name==="yandex"?expectedYandex:expected,name,at);
    }
    return {artifacts,hashes:Object.fromEntries(Object.entries(artifacts).map(([k,v])=>[k,sha(v)])),offers:expected.size};
  }finally{
    try{await rm(dir,{recursive:true,force:true});}
    catch(error){at("feeds-cleanup");throw error;}
  }
}
