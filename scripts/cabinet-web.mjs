import {readFileSync} from "node:fs";
import {createCabinetApi} from "./cabinet-api.mjs";
const assets=new Map([
 ["/cabinet",["./cabinet-web/index.html","text/html; charset=utf-8"]],
 ["/cabinet/",["./cabinet-web/index.html","text/html; charset=utf-8"]],
 ["/cabinet/style.css",["./cabinet-web/style.css","text/css; charset=utf-8"]],
 ["/cabinet/client.mjs",["./cabinet-web/client.mjs","text/javascript; charset=utf-8"]],
 ["/cabinet/client-core.mjs",["./cabinet-web/client-core.mjs","text/javascript; charset=utf-8"]],
 ["/cabinet/logo.svg",["../assets/flowera-logo-horizontal.svg","image/svg+xml"]]
]);
const security={
 "Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
 "X-Robots-Tag":"noindex, nofollow","X-Frame-Options":"DENY",
 "Content-Security-Policy":"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'"
};
// Serve exact allowlisted assets only. No static access to repository or database.
// Deploy behind HTTPS ingress with request size and login rate limits.
export function createCabinetWeb(config){
 const api=createCabinetApi(config),files=new Map();
 for(const [path,[file,type]] of assets)files.set(path,{content:readFileSync(new URL(file,import.meta.url)),type});
 return async request=>{
  const url=new URL(request.url);
  if(url.origin!==config.origin)return new Response("Not found",{status:404,headers:security});
  if(url.pathname.startsWith("/api/"))return api(request);
  const asset=files.get(url.pathname);
  if(!asset)return new Response("Not found",{status:404,headers:security});
  if(!["GET","HEAD"].includes(request.method))return new Response(null,{status:405,headers:{...security,Allow:"GET, HEAD"}});
  return new Response(request.method==="HEAD"?null:asset.content,{headers:{...security,"Content-Type":asset.type}});
 };
}
