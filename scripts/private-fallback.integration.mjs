// Run only after the standalone loopback journal integration has seeded its schema.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {generateKeyPairSync} from "node:crypto";
import {resolve} from "node:path";

const require = createRequire(resolve(process.argv[2],"index.js"));
const target = require("./target.json");
assert.deepEqual(target, JSON.parse(readFileSync("deploy/flowwow-test-target.json")));
assert.ok(!process.env.YDB_ENDPOINT);
const sdk = require("ydb-sdk");
let opened = 0, closed = 0, requests = 0, auth = 0, posts = 0;
class LocalDriver extends sdk.Driver {
  constructor(options) {
    assert.equal(options.database,"/ru-central1/"+target.folder+"/"+target.database);
    assert.equal(options.endpoint,"grpcs://ydb.serverless.yandexcloud.net:2135");
    super({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
    opened++;
  }
  async destroy() { await super.destroy(); closed++; }
}
require.cache[require.resolve("ydb-sdk")].exports = {...sdk,Driver:LocalDriver};
assert.equal(require("ydb-sdk").Driver,LocalDriver);
const {handler} = require("./index.js");
const context = {token:{access_token:"synthetic"}};
const now = Date.now();
const at = offset => new Date(now+offset).toISOString();
const event = (offset=0,trigger=target.trigger) => ({messages:[{
  event_metadata:{event_type:"yandex.cloud.events.serverless.triggers.TimerMessage",
    folder_id:target.folder,created_at:at(offset),event_id:"synthetic"},
  details:{payload:"flowwow",trigger_id:trigger}
}]});
const catalog = JSON.parse(readFileSync("data/flowera-catalog-draft.json"));
let lost = false;
globalThis.fetch = async (url,options)=>{
  requests++;
  assert.equal(options.redirect,"error");
  const u = new URL(url);
  if (options.method === "GET") {
    assert.equal(options.headers.Authorization,undefined);
    assert.ok(["api.github.com","rr1ckk.github.io"].includes(u.hostname));
    if (u.pathname.endsWith("/git/ref/heads/main"))
      return Response.json({ref:"refs/heads/main",object:{type:"commit",sha:"a".repeat(40)}});
    if (u.pathname.endsWith("/runs")) return Response.json({total_count:0,workflow_runs:[]});
    if (u.pathname.endsWith("flowwow-sync.yml"))
      return Response.json({state:"active",path:".github/workflows/flowwow-sync.yml"});
    if (u.pathname.endsWith(".json")) return Response.json(catalog);
    return new Response("feed");
  }
  assert.equal(options.method,"POST");
  if (url === "https://api.github.com/app/installations/456/access_tokens") {
    auth++;
    return Response.json({token:"ghs_synthetic",expires_at:at(3600000),permissions:{actions:"write"},
      repositories:[{full_name:"Rr1ckk/Flowera-max"}]},{status:201});
  }
  const repo = "Rr1ckk/Flowera-max";
  assert.equal(url,"https://api.github.com/repos/"+repo+"/actions/workflows/flowwow-sync.yml/dispatches");
  assert.deepEqual(JSON.parse(options.body),{ref:"main",inputs:{fallback:true}});
  posts++;
  if (lost) throw Error("synthetic transport loss");
  return Response.json({workflow_run_id:42,run_url:"https://api.github.com/repos/"+repo+"/actions/runs/42",
    html_url:"https://github.com/"+repo+"/actions/runs/42"});
};

const invoke = async (input=event()) => (await handler(input,context)).reason;
assert.equal(await invoke(),"timer-denied");
process.env.FLOWWOW_FALLBACK_MODE="active";
process.env.FALLBACK_APP_PEM=generateKeyPairSync("rsa",{modulusLength:2048}).privateKey.export({type:"pkcs8",format:"pem"});
for (const input of [{},event(-300000),event(90000),event(0,"other"),{...event(),mode:"active"}])
  assert.equal(await invoke(input),"timer-denied");
assert.equal((await handler(event(),{})).reason,"timer-denied");
process.env.YDB_ENDPOINT="forbidden";
assert.equal(await invoke(),"timer-denied");
delete process.env.YDB_ENDPOINT;
assert.equal(requests,0);
catalog.syncedAt=at(-60000);
assert.equal(await invoke(),"catalog-fresh");
assert.equal(opened+auth+posts,0);
catalog.syncedAt=at(-8*3600000);
assert.equal(await invoke(),"dispatch-accepted");
assert.equal(await invoke(),"already-reserved");
assert.equal(posts,1);
catalog.syncedAt=at(-9*3600000);
lost=true;
assert.equal(await invoke(),"dispatch-unconfirmed");
assert.equal(await invoke(),"already-reserved");
assert.equal(posts,2);
assert.equal(auth,2);
assert.equal(opened,4);
assert.equal(closed,opened);
console.log("Extracted private runtime verified with local YDB and synthetic HTTP.");
