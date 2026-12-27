// No production connections: render original package responses with synthetic actors.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {homeResponse} from "./cloud-cabinet-ui.mjs";
import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";
const require=createRequire(import.meta.url);
const {decorateHubIcon,wrapHubIcon}=require("./hub-icon-response.cjs");
const {route}=require("./index.js");
const origin="https://example.invalid",event={version:"2.0",rawPath:"/cabinet",rawQueryString:"",requestContext:{http:{method:"GET"}}};
const verify=(e,before)=>{
 const after=decorateHubIcon(e,before);
 const link=after.body.match(/<link rel="icon" type="image\/png" sizes="192x192" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/);
 assert.ok(link);
 assert.equal(createHash("sha256").update(Buffer.from(link[1],"base64")).digest("hex"),"2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d");
 assert.equal(after.body.replace(link[0],""),before.body);
 const key=Object.keys(before.headers).find(k=>k.toLowerCase()==="content-security-policy");
 assert.deepEqual(after.headers,{...before.headers,[key]:before.headers[key].replace(/;\s*$/,"")+"; img-src data:"});
 return after;
};
const guest=await route(event,{session:async()=>false},origin);
assert.equal(guest.statusCode,200);assert.match(verify(event,guest).body,/action="\/cabinet\/login" method="post"/);
for(const id of ["owner","founder"]){
 const actor={id,role:"owner",name:"Fixture"};
 verify(event,homeResponse(actor));
 const marketing=await catalogMarketingResponse({actor,query:"view=marketing&days=1",read:async()=>null});
 verify({...event,rawQueryString:"view=marketing&days=1"},marketing);
}
const nonHtml={statusCode:200,headers:{"Content-Type":"application/json"},body:'{"fixture":true}'};
for(const [e,r] of [[{...event,rawPath:"/api/orders"},guest],[event,nonHtml],[event,{...guest,statusCode:303}],[event,{...guest,statusCode:403}]]){
 assert.equal(await wrapHubIcon(async()=>r)(e),r);
}
console.log("PASS icon-only actual historical guest, both owners and marketing HTML; JSON, public routes, redirects and errors identical.");
