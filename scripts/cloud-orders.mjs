import {cabinetBrand, cabinetNav, cabinetCss} from "./cloud-cabinet-ui.mjs";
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

const pageSize = 25;
const orderDate = new Intl.DateTimeFormat("ru-RU", {
  timeZone:"Europe/Ulyanovsk", dateStyle:"short", timeStyle:"short"
});

function orderPage(rows, florists, actor, duty, stock, nonce, history, page) {
  const more = rows.length > pageSize;
  rows = rows.slice(0, pageSize);
  const pageLink = n => "/cabinet/orders?view=" + (history ? "history" : "active") + "&amp;page=" + n;
  const floristName = id => florists.find(person => person.id === id)?.name || (id ? "Сотрудник недоступен" : "Не назначен");
  const {role, id} = actor;
  const shiftForm = (employee, action, label) => `<form method="post" action="/cabinet/orders">
    <input type="hidden" name="employee" value="${escape(employee)}">
    <input type="hidden" name="shift" value="${escape(action === "close" ? duty.shift_id : "")}">
    <button name="duty" value="${action}">${label}</button></form>`;
  const shiftControls = duty ? (role !== "florist" || duty.employee_id === id
    ? shiftForm(duty.employee_id, "close", "Завершить дежурство") : "<p>Сейчас дежурит другой флорист.</p>")
    : (role === "florist" ? shiftForm(id, "open", "Начать дежурство")
      : florists.length ? florists.map(employee => shiftForm(employee.id, "open", "Назначить дежурным: " + escape(employee.name))).join("") : '<p class="fl-status-line">Нет активных флористов для назначения.</p>' + (role === "owner" ? '<a class="fl-text-link" href="/cabinet/staff">Управление сотрудниками →</a>' : ""));
  const stockOptions = useSnapshot => stock.map(item => {
    const debt = Number(item.flowwow_debt ?? 0);
    const value = useSnapshot ? [item.product_id,item.available,debt].join(":") : item.product_id;
    return `<option value="${escape(value)}">${escape(item.product_id)} · в наличии ${Number(item.available)}${debt ? " · недостача " + debt : ""}</option>`;
  }).join("");
  const stockControls = role === "florist" ? "" : !stock.length ? '<details><summary>Готовые букеты и остатки</summary><p class="fl-status-line">Готовых букетов с учётом остатка пока нет. Обычные букеты собираются под заказ.</p></details>' : `<details><summary>Продажи Flowwow и остатки</summary>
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
      ["Комментарий", contact.comment], ["Сюрприз", contact.surprise ? "Да" : ""], ["Открытка", contact.postcard ? "Да" : ""], ["Текст открытки", contact.postcardText]
    ];
    const date = history ? row.updated_at : row.created_at;
    const status = row.status === "delivered" && contact.method === "Самовывоз" ? "Выдан" : statuses[row.status];
    return `<article class="order-card"><h2>Заказ · ${escape(row.order_id.slice(0,8).toUpperCase())}</h2><details class="order-number"><summary>Полный номер заказа</summary><p>FL-${escape(row.order_id.toUpperCase())}</p></details>
      ${date ? `<p>${history ? "Закрыт" : "Создан"} · ${orderDate.format(new Date(date))}</p>` : ""}
      ${isFlorist ? "" : `<p>Флорист · ${escape(floristName(row.assigned_florist_id))}</p>`}
      <div class="order-summary"><strong class="order-state state-${escape(row.status)}">${escape(status)}</strong>${isFlorist ? "" : '<strong class="order-total">'+escape(money(row.total))+'</strong>'}</div>${isFlorist || row.notified ? "" : '<p class="fl-status-line">Уведомление ожидает отправки</p>'}
      <ul>${items.map(item => `<li>${escape(item.name)} × ${item.quantity}${isFlorist ? "" : " · " + escape(money(item.price * item.quantity))}</li>`).join("")}</ul>
      <dl>${fields.filter(([label,value]) => value && (!isFlorist || label === "Пожелания по времени" || label === "Текст открытки")).map(([label,value]) => `<dt>${label}</dt><dd>${escape(value)}</dd>`).join("")}</dl>
      <p>${row.status === "received" ? "Оплата после подтверждения." : row.status === "confirmed" && !isFlorist ? "Свяжитесь с покупателем и согласуйте оплату." : ""}</p>
      ${assignment}
      ${buttons ? `<form method="post" action="/cabinet/orders">
        <input type="hidden" name="id" value="${escape(row.order_id)}">
        <input type="hidden" name="from" value="${escape(row.status)}">${buttons}</form>` : ""}</article>`;
  }).join("");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Заказы Flowera</title><style>
${cabinetCss}
.order-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
.order-tabs a{display:grid;place-items:center;flex:1;min-height:46px;border:1px solid var(--fl-line);border-radius:12px;text-decoration:none;font-weight:650}
.order-tabs a[aria-current]{background:var(--fl-soft);border-color:var(--fl-green)}
.fl-shell article button{width:100%}
.order-summary{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:12px 0}.order-state{display:inline-block;font-size:13px;padding:5px 10px;border-radius:99px;background:var(--fl-soft);color:var(--fl-ink)}.state-received{background:#c88a58;color:#253326}.state-cancelled{background:var(--fl-bg);color:var(--fl-muted)}.order-total{font-size:19px;font-variant-numeric:tabular-nums}.fl-shell details.order-number{padding:0;border:0;margin:0;background:transparent;color:var(--fl-muted);font-size:12px}.order-number summary{font-weight:500}.order-card ul{padding-left:20px}.order-card dd{margin-bottom:12px}.fl-shell .order-card button[name=to][value=cancelled]{color:var(--fl-muted);font-size:13px;font-weight:500}.fl-shell .order-card button[name=to]:not([value=cancelled]){background:#253326;color:#efe8d8;border-color:#5e8c6a}
@media(prefers-color-scheme:dark){.fl-shell .order-card button[name=to]:not([value=cancelled]){background:#c88a58;color:#253326;border-color:#c88a58}}
</style></head><body class="fl-page"><main class="fl-shell">${cabinetBrand()}${cabinetNav(role,"/cabinet/orders")}<h1>Заказы</h1><p class="fl-subtitle">Заявки, сборка и доставка</p>
<nav class="order-tabs" aria-label="Список заказов">
<a href="/cabinet/orders" ${history ? "" : 'aria-current="page"'}>Текущие</a>
<a href="/cabinet/orders?view=history" ${history ? 'aria-current="page"' : ""}>История</a></nav>
${history ? "" : `<section><h2>Дежурство</h2>${duty && !isFlorist ? "<p>На смене · " + escape(floristName(duty.employee_id)) + "</p>" : !duty ? '<p class="fl-status-line">Смена не открыта</p>' : ""}${shiftControls}</section>
<button id="browser-notices" class="fl-secondary-action" type="button" hidden>Включить оповещения браузера</button>
<p id="browser-notice-status" role="status"></p>
`}
<h2>${history ? "Выполненные и отменённые" : "Текущие заказы"}</h2>
${cards || '<div class="fl-empty"><strong>Заказов пока нет.</strong><p>'+(history ? "Завершённые и отменённые заказы появятся здесь." : "Новые заявки появятся здесь после поступления.")+'</p></div>'}
<nav class="order-tabs" aria-label="Страницы">
${page > 1 ? `<a href="${pageLink(page-1)}">Назад</a>` : ""}
${more ? `<a href="${pageLink(page+1)}">Далее</a>` : ""}</nav>${history ? "" : stockControls}<form action="/cabinet/logout" method="post"><button class="fl-logout">Выйти из кабинета</button></form></main>
<script nonce="${nonce}">
 if (${!history && page === 1}) {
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
 }
</script></body></html>`;
}

function readBody(event, limit) {
  if (typeof event.body !== "string" || event.body.length > limit * 2) return null;
  const body = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  return Buffer.byteLength(body) <= limit ? body : null;
}

export function createCloudOrders({store, staff, catalog, loadCatalog, cabinetOrigin, storefrontOrigin, tokenOf, notifications, rateSecret}) {
  const submit = createOrderService({catalog, loadCatalog, store});
  async function deliver(orderId) {
    if (!notifications?.send) return false;
    const pending = await store.claim(orderId);
    if (!pending) return false;
    const done = new Set((await store.noticeReceipts(pending.id)).map(row => row.recipient));
    const configuredFlorist = pending.employee && await notifications.forFlorist?.(pending.employee);
    // A confirmed empty lookup permits the existing legacy route, if any.
    // An ambiguous/invalid identity (null) must remain unresolved, not silently
    // select a potentially stale recipient. A positive database route wins.
    const legacyFlorist = pending.employee ? notifications.florists?.[pending.employee] : undefined;
    const florist = configuredFlorist === null ? undefined :
      configuredFlorist === false ? legacyFlorist : configuredFlorist ?? legacyFlorist;
    const destinations = [...new Set([...notifications.owners, florist].filter(Boolean))];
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
    if (failures.length || (pending.employee && configuredFlorist !== false && !florist) || new Set(notifications.owners.filter(Boolean)).size < 2) throw Error("Pending delivery");
    await store.markNotified(pending);
    return true;
  }

  async function notifyPending(id) {
    try {await deliver(id)} catch { /* The durable queue will retry missing receipts. */ }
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
        await notifyPending(input.key);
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
      const query = event.queryStringParameters ?? {};
      const history = query.view === "history";
      const page = /^[1-9][0-9]{0,5}$/.test(query.page ?? "") ? Number(query.page) : 1;
      const [rows, florists, duty, stock] = await Promise.all([
        store.list(session, {history, offset:(page-1)*pageSize, limit:pageSize+1}), actor.role === "florist" ? [] : store.florists(session), history ? null : store.duty(session),
        history || actor.role === "florist" ? [] : store.stock(session)
      ]);
      const nonce = randomBytes(18).toString("base64");
      return reply(200, orderPage(rows, florists, actor, duty, stock, nonce, history, page), {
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
      if (action === "open") await notifyPending();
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
      await notifyPending(id);
      return reply(303, "", {Location:"/cabinet/orders"});
    }
    if (!Object.hasOwn(transitions, from) || !transitions[from].includes(to)) return html(400, "Недопустимый статус.");
    if (!await store.transition({session, id, from, to})) return html(409, 'Заказ уже изменился. <a href="/cabinet/orders">Обновить список</a>');
    return reply(303, "", {Location:"/cabinet/orders"});
  }
  return {route, deliver};
}
