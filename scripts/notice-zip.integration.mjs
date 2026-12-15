// Run in a separate process after notice-clock.integration.mjs. No cloud configuration.
import {createRequire} from "node:module";
import {resolve} from "node:path";
import assert from "node:assert/strict";
const require = createRequire(resolve(process.argv[2],"index.js"));
assert.ok(!process.env.YDB_ENDPOINT,"Refuse SDK discovery override in local tests");
const sdk = require("ydb-sdk");
let opened = 0, pages = 0, sends = 0;
class LocalDriver extends sdk.Driver {
  constructor() {
    super({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
    opened++;
  }
}
require.cache[require.resolve("ydb-sdk")].exports = {...sdk,Driver:LocalDriver};
assert.equal(require("ydb-sdk").Driver,LocalDriver);
const {handler} = require("./index.js");
globalThis.fetch = async url=>{
  if (String(url).startsWith("https://rr1ckk.github.io/")) {
    pages++;
    return Response.json({syncedAt:new Date().toISOString(),products:[]});
  }
  assert.equal(new URL(url).hostname,"platform-api2.max.ru");
  sends++;
  return Response.json({message:{body:{mid:"synthetic"}}});
};
const context = {token:{access_token:"synthetic"}};
const fixed = Date.now();
const event = job=>({messages:[{event_metadata:{
  event_id:"test",event_type:"yandex.cloud.events.serverless.triggers.TimerMessage",
  created_at:new Date(fixed).toISOString().replace("Z","123Z"),cloud_id:"test",folder_id:"folder"
},details:{trigger_id:"test-"+job,payload:job}}]});
Object.assign(process.env,{MAX_TRIGGER_ID:"test-max",CATALOG_TRIGGER_ID:"test-catalog",
  TIMER_FOLDER_ID:"folder",NOTICE_YDB_ENDPOINT:"grpcs://ydb.serverless.yandexcloud.net:2135",
  NOTICE_YDB_DATABASE:"/ru-central1/fake/test",CABINET_ORIGIN:"https://test.apigw.yandexcloud.net",
  FLOWERA_BOT_TOKEN:"synthetic",FLOWERA_ORDER_OWNER_IDS:"11,22",
  FLOWERA_CATALOG_NOTICES_ENABLED_SINCE:new Date(fixed-3600000).toISOString()});
assert.equal((await handler(event("max"),context)).statusCode,403);
process.env.FLOWERA_NOTICE_CLOCK="approved";
const wrong = event("max");
wrong.messages[0].details.trigger_id="test-catalog";
for (const input of [wrong,{...event("max"),version:"2.0"},{action:"flowera-catalog-notices-run"}]) {
  assert.equal((await handler(input,context)).statusCode,403);
}
assert.equal((await handler(event("max"),{})).statusCode,403);
assert.equal(opened,0);
for (const job of ["catalog","max"]) {
  assert.equal((await handler(event(job),context)).body,"ok");
  assert.equal((await handler(event(job),context)).body,"skipped");
}
assert.equal(opened,4);
assert.equal(pages,1);
console.log("ZIP entry, denied events, local queues, replay OK. Mock sends:",sends);
