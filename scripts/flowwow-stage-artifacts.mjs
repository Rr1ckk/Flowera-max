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
function verifyGeneratedOffers(xml,expected){
  // The format is produced by our own generators; verify offer membership and prices.
  // This is not a general XML parser.
  if(!xml.startsWith('<?xml version="1.0"') || !xml.trimEnd().endsWith("</yml_catalog>") ||
     /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/u.test(xml))
    throw new Error("Invalid generated feed");
  const found=new Set();
  for(const m of xml.matchAll(/<offer id="(\d+)"(?: available="true")?>([\s\S]*?)<\/offer>/g)){
    const [,id,body]=m;const entry=expected.get(id);
    if(!entry || found.has(id) || !body.includes("<price>"+entry[0]+"</price>") ||
       !body.includes("<categoryId>"+entry[1]+"</categoryId>"))throw new Error("Generated feed does not match candidate");
    found.add(id);
  }
  if(found.size!==expected.size || (xml.match(/<offer\s/g)||[]).length!==expected.size)
    throw new Error("Generated feed is incomplete");
}
export async function stageFlowwowArtifacts({candidate,previousDraft,seasonalSettings,minRetainedFraction}){
  const draft=validatePreviousDraft(candidate?.draft);
  const old=validatePreviousDraft(previousDraft);
  const feed=candidate.feed;
  if(!feed || !Array.isArray(feed.products) || feed.total!==feed.products.length ||
     feed.syncedAt!==draft.syncedAt || Date.parse(draft.syncedAt)<=Date.parse(old.syncedAt) ||
     !Number.isFinite(minRetainedFraction) || minRetainedFraction<=0 || minRetainedFraction>1 ||
     !seasonalSettings || !["auto","newyear","off"].includes(seasonalSettings.mode))
    throw new Error("Invalid staging input");
  const expected=expectedOffers(draft),oldOffers=expectedOffers(old);
  if(!expected.size || (oldOffers.size && [...oldOffers.keys()].filter(id=>expected.has(id)).length/oldOffers.size<minRetainedFraction))
    throw new Error("Unexpected loss of exportable products");
  const expectedYandex=await yandexExpectedOffers(expected);
  const artifacts={"data/flowwow-products.json":json(feed),"data/flowera-catalog-draft.json":json(draft)};
  const dir=await mkdtemp(join(tmpdir(),"flowera-flowwow-stage-"));
  try{
    await mkdir(join(dir,"data"));
    await mkdir(join(dir,"assets","seasonal"),{recursive:true});
    await writeFile(join(dir,"data","flowera-catalog-draft.json"),artifacts["data/flowera-catalog-draft.json"]);
    await writeFile(join(dir,"assets","seasonal","settings.json"),json(seasonalSettings));
    for(const name of ["yandex","vk"]){
      const script=fileURLToPath(new URL("./generate-"+name+"-yml.mjs",import.meta.url));
      try{await exec(process.execPath,[script],{cwd:dir,env:{},timeout:15000,maxBuffer:65536});}
      catch{throw new Error("Failed to generate "+name+" feed");}
      const path=name+".yml";
      artifacts[path]=await readFile(join(dir,path),"utf8");
      verifyGeneratedOffers(artifacts[path],name==="yandex"?expectedYandex:expected);
    }
    return {artifacts,hashes:Object.fromEntries(Object.entries(artifacts).map(([k,v])=>[k,sha(v)])),offers:expected.size};
  }finally{await rm(dir,{recursive:true,force:true});}
}
