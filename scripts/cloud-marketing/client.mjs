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
let offers = [];
let staging = false;
let importing = false;
let busy = false;

async function request(path = "", data) {
  const options = data === undefined ? {} : {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)};
  const result = await fetch(api + path, options);
  const payload = await result.json();
  if (!result.ok) throw new Error(payload.error);
  return payload;
}

async function refresh() {
  ({items,staging} = await request());
  byId("mode").hidden = !staging;
  render();
}

const money = new Intl.NumberFormat("ru-RU", {style:"currency",currency:"RUB"});

function productOptions(select, current = "") {
  select.replaceChildren(new Option("Выберите товар", ""), ...offers
    .map(item => new Option(item.name + " · " + money.format(item.rubles), item.id)));
  if (offers.some(item => item.id === current)) select.value = current;
}

async function loadCatalog() {
  try {
    const result = await request("/catalog");
    offers = result.items;
    byId("catalogStatus").textContent = "Каталог обновлён " + date.format(new Date(result.syncedAt));
  } catch (error) {
    offers = [];
    byId("catalogStatus").textContent = error.message;
  }
  productOptions(byId("catalogSelect"), byId("catalogSelect").value);
}

async function importInbox() {
  if (importing) return;
  importing = true;
  const status = byId("importStatus");
  status.textContent = "Проверяем материалы…";
  byId("syncInbox").disabled = true;
  let offset = 0, count = 0;
  const failures = [];
  try {
    while (offset !== null) {
      const result = await request("/import", {offset});
      offset = result.next;
      count += result.imported.length;
      for (const item of result.failed) failures.push(item.file + ": " + item.reason);
    }
    if (count) await refresh();
    status.textContent = (count ? "Добавлено черновиков: " + count + "." : "Новых черновиков нет.") +
      (failures.length ? " " + failures.join(" ") : "");
  } catch (error) {
    if (count) await refresh().catch(() => {});
    status.textContent = error.message;
  } finally {
    byId("syncInbox").disabled = false;
    importing = false;
  }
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
  card.append(node("h3", item.title || offers.find(offer => offer.id === item.product)?.name || "Товар " + item.product),
    node("p", statuses[item.status] + (item.due ? " · " + date.format(item.due) : "")));
  if (item.rubles) card.append(node("p", money.format(item.rubles)));
  if (item.reason) card.append(node("p", item.reason));
  if (item.storyId) card.append(node("p", "История VK " + item.storyId + " · " + date.format(item.publishedAt)));
  if (item.replacedBy) card.append(node("p", "История заменена"));
  if (item.retirement === "needs_review" || item.retirement === "deleting")
    card.append(node("p", "Удаление предыдущей истории требует сверки."));
  if (item.statsAt) card.append(node("p", "Статистика на " + date.format(item.statsAt)));
  if (item.storyId && !item.statsAt) card.append(node("p", "Статистика пока недоступна."));
  for (const [key, value] of Object.entries(item.stats ?? {}))
    if (metricNames[key]) card.append(node("p", metricNames[key] + " · " + value));

  if (item.status === "draft" && item.sourceFile) {
    const planning = node("form","");
    const product = node("select","");
    product.required = true;
    productOptions(product,item.product);
    const time = node("input","");
    time.type = "datetime-local";
    time.required = true;
    if (item.due) {
      const local = new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Ulyanovsk"});
      time.value = local.format(item.due).replace(" ","T");
    }
    for (const [labelText,control] of [["Товар и цена",product],["Дата и время, Ульяновск",time]]) {
      const label = node("label",labelText);
      label.append(control);
      planning.append(label);
    }
    const replaces = byId("replaces").cloneNode(true);
    replaces.removeAttribute("id");
    const target = items.find(row => row.id === item.replaces);
    if (target && ![...replaces.options].some(option => option.value === target.id))
      replaces.add(new Option(target.title || "История VK " + target.storyId,target.id));
    replaces.value = item.replaces || "";
    const replaceLabel = node("label","Заменить историю");
    replaceLabel.append(replaces);
    planning.append(replaceLabel,node("button","Сохранить план"));
    planning.addEventListener("submit",event => {
      event.preventDefault();
      run(() => request(url + "/plan",{product:product.value,scheduled:time.value,replaces:replaces.value}),
        "План сохранён. Откройте предпросмотр для утверждения.");
    });
    card.append(planning);
  }
  const actions = node("div", "");
  actions.className = "actions";
  const approve = button("Утвердить баннер", "primary", () => {
    if (confirm("Утвердить изображение, цену и время публикации?"))
      run(() => request(url + "/approve", {digest:item.digest,planVersion:item.planVersion}), "Баннер утверждён и поставлен в очередь.");
  });
  if (item.digest) actions.append(button("Предпросмотр", "", event => {
    const preview = node("img", "");
    preview.alt = "Баннер для публикации в VK";
    preview.addEventListener("load", () => {
      if (item.status === "draft" && item.planVersion) actions.prepend(approve);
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
  const sorted = [...items].sort((a,b) => (a.due ?? a.publishedAt ?? a.created) - (b.due ?? b.publishedAt ?? b.created));
  const selected = byId("day").value;
  const queued = sorted.filter(item => ["draft","queued","sending","needs_review"].includes(item.status) &&
    (!selected || !item.due || day.format(item.due) === selected));
  const history = sorted.filter(item => ["published","cancelled","rejected"].includes(item.status)).reverse();
  const select = byId("replaces");
  const choice = select.value;
  select.replaceChildren(new Option("Без замены", ""), ...items
    .filter(item => item.storyId && !items.some(row => row.replaces === item.id && !["cancelled","rejected"].includes(row.status)))
    .map(item => new Option(item.title || "История VK " + item.storyId, item.id)));
  if ([...select.options].some(option => option.value === choice)) select.value = choice;
  byId("queue").replaceChildren(...(queued.length ? queued.map(entry) : [node("p","На выбранные даты записей нет.")]));
  byId("history").replaceChildren(...(history.length ? history.map(entry) : [node("p","История пока пуста.")]));
  byId("import").hidden = staging || items.some(item => item.id === "legacy-456239028");
}

form.addEventListener("submit", event => {
  event.preventDefault();
  run(async () => {
    const {file, product, scheduled, replaces} = Object.fromEntries(new FormData(form));
    if (!file.size || file.size > 1_048_576) throw new Error("Выберите JPEG или PNG размером до 1 МБ.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha256 = [...sum].map(byte => byte.toString(16).padStart(2,"0")).join("");
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192)
      binary += String.fromCharCode(...bytes.subarray(offset,offset+8192));
    await request("", {image:btoa(binary),sha256,product,scheduled,replaces});
    form.reset();
  }, "Черновик сохранён. Откройте предпросмотр для утверждения.");
});
byId("day").addEventListener("input",render);
byId("allDays").addEventListener("click",() => {byId("day").value = "";render();});
byId("import").addEventListener("click", () => {
  if (confirm("Подключить историю VK 456239028 для последующей замены?"))
    run(() => request("/import-nobilis", {confirm:true}), "История подключена.");
});
byId("syncInbox").addEventListener("click", () => loadCatalog().then(refresh).then(importInbox).catch(error => {byId("notice").textContent = error.message;}));
loadCatalog().then(refresh).then(importInbox).catch(error => {byId("notice").textContent = error.message;});
