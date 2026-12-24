import {test} from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readFileSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test("isolated archive rejects live configuration and cannot call MAX or Pages",()=>{
  const dir=mkdtempSync(join(tmpdir(),"notice-test-"));
  const scripts=fileURLToPath(new URL(".",import.meta.url));
  const folder="test0000000000000001", db="test0000000000000002";
  const source=join(dir,"reviewed.zip"), archive=join(dir,"sandbox.zip");
  const build=id=>execFileSync("python3",[join(scripts,"build-notice-sandbox.py"),source,archive,
    "--folder",id,"--database",db],{stdio:"pipe"});
  try {
    execFileSync("python3",[join(scripts,"build-notice-worker.py"),source]);
    assert.throws(()=>build("b1gjt1k44vium5o01gkh"));
    build(folder);
    execFileSync("unzip",["-q",archive,"-d",dir]);
    for (const name of readdirSync(dir)) {
      assert.doesNotMatch(name,/^max-|\.pem$/);
      if (/\.m?js$/.test(name)) assert.doesNotMatch(readFileSync(join(dir,name),"utf8"),
        /max\.ru|github\.io|\bfetch|node:https?|FLOWERA_BOT_TOKEN/);
    }
    writeFileSync(source,"unreviewed");
    assert.throws(()=>build(folder),/Unreviewed source/);
    const stub=join(dir,"node_modules/ydb-sdk");
    mkdirSync(stub,{recursive:true});
    writeFileSync(join(stub,"index.js"),`
      const identity=x=>x;
      exports.TypedValues={utf8:identity,uint64:identity};
      exports.TypedData={createNativeObjects:identity};
      exports.TokenAuthService=class {};
      exports.StatusCode={ABORTED:1};
      exports.Driver=class {
        constructor(opts){ global.opens++; global.db=opts.database; }
        async ready(){return true}
        async destroy(){}
        tableClient={withSessionRetry:fn=>fn({executeQuery:async(sql,params)=>{
          let rows=[];
          if(sql.includes("SELECT job FROM $ready"))rows=[{}];
          if(sql.includes("SELECT delivered"))rows=[{delivered:true}];
          if(sql.includes("SELECT notice_id,body"))rows=[{notice_id:"fake",body:"fixture"}];
          if(sql.includes("notification_queue")&&!this.claimed){this.claimed=true;rows=[{order_id:"fake"}]}
          if(sql.includes("UPSERT INTO flowera_order_notice_receipts"))global.receipts.push(params.$recipient);
          if(sql.includes("SET delivered=true"))global.receipts.push(params.$recipient);
          return {resultSets:[rows]};
        }})};
      };
    `);
    writeFileSync(join(dir,"probe.mjs"),`
      import assert from "node:assert/strict";
      import net from "node:net";
      import {syncBuiltinESMExports} from "node:module";
      let network=0;
      net.Socket.prototype.connect=globalThis.fetch=()=>{network++; throw Error("No network")};
      syncBuiltinESMExports();
      globalThis.opens=0;
      const {handler}=await import("./index.js");
      const invoke=job=>handler({messages:[{event_metadata:{
        event_id:"test",event_type:"yandex.cloud.events.serverless.triggers.TimerMessage",
        created_at:new Date().toISOString(),folder_id:"${folder}"
      },details:{trigger_id:job,payload:job}}]},{token:{access_token:"dummy"}});
      Object.assign(process.env,{MAX_TRIGGER_ID:"max",CATALOG_TRIGGER_ID:"catalog",TIMER_FOLDER_ID:"${folder}"});
      assert.equal((await invoke("max")).statusCode,403);
      process.env.SANDBOX_MARKER="synthetic-only";
      for(const key of ["FLOWERA_BOT_TOKEN","FLOWERA_ORDER_OWNER_IDS","NOTICE_YDB_DATABASE","YDB_ENDPOINT"]){
        process.env[key]="wrong";
        assert.equal((await invoke("max")).statusCode,403);
        delete process.env[key];
      }
      assert.equal(opens,0);
      for(const job of ["max","catalog"])for(const mode of ["ack","lost","reject","live"]){
        process.env.SIMULATION=mode;
        globalThis.receipts=[];
        assert.equal((await invoke(job)).body,mode==="ack"?"ok":"failed");
        assert.deepEqual(receipts.sort(),mode==="ack"?["11","22"]:mode==="lost"?["11"]:[]);
        assert.equal(globalThis.db,"/ru-central1/${folder}/${db}");
      }
      assert.equal(network,0);
    `);
    execFileSync(process.execPath,[join(dir,"probe.mjs")],{env:{},stdio:"pipe"});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
