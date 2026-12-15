// Separate from the observation-only handler. The build pins the isolated target.
// Authentication is enforced by private function IAM, not by the event payload.
import {createFallbackRuntime} from "./flowwow-fallback-runtime.mjs";

const id = value => typeof value === "string" && /^[a-z0-9]{20}$/.test(value);
const denied = () => ({action:"alert", reason:"timer-denied"});

export function acceptsTimer(event, target, now) {
  if (!target || ![target.folder,target.database,target.trigger].every(id) ||
      target.folder === "b1gjt1k44vium5o01gkh" ||
      !Array.isArray(event?.messages) || event.messages.length !== 1 ||
      Object.keys(event).length !== 1) return false;
  const {event_metadata:meta, details} = event.messages[0] ?? {};
  const time = typeof meta?.created_at === "string" ? Date.parse(meta.created_at) : NaN;
  return meta?.event_type === "yandex.cloud.events.serverless.triggers.TimerMessage" &&
    typeof meta.event_id === "string" && !!meta.event_id.trim() &&
    meta.folder_id === target.folder && details?.trigger_id === target.trigger &&
    details.payload === "flowwow" && Number.isFinite(time) &&
    time <= now + 30000 && now - time < 300000;
}

export async function openSession({target,token,sdk,query}) {
  if (process.env.YDB_ENDPOINT || !token) throw Error("Invalid journal configuration");
  const driver = new sdk.Driver({
    endpoint:"grpcs://ydb.serverless.yandexcloud.net:2135",
    database:"/ru-central1/"+target.folder+"/"+target.database,
    authService:new sdk.TokenAuthService(token)
  });
  const close = () => driver.destroy();
  try {
    if (!await driver.ready(8000)) throw Error("Unavailable");
    return {run:query(driver,sdk),close};
  } catch {
    await close();
    throw Error("Journal unavailable");
  }
}

export function privateHandler({target,sdk,query,env=process.env,now=Date.now,fetchImpl=fetch}) {
  return async (event,context) => {
    const token = context?.token?.access_token;
    if (env.FLOWWOW_FALLBACK_MODE !== "active" || env.YDB_ENDPOINT ||
        !acceptsTimer(event,target,now()) || typeof token !== "string" || !token ||
        !env.FALLBACK_APP_PEM || Object.keys(env).some(k=>k.startsWith("FLOWERA_"))) return denied();
    try {
      const run = createFallbackRuntime({
        mode:"active",now,fetchImpl,
        appId:target.appId,installationId:target.installationId,
        readPrivateKey:async()=>env.FALLBACK_APP_PEM,
        openJournal:()=>openSession({target,token,sdk,query})
      });
      return await run();
    } catch {
      return {action:"alert",reason:"runtime-unavailable"};
    }
  };
}
