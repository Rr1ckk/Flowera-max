import {clockStore,executeTick} from "./notice-clock.mjs";
import {catalogNoticeAction,catalogOwners} from "./catalog-notices-runtime.mjs";
import {createOrderQuery,createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createMaxSender} from "./max-order-inbox.mjs";

export function processTick(tick,driver,sdk,env,fetchImpl=fetch) {
  const run = createOrderQuery(driver,sdk);
  const makeSender = token=>createMaxSender({token,fetchImpl});
  return executeTick(tick,clockStore(run),async()=>{
    if (tick.job === "catalog") {
      const result = await catalogNoticeAction({event:{action:"flowera-catalog-notices-run"},
        env,run,makeSender,bounded:true,fetcher:fetchImpl});
      return result.status === 200;
    }
    if (tick.job !== "max") return false;
    const owners = catalogOwners(env);
    const florists = Object.create(null);
    for (const pair of (env.FLOWERA_ORDER_FLORIST_IDS || "").split(",").filter(Boolean)) {
      const [key,id,...rest] = pair.trim().split(":");
      if (rest.length || !/^[A-Za-z0-9_-]{1,80}$/.test(key) ||
          !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) || key in florists) return false;
      florists[key] = Number(id);
    }
    const staff = createYdbStaff({run,attempt:async()=>false});
    const orders = createCloudOrders({
      store:createYdbOrders(run,{bounded:true}),staff,cabinetOrigin:env.CABINET_ORIGIN,
      notifications:{owners,florists,send:makeSender(env.FLOWERA_BOT_TOKEN),
        forFlorist:id=>staff.floristRecipient(id)}
    });
    for (let count=0;count<2;count++) if (!await orders.deliver()) break;
    return true;
  });
}
