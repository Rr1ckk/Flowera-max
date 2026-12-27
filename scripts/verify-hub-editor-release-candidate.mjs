// All data and sessions below are synthetic; never invoke the live handler.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {homeResponse} from "./cloud-cabinet-ui.mjs";
import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";
import {routeDraftCabinet,catalogPagePath} from "./catalog-draft-page.mjs";
import {routeOrders} from "./orders-catalog-draft-entry.mjs";
const require=createRequire(import.meta.url);
const {decorateHubIcon}=require("./hub-icon-response.cjs");
const {route}=require("./index.js");
const origin="https://example.invalid";
const event=(rawPath,query="")=>({version:"2.0",rawPath,rawQueryString:query,requestContext:{http:{method:"GET"}}});
function verified(e,original){
 const r=decorateHubIcon(e,original);
 const match=r.body.match(/<link rel="icon" type="image\/png" sizes="192x192" href="data:image\/png;base64,([A-Za-z0-9+/=]+)">/);
 assert.ok(match,"Icon must exist in actual package HTML");
 assert.equal(createHash("sha256").update(Buffer.from(match[1],"base64")).digest("hex"),"2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d");
 assert.equal(r.body.replace(match[0],""),original.body);
 const key=Object.keys(original.headers).find(k=>k.toLowerCase()==="content-security-policy");
 assert.deepEqual(r.headers,{...original.headers,[key]:original.headers[key].replace(/;\s*$/,"")+"; img-src data:"});
 return r;
}
const guest=await route(event("/cabinet"),{session:async()=>false},origin);
assert.equal(guest.statusCode,200);
assert.match(verified(event("/cabinet"),guest).body,/action="\/cabinet\/login" method="post"/);
for(const [id,role] of [["owner","owner"],["founder","owner"],["florist","florist"]]){
 const actor={id,role,name:id},base=homeResponse(actor),allowed=role==="owner";
 const store={get:async()=>{if(!allowed)throw Object.assign(Error("forbidden"),{code:"FORBIDDEN"});return {version:0,draft:null}}};
 const args={origin,session:"a".repeat(64),createStore:()=>store,legacy:async()=>base};
 const home=await routeDraftCabinet({...args,event:event("/cabinet")});
 assert.equal(home.body.includes('href="/cabinet/catalog"'),allowed);
 assert.equal(home.body.includes('href="/cabinet?view=marketing"'),allowed);
 assert.match(verified(event("/cabinet"),home).body,/class="hub-word">HUB/);
 const editor=await routeDraftCabinet({...args,event:event(catalogPagePath)});
 assert.equal(editor.statusCode,allowed?200:403);
 if(allowed)verified(event(catalogPagePath),editor);
 else assert.equal(decorateHubIcon(event(catalogPagePath),editor),editor);
 const marketing=await catalogMarketingResponse({actor,query:"view=marketing&days=1",read:async()=>null});
 if(allowed)verified(event("/cabinet","view=marketing&days=1"),marketing);
 else assert.equal(decorateHubIcon(event("/cabinet"),marketing),marketing);
}
delete process.env.FLOWERA_CATALOG_DRAFTS_ENABLED;
const disabled=await routeOrders({event:event(catalogPagePath)});
assert.equal(disabled.statusCode,404);
assert.equal(decorateHubIcon(event(catalogPagePath),disabled),disabled);
console.log("PASS historical HUB login, both owner home/editor, marketing, florist exclusion, disabled route and icon-only response delta.");
