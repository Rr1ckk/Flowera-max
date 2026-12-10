import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {githubSources} from "./sources.mjs";
import {createYdbMarketing} from "./store.mjs";
import {createMarketingQueue, digestOf} from "./queue.mjs";
import {marketingRoute, runScheduled} from "./cabinet.mjs";
import {createVkStories} from "./vk.mjs";

// Simulates YDB's transaction outcome and stores JSON exactly as the adapter
// declares it. Each queue instance gets a separate adapter over the same data.
function database() {
  let revision = "initial", payload = "[]";
  const images = new Map();
  const owner = "f".repeat(64);
  let activeOwner = true;
  const run = async (sql, params) => {
    if (sql.startsWith("SELECT revision,payload")) return [{revision,payload}];
    if (sql.startsWith("DECLARE $digest")) return images.has(params.digest) ? [{jpeg_base64:images.get(params.digest)}] : [];
    assert.match(sql, /UPSERT INTO marketing_queue/);
    if (params.session !== undefined) {
      assert.match(sql, /staff_sessions.*staff_accounts/s);
      assert.match(sql, /a.password_version=s.password_version/);
      if (params.session !== owner || !activeOwner) return [{n:0}];
    }
    if (params.previous !== revision) return [{n:0}];
    revision = params.revision;
    payload = params.payload;
    if (params.jpeg) images.set(params.digest, params.jpeg);
    return [{n:1}];
  };
  return {owner, run, disable: () => {activeOwner = false}};
}

function fixture() {
  const db = database();
  let now = Date.parse("2026-12-10T10:00:00Z"), price = 1299.13;
  const catalog = async () => ({
    syncedAt: new Date(now).toISOString(),
    products: [{productId:10, floweraPrice:price, isActive:true, isArchived:false, stock:1, reviewStatus:"price_approved"}],
  });
  const queue = () => createMarketingQueue({store:createYdbMarketing(db.run), catalog, now:() => now, convert:async data => data});
  const draft = async (text = "image", replaces = "") => {
    const bytes = Buffer.from(text);
    return queue().submit(db.owner, {image:bytes.toString("base64"),sha256:digestOf(bytes),product:"10",
      rubles:1299.13,scheduled:"2026-12-10T14:10",replaces});
  };
  const approval = row => queue().approve(db.owner,row.id,row.digest,row.planVersion);
  return {db, queue, draft, approval, due:() => {now += 15*60_000}, changePrice:() => {price++}};
}

test("draft, preview, approval and cancellation survive independent invocations", async () => {
  const f = fixture();
  const row = await f.draft();
  assert.equal((await f.queue().preview(row.id)).toString(),"image");
  assert.equal((await f.queue().list())[0].status,"draft");
  await assert.rejects(f.queue().approve(f.db.owner,row.id,"wrong",row.planVersion), {code:409});
  await f.approval(row);
  await assert.rejects(f.draft(), {code:409});
  await f.queue().cancel(f.db.owner,row.id);
  f.due();
  await f.queue().tick({prepare:async () => {throw new Error("cancelled draft reached VK")}});
  assert.equal((await f.queue().list())[0].status,"cancelled");
});

test("role and current session are checked on HTTP and when committing", async () => {
  const f = fixture();
  const row = await f.draft();
  const event = {version:"2.0", rawPath:"/cabinet/marketing/api/" + row.id + "/approve",
    requestContext:{http:{method:"POST"}}, headers:{origin:"https://cabinet.test","content-type":"application/json"},
    body:JSON.stringify({digest:row.digest, planVersion:row.planVersion, role:"owner"})};
  const origin = "https://cabinet.test";
  const call = (auth, request = event) => marketingRoute(request,{origin,auth,queue:f.queue()});
  assert.equal((await call(async () => null)).statusCode,401);
  assert.equal((await call(async () => f.db.owner,{...event,headers:{...event.headers,Origin:origin}})).statusCode,403);
  f.db.disable();
  assert.equal((await call(async () => f.db.owner)).statusCode,409);
  assert.equal((await f.queue().list())[0].status,"draft");
  const get = {...event,requestContext:{http:{method:"GET"}},rawPath:"/cabinet/marketing/api/" + row.id + "/preview"};
  assert.equal((await call(async () => null,get)).statusCode,401);
});

test("only one concurrent invocation can save; ambiguity prevents later sends", async () => {
  const f = fixture();
  await f.approval(await f.draft("a"));
  await f.approval(await f.draft("b"));
  f.due();
  let saves = 0, resume, entered;
  const start = new Promise(resolve => {entered = resolve});
  const parked = new Promise(resolve => {resume = resolve});
  const vk = {prepare:async () => "receipt", save:async () => {saves++; entered(); await parked; throw new Error("timeout")}};
  const first = f.queue().tick(vk);
  await start;
  await f.queue().tick(vk);
  resume();
  await first;
  await f.queue().tick(vk);
  assert.equal(saves,1);
  assert.deepEqual((await f.queue().list()).map(row => row.status),["needs_review","queued"]);
});

test("a fresh price change after upload blocks stories.save", async () => {
  const f = fixture();
  await f.approval(await f.draft());
  f.due();
  let saved = false;
  await f.queue().tick({prepare:async () => {f.changePrice();return "receipt"},save:async () => {saved = true}});
  assert.equal(saved,false);
  assert.equal((await f.queue().list())[0].status,"rejected");
});

test("legacy import verifies fixed ID, then persists new ID before deleting", async () => {
  const f = fixture();
  await assert.rejects(f.queue().importLegacy(f.db.owner,{activeStory:async () => null}),{code:409});
  const legacy = await f.queue().importLegacy(f.db.owner,{activeStory:async id => {
    assert.equal(id,456239028);
    return {date:Date.parse("2026-12-10T09:00:00Z")/1000};
  }});
  const replacement = await f.draft("new image",legacy.id);
  await f.approval(replacement);
  f.due();
  await f.queue().tick({prepare:async () => "receipt",save:async () => 456239029,
    retire:async id => {
      assert.equal(id,456239028);
      assert.equal((await f.queue().list()).find(row => row.id === replacement.id).storyId,456239029);
      return "done";
    },stats:async () => ({views:12})});
  const [old,current] = await f.queue().list();
  assert.equal(old.replacedBy,replacement.id);
  assert.equal(current.stats.views,12);
});

test("worker stays disabled without the exact private timer configuration", async () => {
  const queue = {tick:async () => {throw new Error("unexpected live run")}};
  assert.deepEqual(await runScheduled(queue,{},{}),{statusCode:204});
  assert.deepEqual(await runScheduled(queue,{messages:[]},{FLOWERA_MARKETING_LIVE:"1"}),{statusCode:204});
});

test("recovery HTTP contract and ambiguous responses", async () => {
  const requests = [];
  const replies = [
    {response:{groups:[{id:243301102,screen_name:"flowera_ulsk"}]}},
    {response:{upload_url:"https://upload.vk.com/photo"}},
    {response:{upload_result:"test-receipt"}},
    {response:{items:[{id:42,owner_id:-243301102}]}},
    {response:{count:1,items:[{id:456239028,owner_id:-999,type:"photo"}]}},
  ];
  const vk = createVkStories("synthetic", async (url, options) => {
    requests.push({url:String(url),options});
    return Response.json(replies.shift());
  });
  assert.equal(await vk.save(await vk.prepare(Buffer.from("jpeg"))),42);
  assert.equal(requests[0].options.headers["User-Agent"],"FloweraCampaign/1.0");
  assert.equal(requests[0].options.headers.Accept,"application/json");
  assert.equal(requests[1].options.body.get("v"),"5.199");
  assert.equal(requests[1].options.body.get("add_to_news"),"1");
  assert.match(requests[2].options.body.toString(),/name="file"; filename="flowera.jpg"/);
  assert.equal(requests[2].options.redirect,"error");
  assert.doesNotMatch(requests[2].options.body.toString(),/synthetic/);
  await assert.rejects(vk.activeStory(456239028),/identity mismatch/);
  const malformed = createVkStories("synthetic",async () => new Response("not JSON"));
  await assert.rejects(malformed.save("receipt"));
});

test("GitHub manifest binds image and digest to one commit; imports are unplanned and idempotent", async () => {
  const f = fixture();
  const bytes = Buffer.from("synthetic-banner");
  const commit = "a".repeat(40);
  const image = {file:"banner.png",sha256:digestOf(bytes),title:"Новый баннер"};
  const urls = [];
  const sources = githubSources(async url => {
    urls.push(String(url));
    if (url.includes("/branches/")) return Response.json({commit:{sha:commit}});
    if (url.endsWith("/index.json")) return Response.json({version:1,items:[image]});
    return new Response(bytes);
  });
  const [first, second] = await Promise.all([
    f.queue().importInbox(f.db.owner, sources.inbox),
    f.queue().importInbox(f.db.owner, sources.inbox),
  ]);
  assert.equal(first.imported.length + second.imported.length, 1);
  assert.ok(urls.every(url => url.includes("/branches/") || url.includes("/" + commit + "/assets/marketing-inbox/")));
  const [draft] = await f.queue().list();
  assert.equal(draft.status,"draft");
  assert.equal(draft.product,undefined);
  await assert.rejects(f.queue().approve(f.db.owner,draft.id,draft.digest),{code:409});
  const plan = await f.queue().plan(f.db.owner,draft.id,{product:"10",scheduled:"2026-12-10T14:15",rubles:1});
  assert.equal(plan.rubles,1299.13);
  const revised = await f.queue().plan(f.db.owner,draft.id,{product:"10",scheduled:"2026-12-10T14:20"});
  await assert.rejects(f.approval(plan),{code:409});
  assert.equal((await f.approval(revised)).status,"queued");
});

test("catalog age fails closed while unplanned imports continue", async () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const db = database();
  const queue = createMarketingQueue({store:createYdbMarketing(db.run),now:()=>now,convert:async data=>data,
    catalog:async()=>({syncedAt:new Date(now-8*3600000-1).toISOString(),products:[]})});
  await assert.rejects(queue.offers(),{code:409});
  const bytes = Buffer.from("fresh-banner");
  const result = await queue.importInbox(db.owner,async()=>({
    items:[{title:"Тест",file:"sample.jpg",sha256:digestOf(bytes),commit:"a".repeat(40)}],download:async()=>bytes,
  }));
  assert.equal(result.imported.length,1);
});

test("additive YDB migration preserves existing revision, and a schema mismatch stops it", async () => {
  const require = createRequire(import.meta.url);
  const {migrate} = require("./migrate.cjs");
  const yql = readFileSync(new URL("schema.yql",import.meta.url),"utf8");
  const tables = new Map();
  let seed;
  const session = {
    async describeTable(name) {
      if (!tables.has(name)) throw Error("missing");
      return tables.get(name);
    },
    async executeQuery(sql) {
      if (sql.includes("INSERT")) {
        assert.match(sql,/LEFT ONLY JOIN/);
        seed ??= {revision:"initial",payload:"[]"};
        return {};
      }
      return {resultSets:[[seed]]};
    },
  };
  const create = async (_session,name,fields,key) => tables.set(name,{primaryKey:[key],
    columns:fields.map(field=>({name:field,type:{typeId:4608}}))});
  const options = {create,native:x=>x,utf8:4608};
  await migrate(session,yql,options);
  seed = {revision:"kept",payload:'[{"id":"kept"}]'};
  await migrate(session,yql,options);
  await migrate(session,yql,{...options,create:null});
  assert.equal(seed.revision,"kept");
  tables.get("marketing_media").primaryKey = ["wrong"];
  await assert.rejects(migrate(session,yql,options),/Unexpected table structure/);
});
