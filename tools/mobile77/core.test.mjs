import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {mobile,clean} from "./core.mjs";
const origin="https://fixture.apigw.yandexcloud.net";
const guest="a".repeat(64), owner="b".repeat(64);
const hash=s=>createHash("sha256").update(s).digest("hex");
const row={start:1,id:randomUUID(),guest:hash(guest),owner:hash(owner),phase:"armed"};
const atomic=change=>{
  const next=change(row);
  if(next) Object.assign(row,next);
  return next?.number;
};
const config={origin,atomic,clock:()=>2};
const post={version:"2.0",rawPath:"/pickup",requestContext:{http:{method:"POST"}},
  headers:{origin,"content-type":"text/plain"},body:guest};
const route=mobile({...config,enabled:true});
assert.equal((await mobile(config)(post)).statusCode,403);
for(const delta of [{rawQueryString:"x"},{body:owner},{headers:{...post.headers,origin:"null"}},
  {rawPath:"/api/orders"},{rawPath:"/review",body:owner}])
  assert.equal((await route({...post,...delta})).statusCode,403);
assert.equal((await mobile({...config,enabled:true,clock:()=>600001})(post)).statusCode,403);
const receipt=await route(post);
assert.equal(receipt.statusCode,200);
assert.equal((await route(post)).statusCode,403);
const review={...post,rawPath:"/review",body:owner};
assert.deepEqual(await route(review),receipt);
assert.equal((await route(review)).statusCode,403);
const resources=["database","function","gateway"].map(kind=>({kind,id:kind,folder:"test",run:"one"}));
const manifest={folder:"test",run:"one",resources};
const removed=[];
const adapter={read:k=>removed.includes(k)?null:resources.find(r=>r.kind===k),
 removeAndWait:k=>removed.push(k),empty:()=>removed.length===3};
await assert.rejects(clean({...manifest,run:"other"},adapter));
await clean(manifest,adapter);
await clean(manifest,adapter);
assert.deepEqual(removed,["gateway","function","database"]);
