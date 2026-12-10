const api = "/cabinet/marketing/api";
const node = (tag, text) => Object.assign(document.createElement(tag), {textContent: text});
const byId = id => document.getElementById(id);
const form = byId("draft");
const statuses = {draft:"Ждёт утверждения",queued:"В очереди",sending:"Отправляется",needs_review:"Требует сверки",
  published:"Опубликовано",cancelled:"Отменено",rejected:"Остановлено"};
const metricNames = {views:"Просмотры",likes:"Реакции",shares:"Поделились",replies:"Ответы",
  open_link:"Переходы",subscribers:"Подписки"};
const date = new Intl.DateTimeFormat("ru-RU", {dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Ulyanovsk"});
const day = new Intl.DateTimeFormat("sv-SE", {year:"numeric",month:"2-digit",day:"2-digit",timeZone:"Europe/Ulyanovsk"});
let items = [];
let busy = false;

async function request(path = "", data) {
  const options = data === undefined ? {} : {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)};
  const result = await fetch(api + path, options);
  const payload = await result.json();
  if (!result.ok) throw new Error(payload.error);
  return payload;
}

async function refresh() {
  ({items} = await request());
  render();
}

async function run(action, success) {
  if (busy) return;
  busy = true;
  const current = document.activeElement;
  if (current instanceof HTMLButtonElement) current.disabled = true;
  byId("notice").textContent = "Подождите…";
  try {
    await action();
    await refresh();
    byId("notice").textContent = success;
  } catch (error) {
    byId("notice").textContent = error.message || "Не удалось завершить действие.";
  } finally {
    busy = false;
    if (current instanceof HTMLButtonElement) current.disabled = false;
  }
}

function button(label, className, action) {
  const el = node("button", label);
  el.type = "button";
  el.className = className;
  el.addEventListener("click", action);
  return el;
}

function entry(item) {
  const card = node("article", "");
  card.className = "entry";
  const url = "/" + item.id;
  card.append(node("h3", item.title || "Товар " + item.product),
    node("p", statuses[item.status] + (item.due ? " · " + date.format(item.due) : "")));
  if (item.rubles) card.append(node("p", new Intl.NumberFormat("ru-RU", {style:"currency",currency:"RUB"}).format(item.rubles)));
  if (item.reason) card.append(node("p", item.reason));
  if (item.storyId) card.append(node("p", "История VK " + item.storyId + " · " + date.format(item.publishedAt)));
  if (item.replacedBy) card.append(node("p", "История заменена"));
  if (item.retirement === "needs_review" || item.retirement === "deleting")
    card.append(node("p", "Удаление предыдущей истории требует сверки."));
  if (item.statsAt) card.append(node("p", "Статистика на " + date.format(item.statsAt)));
  if (item.storyId && !item.statsAt) card.append(node("p", "Статистика пока недоступна."));
  for (const [key, value] of Object.entries(item.stats ?? {}))
    if (metricNames[key]) card.append(node("p", metricNames[key] + " · " + value));

  const actions = node("div", "");
  actions.className = "actions";
  const approve = button("Утвердить баннер", "primary", () => {
    if (confirm("Утвердить изображение, цену и время публикации?"))
      run(() => request(url + "/approve", {digest:item.digest}), "Баннер утверждён и поставлен в очередь.");
  });
  if (item.digest) actions.append(button("Предпросмотр", "", event => {
    const preview = node("img", "");
    preview.alt = "Баннер для публикации в VK";
    preview.addEventListener("load", () => {
      if (item.status === "draft") actions.prepend(approve);
    }, {once:true});
    preview.addEventListener("error", () => {
      byId("notice").textContent = "Не удалось загрузить предпросмотр.";
    }, {once:true});
    preview.src = api + url + "/preview";
    event.currentTarget.replaceWith(preview);
  }));
  if (["draft","queued"].includes(item.status))
    actions.append(button("Отменить", "danger", () => {
      if (confirm("Отменить эту публикацию?")) run(() => request(url + "/cancel", {}), "Публикация отменена.");
    }));
  card.append(actions);
  return card;
}

function render() {
  const sorted = [...items].sort((a,b) => (a.due ?? a.publishedAt) - (b.due ?? b.publishedAt));
  const selected = byId("day").value;
  const queued = sorted.filter(item => ["draft","queued","sending","needs_review"].includes(item.status) &&
    (!selected || day.format(item.due) === selected));
  const history = sorted.filter(item => ["published","cancelled","rejected"].includes(item.status)).reverse();
  byId("queue").replaceChildren(...(queued.length ? queued.map(entry) : [node("p","На выбранные даты записей нет.")]));
  byId("history").replaceChildren(...(history.length ? history.map(entry) : [node("p","История пока пуста.")]));
  const select = byId("replaces");
  const choice = select.value;
  select.replaceChildren(new Option("Без замены", ""), ...items
    .filter(item => item.storyId && !items.some(row => row.replaces === item.id && !["cancelled","rejected"].includes(row.status)))
    .map(item => new Option(item.title || "История VK " + item.storyId, item.id)));
  if ([...select.options].some(option => option.value === choice)) select.value = choice;
  byId("import").hidden = items.some(item => item.id === "legacy-456239028");
}

form.addEventListener("submit", event => {
  event.preventDefault();
  run(async () => {
    const {file, product, rubles, scheduled, replaces} = Object.fromEntries(new FormData(form));
    if (!file.size || file.size > 1_048_576) throw new Error("Выберите JPEG или PNG размером до 1 МБ.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha256 = [...sum].map(byte => byte.toString(16).padStart(2,"0")).join("");
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192)
      binary += String.fromCharCode(...bytes.subarray(offset,offset+8192));
    await request("", {image:btoa(binary),sha256,product,rubles:Number(rubles),scheduled,replaces});
    form.reset();
  }, "Черновик сохранён. Откройте предпросмотр для утверждения.");
});
byId("day").addEventListener("input",render);
byId("allDays").addEventListener("click",() => {byId("day").value = "";render();});
byId("import").addEventListener("click", () => {
  if (confirm("Подключить историю VK 456239028 для последующей замены?"))
    run(() => request("/import-nobilis", {confirm:true}), "История подключена.");
});
refresh().catch(error => {byId("notice").textContent = error.message;});
