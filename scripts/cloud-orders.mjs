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
const statuses = {received:"Новый", confirmed:"Подтверждён", completed:"Выполнен", cancelled:"Отменён"};
const transitions = {received:["confirmed", "cancelled"], confirmed:["completed", "cancelled"]};
const actions = {confirmed:"Подтвердить", cancelled:"Отменить", completed:"Завершить"};

function orderPage(rows, florists, role) {
  const isFlorist = role === "florist";
  const cards = rows.map(row => {
    const {contact, items} = JSON.parse(row.details);
    const buttons = (transitions[row.status] ?? []).filter(next => !isFlorist || next !== "cancelled").map(next => `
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
${cards || "<p>Заказов пока нет.</p>"}</main></body></html>`;
}

function readBody(event, limit) {
  if (typeof event.body !== "string" || event.body.length > limit * 2) return null;
  const body = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  return Buffer.byteLength(body) <= limit ? body : null;
}

export function createCloudOrders({store, staff, catalog, loadCatalog, cabinetOrigin, storefrontOrigin, tokenOf, notify}) {
  const submit = createOrderService({catalog, loadCatalog, store});
  async function deliver() {
    if (!notify) return false;
    const pending = await store.claim();
    if (!pending) return false;
    await notify("Новый заказ Flowera FL-" + pending.id.toUpperCase() + "\n" + cabinetOrigin + "/cabinet/orders");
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
      const [rows, florists] = await Promise.all([store.list(session), actor.role === "florist" ? [] : store.florists(session)]);
      return html(200, orderPage(rows, florists, actor.role));
    }
    const body = readBody(event, 4096);
    if (body === null || incoming["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return html(400, "Проверьте данные.");
    const form = new URLSearchParams(body);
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
