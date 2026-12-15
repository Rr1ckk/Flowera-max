import {workerOrders,workerCatalog} from "./notice-queues.mjs";
import {parseTick, executeTick, clockStore} from "./notice-clock.mjs";
import {createYdbOrders} from "./ydb-orders.mjs";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";

function check(value) {
  if (!value) throw Error("Clock invariant failed");
}
const now = Date.parse("2026-01-01T10:01:00Z");
const event = {messages:[{event_metadata:{
  event_type:"yandex.cloud.events.serverless.triggers.TimerMessage",
  created_at:new Date(now).toISOString(), event_id:"synthetic"
},details:{payload:"catalog"}}]};
const parse = input => parseTick(input, "approved", now);
check(!parseTick(event, undefined, now));
check(!parse({...event,version:"2.0"}));
check(!parse({...event,rawPath:"/"}));
check(!parse({messages:event.messages.concat(event.messages)}));
check(!parseTick(event,"approved",now+300000));
const catalog = parse(event);
check(catalog.job === "catalog" && catalog.slot === now-60000);
event.messages[0].details.payload = "other";
check(!parse(event));
event.messages[0].details.payload = "max";
const tick = parse(event);
check(tick.job === "max" && tick.slot === now-60000);

let slot = 0, busy = false, calls = 0, success = null;
const db = {
  start(t) {
    if (busy || t.slot <= slot) return false;
    busy = true;
    slot = t.slot;
    return true;
  },
  finish(t, ok) {
    check(slot === t.slot);
    busy = false;
    if (ok) success = slot;
  }
};
const work = async () => { calls++; return true; };
const result = await Promise.all([executeTick(tick,db,work),executeTick(tick,db,work)]);
check(result.join() === "ok,skipped" && calls === 1);
check(await executeTick(tick,db,work) === "skipped");
const next = {...tick,slot:tick.slot+300000};
check(await executeTick(next,db,async()=>{throw Error("private")}) === "failed");
check(success === tick.slot && !busy);
check(await executeTick(tick,db,work) === "skipped");

let query;
const run = async sql => {query = sql; return [];};
const clock = clockStore(run);
check(!await clock.start(tick) && query.includes("busy_until <="));
await clock.finish(tick,false);
check(!query.includes("last_success") && query.includes("last_slot=$slot"));
await clock.finish(tick,true);
check(query.includes("last_success=CurrentUtcTimestamp()"));
for (const bounded of [true,false]) {
  const orders = bounded ? workerOrders(run) : createYdbOrders(run);
  const queue = bounded ? workerCatalog(run) : createCatalogNoticeQueue(run);
  for (const claim of [()=>orders.claim(),()=>queue.claim("123")]) {
    await claim();
    check(query.includes("retry_count") === bounded);
    check(query.includes("<5ul") === bounded);
    check(query.includes(">=4ul") === bounded);
    check(query.includes("2099-01-01") === bounded);
    check(query.includes("PT2M"));
  }
}
