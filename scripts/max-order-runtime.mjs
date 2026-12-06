import {createServer} from "node:http";
import {DatabaseSync} from "node:sqlite";
import {lstatSync,openSync,closeSync,unlinkSync,constants} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {privatePath} from "./cabinet-runtime.mjs";
import {createOrderInbox,createMaxOrderWebhook,createOrderDelivery,createMaxSender} from "./max-order-inbox.mjs";

import {createDirectOrderHandler} from "./max-direct-order.mjs";

const MAX_BODY=65536;
const secretPattern=/^[A-Za-z0-9_-]{32,256}$/;
export function readOrderConfig(env=process.env){
 const origin=env.FLOWERA_ORIGIN;
 let url;try{url=new URL(origin)}catch{throw Error("HTTPS origin required")}
 if(url.protocol!=="https:"||url.origin!==origin)throw Error("HTTPS origin required");
 const port=Number(env.FLOWERA_ORDER_PORT??"8788");
 const managerId=Number(env.FLOWERA_ORDER_MANAGER_ID);
 if(!Number.isInteger(port)||port<1024||port>65535)throw Error("Invalid order port");
 if(!/^\d+$/.test(env.FLOWERA_ORDER_MANAGER_ID??"")||!Number.isSafeInteger(managerId)||managerId<=0)throw Error("Verified manager ID required");
 if(typeof env.FLOWERA_BOT_TOKEN!=="string"||!env.FLOWERA_BOT_TOKEN||/\s/.test(env.FLOWERA_BOT_TOKEN))throw Error("Private token required");
 if(typeof env.FLOWERA_WEBHOOK_SECRET!=="string"||!secretPattern.test(env.FLOWERA_WEBHOOK_SECRET))throw Error("Private webhook secret required");
 return {origin,port,managerId,token:env.FLOWERA_BOT_TOKEN,secret:env.FLOWERA_WEBHOOK_SECRET,directory:privatePath(env.FLOWERA_PRIVATE_DIR),directOrders:env.FLOWERA_DIRECT_ORDERS==="1"};
}
function reply(res,status){
 if(res.destroyed||res.headersSent){res.destroy();return}
 res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","Connection":"close","X-Content-Type-Options":"nosniff"});
 res.end(JSON.stringify({ok:status===200}));
}
export function createOrderServer({origin,webhook,directOrder}){
 const host=new URL(origin).host;let active=0;
 const server=createServer({maxHeaderSize:8192,requestTimeout:15000,headersTimeout:10000},async(req,res)=>{
  let counted=false;
  try{
   const handler=req.url==="/max/webhook"?webhook:req.url==="/api/orders"?directOrder:null;
   if(req.headers.host!==host||typeof handler!=="function")return reply(res,404);
   if(req.method!=="POST")return reply(res,405);
   const length=req.headers["content-length"];
   if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>MAX_BODY))return reply(res,413);
   if(active>=16)return reply(res,503);
   active++;counted=true;
   const headers=new Headers();
   for(const name of ["content-type","content-length","x-max-bot-api-secret","origin"]){if(typeof req.headers[name]==="string")headers.set(name,req.headers[name])}
   // Bound input even when Content-Length is omitted.
   const chunks=[];let bytes=0;
   for await(const chunk of req){bytes+=chunk.length;if(bytes>MAX_BODY){reply(res,413);return}chunks.push(chunk)}
   const request=new Request(origin+req.url,{method:"POST",headers,body:Buffer.concat(chunks)});
   const response=await handler(request);
   if(res.destroyed||res.headersSent){res.destroy();return}
   res.writeHead(response.status,{"Content-Type":"application/json","Cache-Control":"no-store","Connection":"close","X-Content-Type-Options":"nosniff"});
   res.end(await response.text());
  }catch{reply(res,503)}
  finally{if(counted)active--}
 });
 server.maxConnections=32;server.keepAliveTimeout=5000;
 return server;
}
// One worker per service, no overlapping API calls. Back off to one minute.
export function startOrderWorker(deliverNext,{schedule=setTimeout,cancel=clearTimeout,onFailure=()=>{}}={}){
 let stopped=false,timer,active=Promise.resolve(),delay=1000;
 function arm(ms){if(!stopped)timer=schedule(tick,ms)}
 function tick(){
  if(stopped)return;
  active=(async()=>{
   try{const sent=await deliverNext();delay=1000;arm(sent?250:1000)}
   catch{try{onFailure()}catch{}delay=Math.min(60000,delay*2);arm(delay)}
  })();
 }
 arm(0);
 return async()=>{stopped=true;cancel(timer);await active};
}
function openOrderDatabase(directory){
 directory=privatePath(directory);
 const d=lstatSync(directory);
 if(!d.isDirectory()||(d.mode&0o077)!==0||(typeof process.getuid==="function"&&d.uid!==process.getuid()))throw Error("Unsafe directory");
 const lock=join(directory,"max-order-worker.lock");
 const lockFd=openSync(lock,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
 let db;
 try{
  const path=join(directory,"max-orders.sqlite");
  const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);closeSync(fd);
  const st=lstatSync(path);
  if(!st.isFile()||st.nlink!==1||(st.mode&0o077)!==0||(typeof process.getuid==="function"&&st.uid!==process.getuid()))throw Error("Unsafe order database");
  db=new DatabaseSync(path);db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;");
  return {db,close(){try{db.close()}finally{closeSync(lockFd);unlinkSync(lock)}}};
 }catch(e){try{db?.close()}finally{closeSync(lockFd);unlinkSync(lock)}throw e}
}
export async function startOrderRuntime(config=readOrderConfig(),{fetchImpl=fetch,onFailure=()=>{console.error("MAX order delivery failed; retry scheduled.")}}={}){
 process.umask(0o077);
 const store=openOrderDatabase(config.directory);let server,stop;
 try{
  const inbox=createOrderInbox(store.db);
  const webhook=createMaxOrderWebhook({secret:config.secret,inbox});
  const send=createMaxSender({token:config.token,fetchImpl});
  const deliver=createOrderDelivery({inbox,managerId:config.managerId,send});
  const directOrder=config.directOrders?createDirectOrderHandler({origin:config.origin,botToken:config.token,inbox}):undefined;
  server=createOrderServer({origin:config.origin,webhook,directOrder});
  await new Promise((ok,fail)=>{server.once("error",fail);server.listen(config.port,"127.0.0.1",()=>{server.removeListener("error",fail);ok()})});
  stop=startOrderWorker(deliver,{onFailure});
 }catch(e){if(server?.listening)await new Promise(ok=>server.close(ok));store.close();throw e}
 let closing;
 return {server,close(){return closing??=(async()=>{try{await Promise.all([stop(),new Promise((ok,fail)=>server.close(e=>e?fail(e):ok()))])}finally{store.close()}})()}};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{
  const runtime=await startOrderRuntime();
  console.log("Flowera order service started on loopback; HTTPS proxy required.");
  for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>runtime.close().catch(()=>{process.exitCode=1}));
 }catch{console.error("Order service startup failed; check private configuration and worker lock.");process.exitCode=1}
}
