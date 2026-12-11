import {MaxDeliveryError} from "./max-order-inbox.mjs";
import {createHmac, randomBytes} from "node:crypto";
import {isIP} from "node:net";
import {createOrderService, digestOrder, orderKey} from "./order-service.mjs";

const headers = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};
const reply = (statusCode, body, extra = {}) => ({statusCode, headers: {...headers, ...extra}, body, isBase64Encoded: false});
const json = (status, value, cors = {}) => reply(status, JSON.stringify(value), {"Content-Type": "application/json; charset=utf-8", ...cors});
const html = (status, body) => reply(status, body, {"Content-Type": "text/html; charset=utf-8"});
const escape = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"})[char]);
const money = value => new Intl.NumberFormat("ru-RU", {style:"currency", currency:"RUB"}).format(Number(value) / 100);
const statuses = {received:"Принят", confirmed:"Подтверждён", ready:"Готов", courier:"Курьер в пути", delivered:"Доставлен", completed:"Доставлен", cancelled:"Отменён"};
const transitions = {received:["confirmed", "cancelled"], confirmed:["ready", "cancelled"], ready:["courier", "delivered", "cancelled"], courier:["delivered", "cancelled"]};
const actions = {confirmed:"Подтвердить", cancelled:"Отменить", ready:"Отметить готовность", courier:"Передать курьеру", delivered:"Завершить выдачу или доставку"};

function orderPage(rows, florists, actor, duty, stock, nonce) {
  const {role, id} = actor;
  const shiftForm = (employee, action, label) => `<form method="post" action="/cabinet/orders">
    <input type="hidden" name="employee" value="${escape(employee)}">
    <input type="hidden" name="shift" value="${escape(action === "close" ? duty.shift_id : "")}">
    <button name="duty" value="${action}">${label}</button></form>`;
  const shiftControls = duty ? (role !== "florist" || duty.employee_id === id
    ? shiftForm(duty.employee_id, "close", "Завершить дежурство") : "<p>Сейчас дежурит другой флорист.</p>")
    : (role === "florist" ? shiftForm(id, "open", "Начать дежурство")
      : florists.map(employee => shiftForm(employee.id, "open", "Назначить дежурным: " + escape(employee.name))).join(""));
  const stockOptions = useSnapshot => stock.map(item => {
    const debt = Number(item.flowwow_debt ?? 0);
    const value = useSnapshot ? [item.product_id,item.available,debt].join(":") : item.product_id;
    return `<option value="${escape(value)}">${escape(item.product_id)} · в наличии ${Number(item.available)}${debt ? " · недостача " + debt : ""}</option>`;
  }).join("");
  const stockControls = role === "florist" ? "" : `<details><summary>Продажи Flowwow и остатки</summary>
    <form method="post" action="/cabinet/orders">
      <label>Номер заказа Flowwow <input name="sale" required maxlength="80"></label>
      <label>Позиция <select name="product" required>${stockOptions(false)}</select></label>
      <label>Количество <input name="quantity" type="number" min="1" max="99" value="1" required></label>
      <button>Учесть продажу</button>
    </form>
    <form method="post" action="/cabinet/orders">
      <label>Позиция <select name="reconcile" required>${stockOptions(true)}</select></label>
      <label>Свободный остаток после сверки с Flowwow и вычета открытых резервов
        <input name="available" type="number" min="0" max="9999" required></label>
      <button>Сохранить остаток</button>
    </form></details>`;
  const newIds = rows.filter(row => row.status === "received" && orderKey.test(row.order_id)).map(row => row.order_id);
  const isFlorist = role === "florist";
  const cards = rows.map(row => {
    const {contact, items} = JSON.parse(row.details);
    const buttons = (transitions[row.status] ?? []).filter(next => (!isFlorist || ["confirmed", "ready"].includes(next))
      && (row.status !== "ready" || next === "cancelled" || (contact.method === "Самовывоз" ? next === "delivered" : next === "courier"))).map(next => `
      <button name="to" value="${next}">${actions[next]}</button>`).join("");
    const assignment = !isFlorist && row.status === "received" && florists.length ? `
      <form method="post" action="/cabinet/orders">
        <input type="hidden" name="id" value="${escape(row.order_id)}">
        <label>Флорист <select name="florist" required><option value="">Выберите сотрудника</option>
          ${florists.map(person => `<option value="${escape(person.id)}" ${person.id === row.assigned_florist_id ? "selected" : ""}>${escape(person.name)}</option>`).join("")}
        </select></label><button>Назначить</button>
      </form>` : "";
    const fields = [
      ["Телефон", contact.phone], ["Имя", contact.customer], ["Получение", contact.method],
      ["Адрес", contact.address], ["Получатель", contact.recipient], ["Телефон получателя", contact.recipientphone],
      ["Пожелания по времени", [contact.date, contact.time].filter(Boolean).join(" ")],
      ["Комментарий", contact.comment], ["Сюрприз", contact.surprise ? "Да" : ""], ["Открытка", contact.postcard ? "Да" : ""]
    ];
    return `<article><h2>FL-${escape(row.order_id.toUpperCase())}</h2>
      <p>${escape(statuses[row.status])}${isFlorist ? "" : " · " + escape(money(row.total))}${isFlorist || row.notified ? "" : " · Уведомление ожидает отправки"}</p>
      <ul>${items.map(item => `<li>${escape(item.name)} × ${item.quantity}${isFlorist ? "" : " · " + escape(money(item.price * item.quantity))}</li>`).join("")}</ul>
      <dl>${fields.filter(([label,value]) => value && (!isFlorist || label === "Пожелания по времени")).map(([label,value]) => `<dt>${label}</dt><dd>${escape(value)}</dd>`).join("")}</dl>
      <p>${row.status === "received" ? "Оплата после подтверждения." : row.status === "confirmed" && !isFlorist ? "Свяжитесь с покупателем и согласуйте оплату." : ""}</p>
      ${assignment}
      ${buttons ? `<form method="post" action="/cabinet/orders">
        <input type="hidden" name="id" value="${escape(row.order_id)}">
        <input type="hidden" name="from" value="${escape(row.status)}">${buttons}</form>` : ""}</article>`;
  }).join("");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Заказы Flowera</title><style>
body{margin:0;padding:20px;background:#EFE8D8;color:#253326;font:16px system-ui,sans-serif}main{max-width:640px;margin:auto}
article{margin:14px 0;padding:16px;background:#FFFCF6;border:1px solid #D8D0C1;border-radius:16px;overflow-wrap:anywhere}
h2{font-size:1rem}dd{margin:0 0 8px;white-space:pre-wrap}dt{font-weight:700}button{background:#42694d;color:white;border:0;border-radius:10px;margin:4px;padding:10px;font:inherit}a{color:inherit}
</style></head><body><main><h1>Заказы Flowera</h1><form action="/cabinet/logout" method="post"><button>Выйти</button></form>
<section><h2>Дежурство</h2>${duty ? "<p>Смена открыта.</p>" : ""}${shiftControls}</section>
<button id="browser-notices" type="button" hidden>Включить оповещения браузера</button>
<p id="browser-notice-status" role="status"></p>
${stockControls}
${cards || "<p>Заказов пока нет.</p>"}</main>
<script nonce="${nonce}">
 const enable = document.getElementById("browser-notices");
 const status = document.getElementById("browser-notice-status");
 const ids = ${JSON.stringify(newIds)};
 const storageKey = "flowera-seen-orders";
 function alertNewOrders() {
   if (Notification.permission !== "granted") return;
   let previous;
   try {previous = new Set(JSON.parse(sessionStorage.getItem(storageKey) || "[]"));} catch {previous = new Set()}
   const count = ids.filter(id => !previous.has(id)).length;
   if (count) {
     try {new Notification("Flowera · новых заказов: " + count, {tag:"flowera-orders"});}
     catch {status.textContent = "Новые заказы: " + count;}
   }
   try {sessionStorage.setItem(storageKey, JSON.stringify(ids));} catch {}
 }
 if ("Notification" in window) {
   enable.hidden = Notification.permission !== "default";
   enable.onclick = async () => {
     await Notification.requestPermission();
     enable.hidden = true;
     if (Notification.permission === "granted") alertNewOrders();
     else status.textContent = "Заказы обновляются в открытой вкладке кабинета.";
   };
   alertNewOrders();
 }
 document.title = (ids.length ? "(" + ids.length + ") " : "") + document.title;
 setInterval(() => {
   const active = document.activeElement;
   if (!active?.matches("input,select,textarea")) location.reload();
 }, 30000);
</script></body></html>`;
}

function readBody(event, limit) {
  if (typeof event.body !== "string" || event.body.length > limit * 2) return null;
  const body = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  return Buffer.byteLength(body) <= limit ? body : null;
}

export function createCloudOrders({store, staff, catalog, loadCatalog, cabinetOrigin, storefrontOrigin, tokenOf, notifications, rateSecret}) {
  const submit = createOrderService({catalog, loadCatalog, store});
  async function deliver() {
    if (!notifications?.send) return false;
    const pending = await store.claim();
    if (!pending) return false;
    const done = new Set((await store.noticeReceipts(pending.id)).map(row => row.recipient));
    const configuredFlorist = pending.employee && await notifications.forFlorist?.(pending.employee);
    const destinations = [...new Set([...notifications.owners,
      configuredFlorist ?? notifications.florists[pending.employee]].filter(Boolean))];
    if (!destinations.length) {
      console.warn("MAX notification failed: HTTP unavailable; code NO_RECIPIENTS");
      throw Error("Pending delivery");
    }
    const message = "Новый заказ Flowera FL-" + pending.id.toUpperCase() + "\n" + cabinetOrigin + "/cabinet/orders";
    const delivery = await Promise.allSettled(destinations.filter(id => !done.has(String(id))).map(async id => {
      await notifications.send(id, message);
      await store.recordNotice({id:pending.id, recipient:String(id)});
    }));
    const failures = delivery.filter(result => result.status === "rejected");
    for (const {reason} of failures) {
      if (reason instanceof MaxDeliveryError) {
        console.warn("MAX notification failed: HTTP " + (reason.status ?? "unavailable") + "; code " + reason.code);
      }
    }
    if (failures.length) throw Error("Pending delivery");
    await store.markNotified(pending);
    return true;
  }

  async function route(event) {
    const path = event.rawPath;
    const method = event.requestContext?.http?.method;
    const incoming = Object.fromEntries(Object.entries(event.headers ?? {}).map(([key,value]) => [key.toLowerCase(), value]));
    if (path === "/api/orders") {
      if (incoming.origin !== storefrontOrigin) return json(403, {error:"FORBIDDEN"});
      const cors = {"Access-Control-Allow-Origin":storefrontOrigin, Vary:"Origin"};
      if (method === "OPTIONS") return reply(204, "", {...cors, "Access-Control-Allow-Methods":"POST", "Access-Control-Allow-Headers":"Content-Type"});
      if (method !== "POST") return json(405, {error:"METHOD_NOT_ALLOWED"}, cors);
      if (incoming["content-type"]?.split(";")[0].trim() !== "application/json") return json(400, {error:"BAD_REQUEST"}, cors);
      const body = readBody(event, 16384);
      if (body === null) return json(400, {error:"BAD_REQUEST"}, cors);
      let input;
      try {input = JSON.parse(body)} catch {return json(400, {error:"BAD_REQUEST"}, cors)}
      try {
        const client = event.requestContext?.http?.sourceIp;
        if (!rateSecret || typeof client !== "string" || !isIP(client)) return json(503, {error:"UNAVAILABLE"}, cors);
        const window = Math.floor(Date.now() / 600000);
        const source = createHmac("sha256", rateSecret).update(window + ":" + client.toLowerCase()).digest("hex");
        if (!await store.limit({source, global:"global:" + window})) {
          return json(429, {error:"RATE_LIMIT"}, {...cors, "Retry-After":String(600 - Math.floor(Date.now() / 1000) % 600)});
        }
        const receipt = await submit(input);
        // The committed outbox remains available to the retry worker if MAX is down.
        try {await deliver()} catch {}
        return json(200, receipt, cors);
      } catch (error) {
        const conflicts = ["KEY_CONFLICT", "PRICE_CHANGED", "OUT_OF_STOCK", "UNAVAILABLE_PRODUCT"];
        if (conflicts.includes(error.code)) return json(409, {error:error.code}, cors);
        return error.code === "BAD_REQUEST" ? json(400, {error:error.code}, cors) : json(503, {error:"UNAVAILABLE"}, cors);
      }
    }
    if (path !== "/cabinet/orders") return null;
    if (method !== "GET" && method !== "POST") return html(405, "Метод не поддерживается.");
    if (method === "POST" && incoming.origin !== cabinetOrigin) return html(403, "Доступ закрыт.");
    const token = tokenOf(event);
    const session = token && digestOrder(token);
    const actor = session && await staff.session(session);
    if (!actor) return reply(303, "", {Location:"/cabinet"});
    if (method === "GET") {
      const [rows, florists, duty, stock] = await Promise.all([
        store.list(session), actor.role === "florist" ? [] : store.florists(session), store.duty(session),
        actor.role === "florist" ? [] : store.stock(session)
      ]);
      const nonce = randomBytes(18).toString("base64");
      return reply(200, orderPage(rows, florists, actor, duty, stock, nonce), {
        "Content-Type":"text/html; charset=utf-8",
        "Content-Security-Policy":headers["Content-Security-Policy"] + "; script-src 'nonce-" + nonce + "'"
      });
    }
    const body = readBody(event, 4096);
    if (body === null || incoming["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return html(400, "Проверьте данные.");
    const form = new URLSearchParams(body);
    if (form.has("duty")) {
      const action = form.get("duty"), employee = form.get("employee"), shift = form.get("shift");
      if (!["open","close"].includes(action) || !/^[A-Za-z0-9_-]{1,80}$/.test(employee ?? "") ||
          (action === "close" && !orderKey.test(shift))) return html(400, "Проверьте данные смены.");
      if (actor.role === "florist" && actor.id !== employee) return html(403, "Доступ закрыт.");
      if (!await store.changeDuty({session, employee, shift, action})) return html(409, "Смена уже изменилась. Обновите кабинет.");
      return reply(303, "", {Location:"/cabinet/orders"});
    }
    if (form.has("reconcile")) {
      if (actor.role === "florist") return html(403, "Доступ закрыт.");
      const [product, previous, shortage, ...rest] = form.get("reconcile").split(":");
      const available = form.get("available");
      if (rest.length || !/^\d{1,20}$/.test(product) || !/^\d{1,15}$/.test(previous) ||
          !/^\d{1,15}$/.test(shortage) || !/^\d{1,4}$/.test(available ?? "")) return html(400, "Проверьте остаток.");
      if (!await store.reconcileStock({session,product,expected:Number(previous),debt:Number(shortage),available:Number(available)})) {
        return html(409, "Остаток уже изменился. Обновите кабинет и повторите сверку.");
      }
      return reply(303, "", {Location:"/cabinet/orders"});
    }
    if (form.has("sale")) {
      if (actor.role === "florist") return html(403, "Доступ закрыт.");
      const sale = form.get("sale").trim().toUpperCase(), product = form.get("product"), quantity = Number(form.get("quantity"));
      if (!/^[A-Z0-9_-]{1,80}$/.test(sale) || !/^\d{1,20}$/.test(product) ||
          !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return html(400, "Проверьте данные продажи.");
      if (!await store.recordFlowwowSale({session, sale, product, quantity})) return html(409, "Проверьте позицию и ранее учтённое количество.");
      return reply(303, "", {Location:"/cabinet/orders"});
    }
    const id = form.get("id"), from = form.get("from"), to = form.get("to");
    if (!id || !orderKey.test(id)) return html(400, "Некорректный номер заказа.");
    if (form.has("florist")) {
      const florist = form.get("florist");
      if (actor.role === "florist") return html(403, "Доступ закрыт.");
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(florist)) return html(400, "Выберите флориста.");
      if (!await store.assign({session,id,florist})) return html(409, "Заказ или аккаунт сотрудника уже изменился.");
      return reply(303, "", {Location:"/cabinet/orders"});
    }
    if (!Object.hasOwn(transitions, from) || !transitions[from].includes(to)) return html(400, "Недопустимый статус.");
    if (!await store.transition({session, id, from, to})) return html(409, 'Заказ уже изменился. <a href="/cabinet/orders">Обновить список</a>');
    return reply(303, "", {Location:"/cabinet/orders"});
  }
  return {route, deliver};
}
