"use strict";
const sdk = require("ydb-sdk");

exports.handler = async (event, context) => {
  const {parseTick} = await import("./notice-clock.mjs");
  const env = process.env;
  const tick = parseTick(event,env.FLOWERA_NOTICE_CLOCK);
  const expected = tick?.job === "max" ? env.MAX_TRIGGER_ID : env.CATALOG_TRIGGER_ID;
  if (!tick || !expected || env.MAX_TRIGGER_ID === env.CATALOG_TRIGGER_ID ||
      event.messages[0].details.trigger_id !== expected ||
      !env.TIMER_FOLDER_ID || event.messages[0].event_metadata.folder_id !== env.TIMER_FOLDER_ID ||
      !context?.token?.access_token || env.FLOWERA_ORDER_CONTROL_OWNER_PIN ||
      env.FLOWERA_ORDER_CATALOG_URL || env.FLOWERA_ORDER_MANAGER_ID) {
    return {statusCode:403,body:"Denied"};
  }
  let driver;
  try {
    if (env.YDB_ENDPOINT || env.NOTICE_YDB_ENDPOINT !== "grpcs://ydb.serverless.yandexcloud.net:2135" ||
        !/^\/ru-central1\/[a-z0-9]+\/[a-z0-9]+$/.test(env.NOTICE_YDB_DATABASE) ||
        !/^https:\/\/[a-z0-9-]+\.apigw\.yandexcloud\.net$/.test(env.CABINET_ORIGIN)) {
      throw Error("Configuration");
    }
    const {processTick} = await import("./notice-worker.mjs");
    driver = new sdk.Driver({endpoint:env.NOTICE_YDB_ENDPOINT,database:env.NOTICE_YDB_DATABASE,
      authService:new sdk.TokenAuthService(context.token.access_token)});
    if (!await driver.ready(8000)) throw Error("Unavailable");
    const state = await processTick(tick,driver,sdk,env);
    return {statusCode:state === "failed" ? 503 : 200,body:state};
  } catch {
    return {statusCode:503,body:"Unavailable"};
  } finally {
    if (driver) await driver.destroy().catch(()=>{});
  }
};
