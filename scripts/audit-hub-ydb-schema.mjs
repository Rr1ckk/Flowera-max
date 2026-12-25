// Metadata only: no YQL, scans, DDL, table writes or row reads.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const U=4608,N=4,T=50,B=6,J=4610; // YDB primitive type IDs
const spec=(key,columns,indexes={})=>({key,columns,indexes});
const contract={
  flowera_order_stock:spec(["product_id"],{product_id:U,available:N,flowwow_debt:N}),
  flowera_orders:spec(["order_id"],{order_id:U,fingerprint:U,details:U,florist_details:U,assigned_florist_id:U,total:N,status:U,created_at:T,updated_at:T,updated_by:U,notified:B,notify_after:T,notify_lease:U},{order_queue:["status","created_at"],notification_queue:["notified","notify_after"]}),
  flowera_order_lines:spec(["order_id","product_id"],{order_id:U,product_id:U,quantity:N}),
  flowera_order_duty:spec(["slot"],{slot:U,employee_id:U,shift_id:U,changed_at:T}),
  flowera_order_notice_receipts:spec(["order_id","recipient"],{order_id:U,recipient:U}),
  flowera_order_rate:spec(["bucket"],{bucket:U,hits:N,expires_at:T}),
  flowera_order_flowwow_sales:spec(["sale_id","product_id"],{sale_id:U,product_id:U,quantity:N,recorded_by:U,recorded_at:T}),
  staff_accounts:spec(["employee_id"],{employee_id:U,name:U,active:B,role:U,password_version:N,login:U,password_hash:U,version:N,max_id:U}),
  staff_sessions:spec(["session_hash"],{session_hash:U,employee_id:U,expires_at:T,auth_method:U,password_version:N}),
  staff_identities:spec(["identity_key"],{identity_key:U,employee_id:U}),
  staff_audit:spec(["event_id"],{event_id:U,actor_id:U,employee_id:U,action:U,created_at:T,detail:J}),
  finance_days:spec(["day_key"],{day_key:U,record_json:U,version:N,updated_by:U,updated_at:T}),
  finance_audit:spec(["event_id"],{event_id:U,day_key:U,actor_id:U,version:N,previous_json:U,record_json:U,created_at:T}),
  flowera_catalog_notices:spec(["notice_id","recipient"],{notice_id:U,recipient:U,body:U,delivered:B,lease:U,notify_after:T,created_at:T})
};
const names=Object.keys(contract);
const same=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((x,i)=>x===b[i]);
const baseType=t=>t?.optionalType?.item?.typeId??t?.typeId;
function evaluate(d,e){
  if(!d||!Array.isArray(d.columns))return "UNCONFIRMED";
  const columns=new Map(d.columns.map(c=>[c.name,c.type]));
  if(!same(d.primaryKey,e.key))return "KEY_MISMATCH";
  for(const [name,type] of Object.entries(e.columns)){
    if(!columns.has(name))return "COLUMN_MISSING";
    if(baseType(columns.get(name))!==type)return "TYPE_MISMATCH";
  }
  for(const [name,keys] of Object.entries(e.indexes)){
    const index=d.indexes?.find(x=>x.name===name);
    if(!index||!same(index.indexColumns,keys))return "INDEX_MISMATCH";
  }
  return "MATCH";
}
function selfTest(){
  const e=contract.flowera_orders;
  const good={primaryKey:e.key,columns:Object.entries(e.columns).map(([name,typeId])=>({name,type:{optionalType:{item:{typeId}}}})),
    indexes:Object.entries(e.indexes).map(([name,indexColumns])=>({name,indexColumns}))};
  assert.equal(evaluate(good,e),"MATCH");
  assert.equal(evaluate({...good,primaryKey:["wrong"]},e),"KEY_MISMATCH");
  assert.equal(evaluate({...good,columns:good.columns.slice(1)},e),"COLUMN_MISSING");
  assert.equal(evaluate({...good,columns:[{name:"order_id",type:{typeId:N}},...good.columns.slice(1)]},e),"TYPE_MISMATCH");
  assert.equal(evaluate({...good,indexes:[]},e),"INDEX_MISMATCH");
  assert.equal(evaluate({...good,indexes:[{...good.indexes[0],indexColumns:["created_at","status"]},good.indexes[1]]},e),"INDEX_MISMATCH");
  assert.equal(evaluate(null,e),"UNCONFIRMED");
  assert.equal(names.length,14);
  console.log("8 metadata contract assertions passed.");
}
async function live(){
  const sdk=createRequire(import.meta.url)("ydb-sdk");
  const url=new URL(process.env.YDB_CONNECTION_STRING);
  const database=url.searchParams.get("database");
  if(url.protocol!=="grpcs:"||!url.hostname.endsWith(".yandexcloud.net")||url.username||url.password||url.hash||
    !/^\/ru-central1\/[a-z0-9]{20}\/[a-z0-9]{20}$/.test(database)||!process.env.YDB_IAM_TOKEN)throw Error("bad target");
  const driver=new sdk.Driver({endpoint:url.protocol+"//"+url.host,database,authService:new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
  try{
    if(!await driver.ready(10000))throw Error("connection unavailable");
    const result={};
    for(const name of names){
      try{
        const d=await driver.tableClient.withSession(s=>s.describeTable(database+"/"+name));
        result[name]=evaluate(d,contract[name]);
      }catch(error){
        const status=sdk.StatusCode[error.constructor?.status];
        result[name]=["UNAUTHORIZED","SCHEME_ERROR","UNAVAILABLE","TIMEOUT","OVERLOADED"].includes(status)?status:"UNCONFIRMED";
      }
    }
    console.log("SCHEMA_METADATA "+JSON.stringify({checked:names.length,matched:Object.values(result).filter(x=>x==="MATCH").length,tables:result}));
    return Object.values(result).every(v=>v==="MATCH")?0:1;
  }finally{await driver.destroy();}
}
try{
  if(process.argv[2]==="--self-test")selfTest();
  else if(process.argv[2]==="--names")console.log(JSON.stringify(names));
  else if(process.argv[2]==="--describe")process.exitCode=await live();
  else throw Error("mode required");
}catch{console.log("SCHEMA_METADATA unavailable; no raw SDK errors printed.");process.exitCode=1;}
