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
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const report=inspectFeed(await readFile(process.argv[2]||"yandex.yml","utf8"));
 console.log(JSON.stringify({count:report.count,ageHours:report.ageHours,issues:report.issues,uniqueLinks:report.urls.length}));
 if(report.issues.length)process.exitCode=1;
}
