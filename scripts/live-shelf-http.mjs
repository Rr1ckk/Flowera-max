import {MAX_UPLOAD_BYTES,PHOTO_KEY} from "./live-photos.mjs";
const path="/cabinet/live-shelf/api";
const reply=(status,body,headers={})=>new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers}});
const allowed=actor=>["owner","manager","florist"].includes(actor?.role);
async function readBounded(request,max){
 const declared=request.headers.get("content-length");
 if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))throw Object.assign(new Error(),{code:"TOO_LARGE"});
 if(!request.body)throw Object.assign(new Error(),{code:"BAD_REQUEST"});
 const reader=request.body.getReader(),chunks=[];let length=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;
   if(length>max){await reader.cancel();throw Object.assign(new Error(),{code:"TOO_LARGE"});}chunks.push(value);}
 }finally{reader.releaseLock()}
 return Buffer.concat(chunks);
}
export function createLiveShelfHttp({shelf,photos,actorFor,origin,storefrontOrigin}){
 return async request=>{
  const url=new URL(request.url);
  const method=request.method;
  const cors={"Access-Control-Allow-Origin":storefrontOrigin,Vary:"Origin"};
  if(url.pathname==="/api/live-shelf"){
   if(method!=="GET")return reply(405,{error:"METHOD_NOT_ALLOWED"},cors);
   try{return reply(200,{items:await shelf.publicList()},cors)}catch{return reply(503,{error:"UNAVAILABLE"},cors)}
  }
  if(PHOTO_KEY.test(url.pathname.slice(1))){
   if(method!=="GET")return reply(405,{error:"METHOD_NOT_ALLOWED"});
   try{
    const image=await photos.readPublished(url.pathname.slice(1));
    if(!image)return reply(404,{error:"NOT_FOUND"});
    return new Response(image,{headers:{"Content-Type":"image/jpeg","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
   }catch{return reply(503,{error:"UNAVAILABLE"})}
  }
  if(url.pathname!==path)return null;
  if(!["GET","POST"].includes(method))return reply(405,{error:"METHOD_NOT_ALLOWED"});
  if(method==="POST"&&request.headers.get("origin")!==origin)return reply(403,{error:"FORBIDDEN"});
  try{
   const actor=await actorFor(request);
   if(!allowed(actor))return reply(403,{error:"FORBIDDEN"});
   if(method==="GET")return reply(200,{items:await shelf.publicList()});
   const type=request.headers.get("content-type")?.split(";")[0];
   if(type==="image/jpeg"||type==="image/png")return reply(200,await photos.upload(actor,await readBounded(request,MAX_UPLOAD_BYTES)));
   if(type!=="application/json")return reply(415,{error:"INVALID_CONTENT_TYPE"});
   let body;try{body=JSON.parse((await readBounded(request,8192)).toString("utf8"))}catch(e){if(e.code)throw e;return reply(400,{error:"BAD_REQUEST"})}
   if(body?.action==="publish")return reply(200,await shelf.publish(actor,body));
   if(body?.action==="sale")return reply(200,await shelf.recordSale(actor,body.id,body.key,body.quantity));
   if(body?.action==="withdraw")return reply(200,await shelf.withdraw(actor,body.id));
   return reply(400,{error:"BAD_REQUEST"});
  }catch(e){
   const status={FORBIDDEN:403,BAD_REQUEST:400,INVALID_PHOTO:422,TOO_LARGE:413,CONFLICT:409}[e.code]??503;
   return reply(status,{error:status===503?"UNAVAILABLE":e.code});
  }
 };
}
