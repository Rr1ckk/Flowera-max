import {timingSafeEqual} from "node:crypto";
import {isMaxIssuerError, requestMax} from "./max-tls.mjs";

export const ACKNOWLEDGEMENT = "Заявка прилетела! 🌸 Менеджер свяжется с вами, уточнит детали и договорится об оплате.";
const HEADER = "x-max-bot-api-secret";
const LIMIT = 65536;
const goodId = id => Number.isSafeInteger(id) && id > 0;
const json = (status, body) => new Response(JSON.stringify(body), {status, headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
function matchesSecret(expected, actual) {
 if(typeof actual !== "string") return false;
 const a=Buffer.from(expected), b=Buffer.from(actual);
 return a.length===b.length && timingSafeEqual(a,b);
}
export function extractOrder(update) {
 const m=update?.message;
 if(update?.update_type!=="message_created" || m?.recipient?.chat_type!=="dialog" ||
  m?.sender?.is_bot!==false || !goodId(m.sender.user_id)) return null;
 const id=m.body?.mid, text=m.body?.text;
 if(typeof id!=="string" || !id || id.length>256 || typeof text!=="string" || text.length>4000) return null;
 const lines=text.split(/\r?\n/);
 if(!/^(?:Новая заявка Flowera(?: 🌷)?|Заявка Flowera)$/.test(lines[0]) ||
  !lines.some(line=>/^Итого(?: за букеты)?:\s*\S/.test(line)) ||
  !lines.some(line=>/^(?:Заказчик|Имя заказчика):\s*\S/.test(line))) return null;
 return {id, customerId:m.sender.user_id, text};
}
export function createMaxOrderWebhook({secret, inbox}) {
 if(typeof secret!=="string" || !/^[A-Za-z0-9_-]{32,256}$/.test(secret)) throw Error("Set a strong private webhook secret");
 if(typeof inbox?.enqueue!=="function") throw Error("Durable inbox required");
 return async request=>{
  if(request.method!=="POST") return json(405,{ok:false});
  if(!matchesSecret(secret,request.headers.get(HEADER))) return json(403,{ok:false});
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||"")) return json(415,{ok:false});
  const declared=request.headers.get("content-length");
  if(declared!==null && (!/^\d+$/.test(declared)||Number(declared)>LIMIT)) return json(413,{ok:false});
  let update;
  try {
   const chunks=[]; let bytes=0;
   if(!request.body) return json(400,{ok:false});
   const reader=request.body.getReader();
   try {
    while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>LIMIT){await reader.cancel();return json(413,{ok:false})}chunks.push(value)}
   } finally {reader.releaseLock()}
   update=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {return json(400,{ok:false})}
  const order=extractOrder(update);
  if(!order) return json(200,{ok:true});
  try {await inbox.enqueue(order)} catch {return json(503,{ok:false})}
  return json(200,{ok:true});
 };
}

// Open only a database in the protected, non-public runtime directory.
// Caller controls permissions, lifecycle, backups, retention and deployment.
export function createOrderInbox(db) {
 db.exec(`CREATE TABLE IF NOT EXISTS max_order_inbox (
  message_id TEXT PRIMARY KEY, customer_id INTEGER NOT NULL,
  order_text TEXT NOT NULL, received_at INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT 'pending' CHECK(stage IN ('pending','notified','complete'))
 )`);
 const insert=db.prepare("INSERT OR IGNORE INTO max_order_inbox(message_id,customer_id,order_text,received_at) VALUES (?,?,?,?)");
 const next=db.prepare("SELECT message_id AS id,customer_id AS customerId,order_text AS text,stage FROM max_order_inbox WHERE stage!='complete' ORDER BY received_at,message_id LIMIT 1");
 const advance=db.prepare("UPDATE max_order_inbox SET stage=? WHERE message_id=? AND stage=?");
 return {
  enqueue(order){if(!goodId(order.customerId)||typeof order.id!=="string"||!order.id||typeof order.text!=="string"||!order.text||order.text.length>4000)throw Error("Invalid order");return insert.run(order.id,order.customerId,order.text,Date.now()).changes===1},
  next(){return next.get()||null},
  advance(id,from,to){if(!((from==="pending"&&to==="notified")||(from==="notified"&&to==="complete")))throw Error("Invalid stage");if(advance.run(to,id,from).changes!==1)throw Error("Inbox stage changed")}
 };
}

// Single sequential worker per inbox. A crash between an API success and the
// local stage update can still cause a duplicate; exactly-once delivery is not promised.
export function createOrderDelivery({inbox, managerId, send}) {
 if(!goodId(managerId)||typeof send!=="function")throw Error("Configure an authorized manager and sender");
 let busy=false;
 return async function deliverNext(){
  if(busy)return false;
  busy=true;
  try{
   const order=await inbox.next();
   if(!order)return false;
   if(order.stage==="pending"){
    await send(managerId,order.text);
    await inbox.advance(order.id,"pending","notified");
   }
   await send(order.customerId,ACKNOWLEDGEMENT);
   await inbox.advance(order.id,"notified","complete");
   return true;
  }finally{busy=false}
 };
}
const MAX_ERROR_CODES = new Set([
 "auth.required", "auth.invalid", "access.denied", "chat.not.found", "chat.denied",
 "user.not.found", "bot.not.found", "bot.blocked", "proto.payload", "request.invalid",
 "rate.limit", "too.many.requests", "internal.error", "service.unavailable",
 "TIMEOUT", "NETWORK_ERROR", "MISSING_RECEIPT", "UNRECOGNIZED_ERROR",
 "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
 "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
 "ERR_TLS_CERT_ALTNAME_INVALID", "MAX_CA_BUNDLE_INVALID"
]);

export class MaxDeliveryError extends Error {
 constructor(status, code) {
  super("MAX delivery failed");
  this.status = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
  this.code = MAX_ERROR_CODES.has(code) ? code : "UNRECOGNIZED_ERROR";
 }
}
export function createMaxSender({token,fetchImpl=fetch}){
 if(typeof token!=="string"||!token.trim()||/\s/.test(token))throw Error("Set the private bot token");
 return async (userId,text)=>{
  if(!goodId(userId)||typeof text!=="string"||!text||text.length>4000)throw Error("Invalid MAX message");
  const url=new URL("https://platform-api2.max.ru/messages");
  url.searchParams.set("user_id",String(userId));url.searchParams.set("disable_link_preview","true");
  const options = {method:"POST",headers:{Authorization:token,"Content-Type":"application/json"},
   body:JSON.stringify({text}),redirect:"error",signal:AbortSignal.timeout(10000)};
  let response;
  try {
   try {
    response = await fetchImpl(url, options);
   } catch (error) {
    // Issuer verification errors occur before the HTTP request is sent.
    if (fetchImpl !== fetch || !isMaxIssuerError(error?.cause?.code)) throw error;
    response = await requestMax(url, {...options, trust:"official"});
   }
  } catch (error) {
   const cause = error?.cause?.code ?? error?.code;
   const code = MAX_ERROR_CODES.has(cause) ? cause :
    ["TimeoutError","AbortError"].includes(error?.name) ? "TIMEOUT" : "NETWORK_ERROR";
   throw new MaxDeliveryError(null, code);
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
   throw new MaxDeliveryError(response.status, MAX_ERROR_CODES.has(result?.code) ? result.code : "UNRECOGNIZED_ERROR");
  }
  if (typeof result?.message?.body?.mid !== "string" || !result.message.body.mid) {
   throw new MaxDeliveryError(response.status, "MISSING_RECEIPT");
  }
 };
}
