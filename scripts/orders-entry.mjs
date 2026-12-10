import {createRequire} from "node:module";
import {createCloudOrders} from "./cloud-orders.mjs";
import {createOrderQuery, createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createMaxSender} from "./max-order-inbox.mjs";

const require = createRequire(import.meta.url);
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

export async function routeOrders({event, driver, baseStore, origin, tokenOf, route, reply, redirect, cookie}) {
  const run = createOrderQuery(driver, require("ydb-sdk"));
  const store = createYdbOrders(run);
  const staff = createYdbStaff({run, attempt: () => baseStore.attempt()});
  const token = process.env.FLOWERA_BOT_TOKEN;
  const employee = Number(process.env.FLOWERA_ORDER_MANAGER_ID);
  const notify = token && Number.isSafeInteger(employee) && employee > 0 ? text => createMaxSender({token})(employee, text) : null;
  const orders = createCloudOrders({
    store, staff, loadCatalog, cabinetOrigin:origin,
    storefrontOrigin:process.env.FLOWERA_STOREFRONT_ORIGIN || "https://rr1ckk.github.io", tokenOf, notify
  });

  const timer = !event.version && event.messages?.some(message =>
    message.event_metadata?.event_type === "yandex.cloud.events.serverless.triggers.TimerMessage");
  if (timer) {
    // Concurrent triggers share the database lease. Limit each invocation's work.
    for (let count = 0; count < 5; count++) {
      try {if (!await orders.deliver()) break} catch {
        if (Date.now() >= nextAlerts) {
          console.error("Flowera order notification failed; pending order remains in YDB.");
          nextAlerts = Date.now() + 60000;
        }
      }
    }
    return reply(200, "OK");
  }
  if (event.version !== "2.0") return route(event, baseStore, origin);
  const handled = await orders.route(event);
  if (handled) return handled;

  const method = event.requestContext?.http?.method;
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
      response.headers.Location = "/cabinet/orders";
      return response;
    } catch (error) {
      const status = {UNAUTHORIZED:401, RATE_LIMIT:429}[error.code] ?? 503;
      return reply(status, 'Не удалось войти. <a href="/cabinet">Вернуться ко входу</a>');
    }
  }
  const response = await route(event, baseStore, origin);
  if (method === "GET" && event.rawPath === "/cabinet" && response.statusCode === 200 &&
      response.body.includes('action="/cabinet/logout"')) {
    response.body = response.body.replace(/<form[^>]+action="\/cabinet\/logout"/,
      '<p><a href="/cabinet/orders">Заказы Flowera</a></p>$&');
  }
  return response;
}
