// Read-only diagnostics; never writes the feed or follows remote redirects.
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
export function inspectFeed(xml, now=Date.now(), maxAgeHours=12) {
 const stamp=xml.match(/<yml_catalog date="(\d{4}-\d{2}-\d{2} \d{2}:\d{2})">/)?.[1];
 const time=stamp?Date.parse(stamp.replace(" ","T")+":00Z"):NaN;
 const ageHours=(now-time)/3600000;
 const offers=[...xml.matchAll(/<offer id="([^"]+)">([\s\S]*?)<\/offer>/g)];
 const ids=new Set(), issues=[], urls=new Set();
 if(!Number.isFinite(ageHours)||ageHours< -0.1||ageHours>maxAgeHours)issues.push("Feed timestamp invalid or stale");
 if(!offers.length)issues.push("No offers");
 for(const [,id,body] of offers){
  if(ids.has(id))issues.push("Duplicate offer "+id);
  ids.add(id);
  for(const tag of ["picture","url"]){
   const raw=body.match(new RegExp("<"+tag+">([^<]+)</"+tag+">"))?.[1];
   try{
    const url=new URL(raw?.replaceAll("&amp;","&"));
    if(url.protocol!=="https:"||url.username||url.password)throw Error();
    if(tag==="url"&&(url.origin!=="https://rr1ckk.github.io"||url.pathname!=="/Flowera-max/"||url.searchParams.get("bouquet")!==id||url.searchParams.get("utm_source")!=="yandex_business"))throw Error();
    urls.add(url.href);
   }catch{issues.push("Invalid "+tag+" for "+id)}
  }
 }
 return {count:offers.length,ageHours,issues,urls:[...urls]};
}
// Explicit allowlist prevents probing arbitrary hosts from catalog content.
export async function probeLinks(urls, fetcher=fetch) {
 const results=[];
 for(const raw of [...new Set(urls)]){
  let url;
  try {url=new URL(raw);if(url.protocol!=="https:"||url.username||url.password||url.port||!["rr1ckk.github.io","content2.flowwow-images.com"].includes(url.hostname))throw Error();}
  catch {results.push({url:raw,state:"unverified",reason:"host not allowed"});continue;}
  try {
   const r=await fetcher(url,{method:"HEAD",redirect:"manual",signal:AbortSignal.timeout(5000)});
   const state=r.status===404||r.status===410?"missing":r.ok?"reachable":"unverified";
   results.push({url:raw,state,status:r.status});
  }catch{results.push({url:raw,state:"unverified",reason:"network error"});}
 }
 return results;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const report=inspectFeed(await readFile(process.argv[2]||"yandex.yml","utf8"));
 console.log(JSON.stringify({count:report.count,ageHours:report.ageHours,issues:report.issues,uniqueLinks:report.urls.length}));
 if(process.argv.includes("--probe")){const results=await probeLinks(report.urls);console.log(JSON.stringify({reachable:results.filter(r=>r.state==="reachable").length,missing:results.filter(r=>r.state==="missing"),unverified:results.filter(r=>r.state==="unverified")}));}
 if(report.issues.length)process.exitCode=1;
}
