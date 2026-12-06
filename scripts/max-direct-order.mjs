import {createHash} from "node:crypto";
import {verifyMaxLaunch} from "./max-auth.mjs";
import {extractOrder} from "./max-order-inbox.mjs";
const json=(status,body)=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const maxText=3500;
export function createDirectOrderHandler({origin,botToken,inbox,clock=()=>Math.floor(Date.now()/1000)}){
 if(new URL(origin).protocol!=="https:"||new URL(origin).origin!==origin||!botToken||typeof inbox?.enqueueDirect!=="function")throw Error("Direct orders require a dedicated HTTPS origin and durable inbox");
 return async request=>{
  if(request.method!=="POST")return json(405,{ok:false});
  if(request.headers.get("origin")!==origin)return json(403,{ok:false});
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")||""))return json(415,{ok:false});
  // HTTP adapter bounds the raw body; enforce a second bound here.
  let data;
  try{const raw=await request.text();if(Buffer.byteLength(raw)>65536)return json(413,{ok:false});data=JSON.parse(raw)}catch{return json(400,{ok:false})}
  if(!data||typeof data!=="object"||Array.isArray(data)||Object.keys(data).some(k=>!["initData","orderText"].includes(k)))return json(400,{ok:false});
  const now=clock();let launch;
  try{launch=verifyMaxLaunch(data.initData,botToken,now)}catch{return json(401,{ok:false,code:"MAX_AUTH_REQUIRED"})}
  const text=data.orderText;
  if(typeof text!=="string"||text.length>maxText||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))return json(400,{ok:false,code:"INVALID_ORDER"});
  // Signed MAX launch identifies the customer, not the order's contents or prices.
  const customerId=Number(launch.maxId);
  const id="direct:"+createHash("sha256").update(launch.replayKey).digest("hex");
  const order=extractOrder({update_type:"message_created",message:{sender:{user_id:customerId,is_bot:false},recipient:{chat_type:"dialog"},body:{mid:id,text}}});
  if(!order)return json(400,{ok:false,code:"INVALID_ORDER"});
  try{
   const result=await inbox.enqueueDirect({...order,text:order.text+"\n[Из мини-приложения. Состав и цена требуют подтверждения менеджера.]"},now*1000);
   if(result==="conflict")return json(409,{ok:false,code:"NEW_LAUNCH_REQUIRED"});
   if(result==="limited")return json(429,{ok:false,code:"TOO_MANY_ORDERS"});
   if(result!=="created"&&result!=="existing")throw Error("Unknown result");
   return json(200,{ok:true,status:"queued"});
  }catch{return json(503,{ok:false,code:"TRY_AGAIN"})}
 };
}
