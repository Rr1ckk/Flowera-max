import {createServer} from "node:http";
import {resolve,relative,isAbsolute,sep} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {realpathSync} from "node:fs";
import {openPrivateStore} from "./private-store.mjs";
import {createMarketingReader} from "./marketing-reader.mjs";
import {createCabinetWeb} from "./cabinet-web.mjs";

const checkout=fileURLToPath(new URL("../",import.meta.url));
export function privatePath(value){
 if(typeof value!=="string"||!isAbsolute(value)||resolve(value)!==value||realpathSync(value)!==value)throw Error("Private directory must be an absolute real path");
 const rel=relative(realpathSync(checkout),value);
 if(!rel||(!rel.startsWith(".."+sep)&&rel!==".."&&!isAbsolute(rel)))throw Error("Private directory must be outside checkout");
 return value;
}
export function readRuntimeConfig(env=process.env){
 const origin=env.FLOWERA_ORIGIN;
 let url;try{url=new URL(origin)}catch{throw Error("Set FLOWERA_ORIGIN to the HTTPS cabinet origin")}
 if(url.protocol!=="https:"||url.origin!==origin||url.username||url.password)throw Error("Set FLOWERA_ORIGIN to the HTTPS cabinet origin");
 const port=Number(env.FLOWERA_PORT??"8787");
 if(!Number.isInteger(port)||port<1024||port>65535)throw Error("Invalid FLOWERA_PORT");
 if(typeof env.FLOWERA_BOT_TOKEN!=="string"||!env.FLOWERA_BOT_TOKEN.trim()||/\s/.test(env.FLOWERA_BOT_TOKEN))throw Error("Set FLOWERA_BOT_TOKEN in protected environment");
 return {origin,port,botToken:env.FLOWERA_BOT_TOKEN,directory:privatePath(env.FLOWERA_PRIVATE_DIR),marketingToken:env.YANDEX_ANALYTICS_TOKEN||null};
}
const limit=32768;
function reject(res,status){
 if(res.destroyed||res.headersSent){res.destroy();return}
 res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Connection":"close"});
 res.end(JSON.stringify({error:({400:"BAD_REQUEST",413:"TOO_LARGE",429:"RATE_LIMIT",503:"UNAVAILABLE"})[status]||"NOT_FOUND"}));
}
async function readBody(req){
 const parts=[];let size=0;
 for await(const part of req){size+=part.length;if(size>limit)throw Object.assign(Error("Large body"),{status:413});parts.push(part)}
 return Buffer.concat(parts);
}
export function createCabinetServer({handler,origin,clock=()=>Date.now()}){
 const host=new URL(origin).host;
 let active=0,logins=0,windowStart=clock(),windowCount=0;
 const server=createServer({maxHeaderSize:8192,requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
  let counted=false,loginCounted=false;
  try{
   if(req.headers.host!==host||typeof req.url!=="string"||!req.url.startsWith("/")||req.url.startsWith("//")||req.url.includes("\\")||req.url.length>2048)return reject(res,404);
   const url=new URL(req.url,origin);
   if(url.origin!==origin)return reject(res,404);
   if(!["GET","HEAD","POST"].includes(req.method))return reject(res,400);
   const length=req.headers["content-length"];
   if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>limit))return reject(res,413);
   if(req.method!=="POST"&&(req.headers["transfer-encoding"]||Number(length||0)>0))return reject(res,400);
   if(active>=24)return reject(res,503);
   active++;counted=true;
   const isLogin=req.method==="POST"&&["/api/session","/api/session/password"].includes(url.pathname);
   if(isLogin){
    const now=clock();if(now-windowStart>=60000||now<windowStart){windowStart=now;windowCount=0}
    if(windowCount>=30||logins>=2)return reject(res,429);
    windowCount++;logins++;loginCounted=true;
   }
   const headers=new Headers();
   for(const name of ["content-type","origin","cookie"])if(typeof req.headers[name]==="string")headers.set(name,req.headers[name]);
   const body=req.method==="POST"?await readBody(req):undefined;
   const request=new Request(url,{method:req.method,headers,...(body===undefined?{}:{body})});
   const response=await handler(request);
   const outHeaders={};
   for(const [name,value] of response.headers)if(name!=="set-cookie")outHeaders[name]=value;
   const cookies=response.headers.getSetCookie();if(cookies.length)outHeaders["set-cookie"]=cookies;
   outHeaders["Strict-Transport-Security"]="max-age=31536000";
   res.writeHead(response.status,outHeaders);
   res.end(req.method==="HEAD"?undefined:Buffer.from(await response.arrayBuffer()));
  }catch(e){reject(res,e.status===413?413:503)}
  finally{if(counted)active--;if(loginCounted)logins--}
 });
 server.maxConnections=64;server.keepAliveTimeout=5000;
 return server;
}
export async function startRuntime(config=readRuntimeConfig()){
 process.umask(0o077);
 const store=openPrivateStore(config.directory);
 let server;
 try{
  if(!store.hasOwner())throw Error("Create the owner locally before starting the cabinet");
  const handler=createCabinetWeb({store,origin:config.origin,botToken:config.botToken,passwordLogin:true,accountManagement:true,marketingReader:config.marketingToken?createMarketingReader({token:config.marketingToken}):null});
  server=createCabinetServer({handler,origin:config.origin});
  await new Promise((ok,fail)=>{server.once("error",fail);server.listen(config.port,"127.0.0.1",()=>{server.removeListener("error",fail);ok()})});
 }catch(e){store.close();throw e}
 let closed=false;
 const close=()=>new Promise((ok,fail)=>{if(closed)return ok();closed=true;server.close(e=>{store.close();e?fail(e):ok()})});
 return {server,close};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  const runtime=await startRuntime();
  console.log("Flowera cabinet started on loopback; HTTPS proxy required.");
  for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>runtime.close().catch(()=>{process.exitCode=1}));
 }catch{console.error("Cabinet startup failed. Check protected configuration, owner and private directory.");process.exitCode=1}
}
