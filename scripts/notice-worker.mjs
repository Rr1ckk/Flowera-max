import {workerOrders,workerCatalog} from "./notice-queues.mjs";
import {processCatalogNotices} from "./catalog-notices-core.mjs";
import {clockStore,executeTick} from "./notice-clock.mjs";
import {catalogOwners} from "./catalog-notices-runtime.mjs";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createMaxSender} from "./max-order-inbox.mjs";

export function processTick(tick,driver,sdk,env,fetchImpl=fetch) {
  const run = createOrderQuery(driver,sdk);
  const makeSender = token=>createMaxSender({token,fetchImpl});
  return executeTick(tick,clockStore(run),async()=>{
    const owners = catalogOwners(env);
    if (tick.job === "catalog") {
      const enabledSince = env.FLOWERA_CATALOG_NOTICES_ENABLED_SINCE;
      if (!Number.isFinite(Date.parse(enabledSince)) || Date.parse(enabledSince)>Date.now()) return false;
      for (const owner of owners) {
        const [control] = await run(`DECLARE $recipient AS Utf8;
          SELECT delivered FROM flowera_catalog_notices
          WHERE notice_id='catalog-control-v1'u AND recipient=$recipient;`,{recipient:String(owner)});
        if (control?.delivered !== true) return false;
      }
      const response = await fetchImpl("https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json",
        {cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4000)});
      if (!response.ok) return false;
      const result = await processCatalogNotices({catalog:await response.json(),owners,enabledSince,
        queue:workerCatalog(run),send:makeSender(env.FLOWERA_BOT_TOKEN)});
      return !result.failed;
    }
    if (tick.job !== "max") return false;
    const florists = Object.create(null);
    for (const pair of (env.FLOWERA_ORDER_FLORIST_IDS || "").split(",").filter(Boolean)) {
      const [key,id,...rest] = pair.trim().split(":");
      if (rest.length || !/^[A-Za-z0-9_-]{1,80}$/.test(key) ||
          !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || key in florists) return false;
      florists[key] = Number(id);
    }
    const staff = createYdbStaff({run,attempt:async()=>false});
    const orders = createCloudOrders({
      store:workerOrders(run),staff,cabinetOrigin:env.CABINET_ORIGIN,
      notifications:{owners,florists,send:makeSender(env.FLOWERA_BOT_TOKEN),
        forFlorist:id=>staff.floristRecipient(id)}
    });
    for (let count=0;count<2;count++) if (!await orders.deliver()) break;
    return true;
  });
}
