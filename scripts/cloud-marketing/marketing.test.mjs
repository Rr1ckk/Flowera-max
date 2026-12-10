import assert from "node:assert/strict";
import {test} from "node:test";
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
  const approval = row => queue().approve(db.owner,row.id,row.digest);
  return {db, queue, draft, approval, due:() => {now += 15*60_000}, changePrice:() => {price++}};
}

test("draft, preview, approval and cancellation survive independent invocations", async () => {
  const f = fixture();
  const row = await f.draft();
  assert.equal((await f.queue().preview(row.id)).toString(),"image");
  assert.equal((await f.queue().list())[0].status,"draft");
  await assert.rejects(f.queue().approve(f.db.owner,row.id,"wrong"), {code:409});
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
    body:JSON.stringify({digest:row.digest, role:"owner"})};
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
