// One additive table only. No row reads/writes, ALTER, DROP or other DDL.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {catalogDraftSchema} from "./ydb-catalog-drafts.mjs";

const TABLE="flowera_catalog_drafts";
const DDL="CREATE TABLE IF NOT EXISTS flowera_catalog_drafts (draft_key Utf8 NOT NULL, payload_json Utf8 NOT NULL, version Uint64 NOT NULL, updated_by Utf8 NOT NULL, updated_at Timestamp NOT NULL, PRIMARY KEY(draft_key));";
const TYPES={draft_key:4608,payload_json:4608,version:4,updated_by:4608,updated_at:50};
const same=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((v,i)=>v===b[i]);
const empty=a=>Array.isArray(a)&&a.length===0;
class Stop extends Error {}
const require=(yes,reason)=>{if(!yes)throw new Stop(reason)};

function verify(d){
  require(d?.self?.name===TABLE&&d.self.type===2,"TABLE_IDENTITY_MISMATCH");
  require(d.storeType==null||[0,1].includes(d.storeType),"NOT_ROW_TABLE");
  require(same(d.primaryKey,["draft_key"]),"KEY_MISMATCH");
  require(Array.isArray(d.columns)&&d.columns.length===5,"COLUMN_COUNT_MISMATCH");
  const names=new Set();
  for(const c of d.columns){
    require(Object.hasOwn(TYPES,c.name)&&!names.has(c.name),"COLUMN_NAME_MISMATCH");
    names.add(c.name);
    // For primitive columns the protocol uses a direct type (not Optional).
    // The explicit optional notNull flag, when present, must not contradict it.
    require(c.type?.typeId===TYPES[c.name]&&!c.type.optionalType&&c.notNull!==false,"TYPE_OR_NULLABILITY_MISMATCH");
    require(!c.fromLiteral&&!c.fromSequence&&(!c.family||c.family==="default"),"COLUMN_OPTIONS_MISMATCH");
  }
  require(empty(d.indexes)&&empty(d.changefeeds)&&!d.ttlSettings&&!d.tiering&&!d.temporary,"TABLE_OPTIONS_MISMATCH");
  require(d.attributes&&Object.keys(d.attributes).length===0,"TABLE_ATTRIBUTES_MISMATCH");
  require(Array.isArray(d.columnFamilies)&&d.columnFamilies.length<=1&&
    d.columnFamilies.every(x=>!x.name||x.name==="default"),"COLUMN_FAMILY_MISMATCH");
  require(!d.partitioningSettings?.partitionBy?.length||same(d.partitioningSettings.partitionBy,["draft_key"]),"PARTITION_KEY_MISMATCH");
  return true;
}

function directoryPresence(d){
  require(d?.self&&[1,4].includes(d.self.type)&&Array.isArray(d.children),"ROOT_DIRECTORY_UNCONFIRMED");
  const hit=d.children.filter(x=>x.name===TABLE);
  require(hit.length<=1,"AMBIGUOUS_DIRECTORY_ENTRY");
  if(hit.length)require(hit[0].type===2,"PATH_EXISTS_NOT_TABLE");
  return hit.length===1;
}

async function migrate({list,describe,create,schemeError}){
  require(same(catalogDraftSchema,[DDL]),"PINNED_DDL_MISMATCH");
  const listed=directoryPresence(await list());
  let current,absent=false;
  try{current=await describe()}catch(e){
    // A generic scheme error alone is not proof of absence.
    if(listed||!schemeError(e))throw new Stop("DESCRIBE_UNCONFIRMED");
    absent=true;
  }
  if(!absent){
    require(current,"DESCRIBE_EMPTY_UNCONFIRMED");
    require(listed,"DIRECTORY_DESCRIBE_DISAGREE");
    verify(current);
    return "ALREADY_PRESENT";
  }
  require(!listed,"LISTED_TABLE_DESCRIBE_UNCONFIRMED");
  require(!directoryPresence(await list()),"CONCURRENT_TABLE_CHANGE");
  console.log("STAGE B ABSENCE VERIFIED: root metadata and table describe agree.");
  await create(DDL);
  require(directoryPresence(await list()),"CREATE_NOT_CONFIRMED_IN_DIRECTORY");
  verify(await describe());
  return "CREATED";
}

async function inspect({list,describe,schemeError}){
  const listed=directoryPresence(await list());
  let d;
  try{d=await describe()}catch(e){
    if(!listed&&schemeError(e))return "ABSENT";
    throw new Stop("DESCRIBE_UNCONFIRMED");
  }
  require(listed&&d,"DIRECTORY_DESCRIBE_DISAGREE");
  verify(d);
  return "PRESENT_MATCH";
}

async function selfTest(){
  const good={self:{name:TABLE,type:2},storeType:1,primaryKey:["draft_key"],columns:Object.entries(TYPES).map(([name,typeId])=>({name,type:{typeId},notNull:true})),indexes:[],changefeeds:[],attributes:{},columnFamilies:[{name:"default"}]};
  assert.equal(verify(good),true);
  for(const bad of [{...good,primaryKey:["version"]},{...good,columns:good.columns.slice(1)},
    {...good,columns:[...good.columns.slice(0,4),{...good.columns[4],type:{optionalType:{item:{typeId:50}}}}]},
    {...good,columns:[...good.columns.slice(0,4),{...good.columns[4],notNull:false}]},
    {...good,indexes:[{}]},{...good,ttlSettings:{}},{...good,changefeeds:[{}]},
    {...good,attributes:{custom:"1"}},{...good,self:{name:TABLE,type:13}},
    {...good,columnFamilies:[{name:"custom"}]}])assert.throws(()=>verify(bad),Stop);
  let present=false, writes=0;
  const noTable=Error("synthetic");
  const fixture={list:async()=>({self:{type:4},children:present?[{name:TABLE,type:2}]:[]}),
    describe:async()=>{if(!present)throw noTable;return good},
    create:async q=>{assert.equal(q,DDL);writes++;present=true},schemeError:e=>e===noTable};
  assert.equal(await migrate(fixture),"CREATED");assert.equal(writes,1);
  assert.equal(await migrate(fixture),"ALREADY_PRESENT");assert.equal(writes,1);
  await assert.rejects(()=>migrate({...fixture,describe:async()=>({...good,indexes:[{}]})}),Stop);
  assert.equal(writes,1);
  present=false;
  await assert.rejects(()=>migrate({...fixture,describe:async()=>{throw Error("permission")}}),Stop);
  assert.equal(writes,1);
  await assert.rejects(()=>migrate({...fixture,describe:async()=>null}),Stop);
  assert.equal(writes,1);
  await assert.rejects(()=>migrate({...fixture,list:async()=>({self:{type:4},children:[{name:TABLE,type:1}]})}),Stop);
  assert.equal(writes,1);
  let reads=0;
  await assert.rejects(()=>migrate({...fixture,list:async()=>({self:{type:4},children:++reads===1?[]:[{name:TABLE,type:2}]})}),Stop);
  assert.equal(writes,1);
  console.log("New Stage B metadata, drift, absence, race, denial and no-op assertions passed.");
}

async function inspectTest(){
  const good={self:{name:TABLE,type:2},storeType:1,primaryKey:["draft_key"],columns:Object.entries(TYPES).map(([name,typeId])=>({name,type:{typeId},notNull:true})),indexes:[],changefeeds:[],attributes:{},columnFamilies:[]};
  const missing=Error("missing");
  const emptyRoot=async()=>({self:{type:4},children:[]});
  const listed=async()=>({self:{type:4},children:[{name:TABLE,type:2}]});
  assert.equal(await inspect({list:listed,describe:async()=>good}),"PRESENT_MATCH");
  assert.equal(await inspect({list:emptyRoot,describe:async()=>{throw missing},schemeError:e=>e===missing}),"ABSENT");
  await assert.rejects(()=>inspect({list:listed,describe:async()=>({...good,ttlSettings:{}})}),Stop);
  await assert.rejects(()=>inspect({list:emptyRoot,describe:async()=>good}),Stop);
  await assert.rejects(()=>inspect({list:emptyRoot,describe:async()=>{throw Error("denied")},schemeError:()=>false}),Stop);
  console.log("5 new read-only outcome checks passed; no DDL.");
}

async function live(readOnly=false){
  const sdk=createRequire(import.meta.url)("ydb-sdk");
  const url=new URL(process.env.YDB_CONNECTION_STRING);
  const databases=url.searchParams.getAll("database");
  require(url.protocol==="grpcs:"&&url.hostname.endsWith(".yandexcloud.net")&&!url.username&&!url.password&&!url.hash&&
    databases.length===1&&/^\/ru-central1\/[a-z0-9]{20}\/[a-z0-9]{20}$/.test(databases[0])&&process.env.YDB_IAM_TOKEN,"BAD_DATABASE_TARGET");
  const logger=Object.fromEntries(["fatal","error","warn","info","debug","trace"].map(k=>[k,()=>{}]));
  const driver=new sdk.Driver({endpoint:url.protocol+"//"+url.host,database:databases[0],
    authService:new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN),logger});
  let submitted=false;
  try{
    require(await driver.ready(10000),"DB_UNAVAILABLE");
    const readOps={
      list:()=>driver.schemeClient.listDirectory(""),
      describe:()=>driver.tableClient.withSession(s=>s.describeTable(TABLE)),
      schemeError:e=>e.constructor?.status===sdk.StatusCode.SCHEME_ERROR
    };
    if(readOnly){
      console.log("STAGE B READONLY: "+await inspect(readOps)+"; no DDL or row operations.");
      return;
    }
    const result=await migrate({...readOps,
      create:async ddl=>{
        require(ddl===DDL&&!submitted,"UNEXPECTED_OR_REPEATED_DDL");
        await driver.queryClient.do({idempotent:false,timeout:30000,fn:async session=>{
          // Even if the SDK retries the callback, refuse a second DDL request.
          require(!submitted,"DDL_OUTCOME_UNKNOWN_NO_RETRY");
          submitted=true;
          const r=await session.execute({text:ddl});await r.opFinished;
        }});
      }
    });
    console.log("STAGE B VERIFIED: "+result+"; exact five non-null columns, key, no indexes, TTL or changefeeds. No row operations.");
  }catch(error){
    const status=sdk.StatusCode[error.constructor?.status];
    const reason=error instanceof Stop?error.message:typeof status==="string"?status:"UNCONFIRMED";
    console.error("STAGE B STOP: "+reason+"; DDL submitted="+submitted+". Inspect metadata before any retry.");
    process.exitCode=1;
  }finally{await driver.destroy()}
}
try{
  if(process.argv[2]==="--self-test")await selfTest();
  else if(process.argv[2]==="--inspect-test")await inspectTest();
  else if(process.argv[2]==="--describe-only")await live(true);
  else if(process.argv[2]==="--live")await live();
  else throw new Stop("MODE_REQUIRED");
}catch(e){console.error("Stage B stopped: "+(e instanceof Stop?e.message:"UNCONFIRMED"));process.exitCode=1}
