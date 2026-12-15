import {parseTick, clockStore, executeTick} from "./notice-clock.mjs";
import {createRequire} from "node:module";
import {createHash} from "node:crypto";
import {homeResponse, useLegacyOverview} from "./cloud-cabinet-ui.mjs";
import {founderSetup, founderSetupPath} from "./cloud-founder-setup.mjs";
import {staffPage} from "./cloud-staff-page.mjs";
import {createFinancePage} from "./finance-page.mjs";
import {createYdbFinance} from "./ydb-finance.mjs";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createOrderQuery, createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createMaxSender, MaxDeliveryError} from "./max-order-inbox.mjs";
import {isCatalogNoticeAction, catalogNoticeAction} from "./catalog-notices-runtime.mjs";

const require = createRequire(import.meta.url);
const staffPath = "/cabinet/staff";
const financePath = "/cabinet/finance";
const hashToken = value => value && createHash("sha256").update(value).digest("hex");
function bodyFor(event) {
  if (typeof event.body !== "string" || event.body.length > 22000) return null;
  const bytes = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
  if (bytes.length > 16384) return null;
  return bytes.toString("utf8");
}
function cabinetLinks(actor) {
  if (actor?.role === "florist") return '<p><a href="/cabinet/orders">Мои заказы</a></p>';
  return '<p><a href="/cabinet/orders">Заказы</a> · <a href="/cabinet/finance">Финансы</a>'+
    (actor?.role === "owner" ? ' · <a href="/cabinet/staff">Сотрудники</a>' : '')+'</p>';
}
async function loadCatalog() {
  const url = process.env.FLOWERA_ORDER_CATALOG_URL ||
    "https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json";
  const response = await fetch(url, {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(4000)});
  if (!response.ok) throw Error("Order catalog unavailable");
  const catalog = await response.json();
  if (!Array.isArray(catalog?.products)) throw Error("Invalid order catalog");
  return catalog;
}
let nextAlerts = 0;

export async function routeOrders({noticeWorker=false, event, driver, baseStore, origin, tokenOf, route, reply, redirect, cookie}) {
  const sdk = require("ydb-sdk");
  const run = createOrderQuery(driver, sdk);
  const tick = noticeWorker && parseTick(event, process.env.FLOWERA_NOTICE_CLOCK);
  if (noticeWorker && (!tick || process.env.FLOWERA_ORDER_CONTROL_OWNER_PIN ||
      process.env.FLOWERA_ORDER_CATALOG_URL)) return reply(403, "Denied");
  const invoke = async work => {
    try {
      const state = await executeTick(tick, clockStore(run), work);
      return reply(state === "failed" ? 503 : 200, state);
    } catch { return reply(503, "Unavailable"); }
  };
  if (tick?.job === "catalog") return invoke(async () => {
    const result = await catalogNoticeAction({
      event:{action:"flowera-catalog-notices-run"}, env:process.env, run,
      makeSender:token=>createMaxSender({token}), bounded:true
    });
    return result.status === 200;
  });
  if (isCatalogNoticeAction(event)) {
    const result = await catalogNoticeAction({event,env:process.env,run,makeSender:token=>createMaxSender({token})});
    return reply(result.status,result.body);
  }
  const store = createYdbOrders(run, {madeToOrder:true, bounded:noticeWorker});
  const staff = createYdbStaff({run, attempt: () => baseStore.attempt()});
  const token = process.env.FLOWERA_BOT_TOKEN;
  const maxId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
  const owners = (process.env.FLOWERA_ORDER_OWNER_IDS || "").split(",").map(value => value.trim()).filter(maxId).map(Number);
  const legacyManager = process.env.FLOWERA_ORDER_MANAGER_ID;
  if (maxId(legacyManager)) owners.push(Number(legacyManager));
  const ownerPin = process.env.FLOWERA_ORDER_CONTROL_OWNER_PIN;
  if (ownerPin && event.rawPath === "/api/orders") {
    const [salt, expected] = ownerPin.split(":");
    const actual = createHash("sha256").update(salt + ":" + [...new Set(owners)].map(String).sort().join(",")).digest("hex");
    const method = event.requestContext?.http?.method;
    const probe = Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === "x-flowera-control-probe")?.[1];
    if (method === "OPTIONS" && probe === salt) {
      return actual === expected ? reply(200, "Verified control recipients.") :
        reply(409, "Control recipients differ from Lockbox.");
    }
    if (method === "POST" && actual !== expected) return reply(503, "Control notification recipients do not match.");
  }
  const florists = Object.create(null);
  for (const mapping of (process.env.FLOWERA_ORDER_FLORIST_IDS || "").split(",")) {
    const [account, recipient] = mapping.trim().split(":");
    if (/^[A-Za-z0-9_-]{1,80}$/.test(account) && maxId(recipient)) florists[account] = Number(recipient);
  }
  const notifications = token ? {owners, florists, send:createMaxSender({token}),
    forFlorist:id => staff.floristRecipient(id)} : null;
  const rateSecret = process.env.FLOWERA_ORDER_RATE_SECRET;
  const orders = createCloudOrders({
    store, staff, loadCatalog, cabinetOrigin:origin,
    storefrontOrigin:process.env.FLOWERA_STOREFRONT_ORIGIN || "https://rr1ckk.github.io", tokenOf, notifications,
    rateSecret:rateSecret?.length >= 32 ? rateSecret : null
  });

  if (noticeWorker) return invoke(async () => {
    if (!token || new Set(owners).size < 2) return false;
    for (let count = 0; count < 2; count++) {
      if (!await orders.deliver()) break;
    }
    return true;
  });
  const timer = !event.version && event.messages?.some(message =>
    message.event_metadata?.event_type === "yandex.cloud.events.serverless.triggers.TimerMessage");
  if (timer) {
    // Concurrent triggers share the database lease. Limit each invocation's work.
    for (let count = 0; count < 2; count++) {
      try {if (!await orders.deliver()) break} catch {
        if (Date.now() >= nextAlerts) {
          console.error("Flowera order notification failed; pending order remains in YDB.");
          nextAlerts = Date.now() + 60000;
        }
      }
    }
    return reply(200, "OK");
  }
  if (!event.version && event.action === "flowera-provision-founder") {
    const recipient = String(event.recipient ?? "");
    const [salt, digest] = (process.env.FLOWERA_FOUNDER_RECIPIENT_PIN ?? "").split(":");
    const hash = createHash("sha256").update(salt + ":" + recipient).digest("hex");
    if (!notifications?.send || !/^[1-9][0-9]{0,15}$/.test(recipient) || digest !== hash ||
        !owners.includes(Number(recipient))) return reply(403, "Founder invitation is not allowed.");
    try {
      await staff.provisionFounder(invite => notifications.send(Number(recipient),
        "Анна, настройте личный пароль для кабинета Flowera. Ссылка действует один день. Не пересылайте её.\n"+
        origin + founderSetupPath + "#" + invite));
      return reply(200, "Founder invitation accepted by MAX.");
    } catch(error) {
      if (error.code === "CONFLICT") return reply(409, "FOUNDER_ALREADY_PRESENT");
      if (/^FOUNDER_DB_(?:[0-9]{6}|UNKNOWN)$/.test(error.code ?? "")) return reply(503, error.code);
      if (error instanceof MaxDeliveryError) return reply(503, "FOUNDER_MAX_" + (error.status ?? 0) + "_" + error.code);
      return reply(503, "FOUNDER_INVITATION_UNCONFIRMED");
    }
  }
  if (event.version !== "2.0") return route(event, baseStore, origin);
  const handled = await orders.route(event);
  if (handled) return handled;

  const method = event.requestContext?.http?.method;
  const path = event.rawPath;
  const incoming = Object.fromEntries(Object.entries(event.headers ?? {}).map(([key,value]) => [key.toLowerCase(),value]));
  if (path === founderSetupPath) {
    const founderSalt = process.env.FLOWERA_FOUNDER_RECIPIENT_PIN?.split(":")[0];
    if (method === "GET" && founderSalt && incoming["x-flowera-founder-probe"] === founderSalt) {
      return reply(200, "Protected founder package verified.");
    }
    return founderSetup({method,incoming,origin,staff,body:method === "POST" ? bodyFor(event) : null});
  }
  if (path === financePath || path === staffPath) {
    const session = hashToken(tokenOf(event));
    const actor = session && await staff.session(session);
    const body = method === "POST" ? bodyFor(event) : null;
    if (path === staffPath) return staffPage({method,incoming,origin,actor,session,staff,body,owners});
    if (actor?.role !== "owner" && actor?.role !== "manager") return reply(actor ? 403 : 401, "Доступ к финансам закрыт.");
    if (method !== "GET" && method !== "POST") return reply(405, "Метод не поддерживается.");
    if (method === "POST" && body === null) return reply(400, "Проверьте поля.");
    const url = new URL(financePath, origin);
    if (typeof event.rawQueryString === "string" && event.rawQueryString.length <= 2048) {
      url.search = event.rawQueryString;
    }
    const finance = createYdbFinance({run:createOrderQuery(driver, sdk, {allResults:true})});
    const response = await createFinancePage({store:finance,origin,role:actor.role})(new Request(url,{
      method, headers:{
        ...(typeof incoming.origin === "string" ? {origin:incoming.origin} : {}),
        ...(typeof incoming["content-type"] === "string" ? {"content-type":incoming["content-type"]} : {})
      },
      ...(method === "POST" ? {body} : {})
    }), session);
    return {statusCode:response.status, headers:Object.fromEntries(response.headers), body:await response.text()};
  }
  if (method === "POST" && event.rawPath === "/cabinet/login") {
    const request = Object.fromEntries(Object.entries(event.headers ?? {}).map(([key,value]) => [key.toLowerCase(),value]));
    if (request.origin !== origin || request["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded" ||
        typeof event.body !== "string" || event.body.length > 8192) return route(event, baseStore, origin);
    const form = new URLSearchParams(event.isBase64Encoded ? Buffer.from(event.body,"base64").toString("utf8") : event.body);
    if (form.getAll("login").length !== 1 || form.getAll("password").length !== 1 ||
        form.get("login").trim().toLowerCase() === "owner") return route(event, baseStore, origin);
    try {
      const session = await staff.login(form.get("login"), form.get("password"));
      const response = redirect(cookie(session.token, 28800));
      response.headers.Location = "/cabinet";
      return response;
    } catch (error) {
      const status = {UNAUTHORIZED:401, RATE_LIMIT:429}[error.code] ?? 503;
      return reply(status, 'Не удалось войти. <a href="/cabinet">Вернуться ко входу</a>');
    }
  }
  if (method === "GET" && path === "/cabinet") {
    const session = hashToken(tokenOf(event));
    const actor = session && await staff.session(session);
    const links = cabinetLinks(actor);
    // Both owners use the mobile home; preserve the original primary-owner
    // overview and its existing query-driven marketing controls.
    if (actor && !useLegacyOverview(actor, event.rawQueryString)) return homeResponse(actor);
    const response = await route(event, baseStore, origin);
    if (actor?.id === "owner" && response.statusCode === 200 && response.body.includes('action="/cabinet/logout"')) {
      response.body = response.body.replace(/<section class="modules">[\s\S]*?<\/section>/, '<p><a href="/cabinet">← В рабочий кабинет</a></p>').replace(/<form[^>]+action="\/cabinet\/logout"/, match => links+match);
    }
    return response;
  }
  return route(event, baseStore, origin);
}
