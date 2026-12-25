// Real YQL/transaction integration. Never point this at a cloud database.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {setTimeout as delay} from "node:timers/promises";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createYdbCatalogDrafts,catalogDraftSchema} from "./ydb-catalog-drafts.mjs";
import {normalizeCatalogDraft} from "./catalog-draft-core.mjs";
import {catalogDraftApi,catalogDraftPath,catalogSnapshot} from "./catalog-draft-api.mjs";

assert.equal(process.env.FLOWERA_ISOLATED_DRAFT_TEST,"1","Explicit disposable runner required");
for(const name of ["YDB_ENDPOINT","YDB_CONNECTION_STRING","YDB_DATABASE","YDB_TOKEN","YC_TOKEN","YDB_IAM_TOKEN"]) {
  assert.ok(!process.env[name],"No external database or credentials allowed");
}
const sdk=createRequire(import.meta.url)("ydb-sdk");
const driver=new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
const baseRun=createOrderQuery(driver,sdk);
const allRun=createOrderQuery(driver,sdk,{allResults:true});
const db=createYdbCatalogDrafts({run:async(sql,params)=>{
  try{return await allRun(sql,params)}
  catch(error){console.error("Local YQL failed:",error.issues??error.message);throw error}
}});
const session=c=>c.repeat(64);
const owner=session("a"),founder=session("b"),manager=session("c"),florist=session("d"),expired=session("e"),wrongVersion=session("f"),inactive=session("0"),fakeOwner=session("1"),nonPassword=session("2"),missing=session("3");
const draft=price=>({baseCatalogSha:"4".repeat(64),changes:[{id:"101",before:{price:2000,descriptionOverride:null},after:{price,descriptionOverride:"Тест: розы & тюльпаны"}}]});
try{
  assert.ok(await driver.ready(90000),"Disposable YDB unavailable");
  for(const ddl of [
    "CREATE TABLE IF NOT EXISTS staff_accounts (employee_id Utf8 NOT NULL, role Utf8, active Bool, password_version Uint64, PRIMARY KEY(employee_id));",
    "CREATE TABLE IF NOT EXISTS staff_sessions (session_hash Utf8 NOT NULL, employee_id Utf8, expires_at Timestamp, auth_method Utf8, password_version Uint64, PRIMARY KEY(session_hash));",
    ...catalogDraftSchema
  ]) {
    // driver.ready() only proves discovery/connectivity, not storage readiness.
    // Retry just the documented startup race on the disposable database.
    for(let attempt=0;;attempt++){
      try{
        await driver.queryClient.do({fn:async s=>{const result=await s.execute({text:ddl});await result.opFinished}});
        break;
      }catch(error){
        const waiting=error.issues?.some(issue=>issue.message?.includes("database doesn't have storage pools at all"));
        if(!waiting||attempt>=29)throw error;
        if(attempt===0)console.log("Waiting for disposable YDB storage pools...");
        await delay(1000);
      }
    }
  }
  console.log("READY: disposable schema created.");
  await baseRun(`
UPSERT INTO staff_accounts (employee_id,role,active,password_version) VALUES
 ('owner'u,'owner'u,true,1ul),('founder'u,'owner'u,true,1ul),
 ('fixture-manager'u,'manager'u,true,1ul),('fixture-florist'u,'florist'u,true,1ul),
 ('fixture-inactive'u,'owner'u,false,1ul),('fixture-fake-owner'u,'owner'u,true,1ul);
`);
  const fixtures=[
    [owner,"owner","PT1H","password",1],
    [founder,"founder","PT1H","password",1],
    [manager,"fixture-manager","PT1H","password",1],
    [florist,"fixture-florist","PT1H","password",1],
    [expired,"owner","expired","password",1],
    [wrongVersion,"owner","PT1H","password",2],
    [inactive,"fixture-inactive","PT1H","password",1],
    [fakeOwner,"fixture-fake-owner","PT1H","password",1],
    [nonPassword,"owner","PT1H","legacy",1]
  ];
  for(const [hash,id,lifetime,auth,version] of fixtures){
    const expiry=lifetime==="expired"?"CurrentUtcTimestamp()-Interval('PT1H')":"CurrentUtcTimestamp()+Interval('PT1H')";
    await baseRun(`DECLARE $hash AS Utf8; DECLARE $id AS Utf8; DECLARE $auth AS Utf8; DECLARE $version AS Uint64;
      UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version)
      VALUES ($hash,$id,${expiry},$auth,$version);`,{hash,id,auth,version});
  }
  console.log("READY: synthetic accounts and sessions seeded.");
  const empty={draft:null,version:0,updatedBy:null};
  assert.deepEqual(await db.get(owner),empty);assert.deepEqual(await db.get(founder),empty);
  console.log("PASS: both owners can read a missing draft.");
  for(const [index,bad] of [manager,florist,expired,wrongVersion,inactive,fakeOwner,nonPassword,missing].entries()){
    await assert.rejects(db.get(bad),{code:"FORBIDDEN"});
    await assert.rejects(db.save(bad,draft(2500),{expectedVersion:0}),{code:"FORBIDDEN"});
    console.log("PASS: unauthorized session case",index+1);
  }
  assert.deepEqual(await db.get(owner),empty);
  console.log("PASS: both owners have access; eight invalid or unauthorized sessions cannot read or write.");
  const first=await Promise.allSettled([
    db.save(owner,draft(2300),{expectedVersion:0}),
    db.save(founder,draft(2400),{expectedVersion:0})
  ]);
  const success=first.filter(x=>x.status==="fulfilled");
  const conflict=first.filter(x=>x.status==="rejected");
  assert.equal(success.length,1);assert.equal(conflict.length,1);assert.equal(conflict[0].reason.code,"CONFLICT");
  assert.equal(success[0].value.version,1);
  assert.deepEqual(await db.get(owner),success[0].value);assert.deepEqual(await db.get(founder),success[0].value);
  const later=success[0].value.updatedBy==="owner"?founder:owner;
  const laterId=later===owner?"owner":"founder";
  const second=await db.save(later,draft(2700),{expectedVersion:1});
  assert.deepEqual(second,{draft:normalizeCatalogDraft(draft(2700)),version:2,updatedBy:laterId});
  await assert.rejects(db.save(owner,draft(2600),{expectedVersion:1}),{code:"CONFLICT"});
  assert.deepEqual(await db.get(founder),second);
  console.log("PASS: concurrent first saves produce exactly one committed revision, one conflict; later stale save cannot overwrite.");
  const cleared=await db.save(owner,{...draft(2700),changes:[]},{expectedVersion:2});
  assert.equal(cleared.version,3);assert.deepEqual(await db.get(founder),cleared);
  await assert.rejects(db.save(founder,draft(2300),{expectedVersion:0}),{code:"CONFLICT"});
  // Exercise the new HTTP contract against the same disposable YDB.
  const snapshot=catalogSnapshot(Buffer.from(JSON.stringify({products:[{productId:101,name:"Fixture",description:"Source description",floweraPrice:2000,floweraCategory:"Монобукеты",isActive:true,isArchived:false,reviewStatus:"price_approved"}]})));
  const origin="https://cabinet.example.invalid";
  const request=(session,method,body,headers={origin,"content-type":"application/json"})=>catalogDraftApi({event:{rawPath:catalogDraftPath,requestContext:{http:{method}},headers,...(body===undefined?{}:{body:JSON.stringify(body)})},origin,session,store:db,loadSnapshot:async()=>snapshot});
  const read=await request(founder,"GET");
  assert.equal(read.statusCode,200);assert.equal(JSON.parse(read.body).version,3);assert.equal(JSON.parse(read.body).stale,true);
  const apiDraft={...draft(2800),baseCatalogSha:snapshot.baseCatalogSha};
  const form={expectedVersion:3,draft:apiDraft};
  assert.equal((await request(manager,"POST",form)).statusCode,403);
  assert.equal((await request(owner,"POST",form,{origin:"https://other.invalid","content-type":"application/json"})).statusCode,403);
  const saved=await request(founder,"POST",form);
  assert.equal(saved.statusCode,200);assert.equal(JSON.parse(saved.body).version,4);
  assert.equal((await request(owner,"POST",form)).statusCode,409);
  assert.deepEqual(JSON.parse((await request(owner,"GET")).body).draft,normalizeCatalogDraft(apiDraft));
  const finalClear=await db.save(owner,{...apiDraft,changes:[]},{expectedVersion:4});
  assert.equal(finalClear.version,5);
  console.log("PASS: private HTTP API backed by real YDB, origin checks, shared reads and stale writes.");
  await baseRun("UPDATE staff_accounts SET password_version=2ul WHERE employee_id='founder'u;");
  await assert.rejects(db.get(founder),{code:"FORBIDDEN"});
  await assert.rejects(db.save(founder,draft(2700),{expectedVersion:5}),{code:"FORBIDDEN"});
  await baseRun("UPDATE staff_accounts SET active=false WHERE employee_id='owner'u;");
  await assert.rejects(db.get(owner),{code:"FORBIDDEN"});
  await assert.rejects(db.save(owner,draft(2700),{expectedVersion:5}),{code:"FORBIDDEN"});
  const rows=await baseRun("SELECT draft_key,version,updated_by,payload_json FROM flowera_catalog_drafts;");
  assert.equal(rows.length,1);assert.equal(rows[0].draft_key,"catalog");assert.equal(Number(rows[0].version),5);assert.equal(rows[0].updated_by,"owner");
  assert.deepEqual(JSON.parse(rows[0].payload_json),finalClear.draft);
  console.log("PASS: clear increments revision; revoked password or disabled account cannot read or write; stored document unchanged.");
}finally{
  await driver.destroy();
}
