import test from "node:test";
import assert from "node:assert/strict";
import {createLivePhotos,MAX_UPLOAD_BYTES,MAX_PHOTO_BYTES} from "./live-photos.mjs";
import {createYdbLivePhotos} from "./ydb-live-photos.mjs";
import {createLiveShelfHttp} from "./live-shelf-http.mjs";
import {liveShelfPage} from "./live-shelf-page.mjs";
const actor={role:"florist",session:"a".repeat(64)};
const jpeg=Buffer.from([255,216,1,2,255,217]);
const origin="https://cabinet.example.invalid";
test("photo service requires authorized staff, bounds input and stores encoded bytes only",async()=>{
 let writes=0;
 const photos=createLivePhotos({encode:async()=>jpeg,store:{put:async(session,key,data)=>{writes++;assert.equal(session,actor.session);assert.match(key,/^live\/[a-f0-9]{64}\.jpg$/);assert.equal(data,jpeg.toString("base64"));return true;}}});
 await assert.rejects(photos.upload({role:"customer",session:actor.session},jpeg),{code:"FORBIDDEN"});
 await assert.rejects(photos.upload(actor,Buffer.alloc(MAX_UPLOAD_BYTES+1)),{code:"INVALID_PHOTO"});
 await assert.rejects(photos.upload(actor,Buffer.from("<svg/>")),{code:"INVALID_PHOTO"});
 assert.equal(writes,0);
 const result=await photos.upload(actor,jpeg);assert.equal(writes,1);
 assert.deepEqual(await photos.upload(actor,jpeg),result);
});
test("oversized or malformed encoder output never reaches storage",async()=>{
 const store={put:async()=>{throw Error("must not store")}};
 for(const output of [Buffer.alloc(MAX_PHOTO_BYTES+1),Buffer.from("invalid")]){
  const photos=createLivePhotos({store,encode:async()=>output});await assert.rejects(photos.upload(actor,jpeg),{code:"INVALID_PHOTO"});
 }
});
test("photo database requires active session and public reads join published stock",async()=>{
 const queries=[];
 const store=createYdbLivePhotos(async(sql,values)=>{queries.push({sql,values});return [{body:jpeg.toString("base64")}]});
 const key="live/"+"b".repeat(64)+".jpg";
 await store.put(actor.session,key,jpeg.toString("base64"));await store.verified(actor.session,key);await store.readPublished(key);
 for(const q of queries.slice(0,2)){assert.match(q.sql,/a.active=true/);assert.match(q.sql,/session_hash/);}
 assert.match(queries[2].sql,/b.state='published'u/);assert.match(queries[2].sql,/s.available>0ul/);
});
test("private upload requires same origin and active actor; public image missing returns 404",async()=>{
 let uploads=0;
 const route=createLiveShelfHttp({origin,storefrontOrigin:"https://rr1ckk.github.io",actorFor:async req=>req.headers.has("x-test-auth")?actor:null,
 photos:{upload:async()=>{uploads++;return {photoKey:"test"}},readPublished:async()=>null},
 shelf:{publicList:async()=>[]}});
 const upload=(headers)=>route(new Request(origin+"/cabinet/live-shelf/api",{method:"POST",headers:{"content-type":"image/jpeg",...headers},body:jpeg}));
 assert.equal((await upload({origin:"https://other.invalid","x-test-auth":"1"})).status,403);
 assert.equal((await upload({origin})).status,403);
 assert.equal(uploads,0);
 assert.equal((await upload({origin,"x-test-auth":"1"})).status,200);
 assert.equal(uploads,1);
 assert.equal((await route(new Request(origin+"/live/"+"a".repeat(64)+".jpg"))).status,404);
 const response=await route(new Request(origin+"/api/live-shelf"));assert.equal(response.status,200);assert.deepEqual(await response.json(),{items:[]});
});
test("mobile page supports camera, gallery, preview and single publication action",()=>{
 const html=liveShelfPage(actor);assert.match(html,/capture="environment"/);assert.match(html,/id="live-file"/);assert.match(html,/id="live-preview"/);assert.match(html,/id="live-quantity"[^>]*value="1"/);assert.match(html,/Опубликовать на витрине/);
});
