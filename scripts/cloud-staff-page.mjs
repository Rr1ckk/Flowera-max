import {cabinetDocument,cabinetStyleHash} from "./cloud-cabinet-ui.mjs";
const path = "/cabinet/staff";
const escape = value => String(value).replace(/[&<>"']/g, character => ({
  "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
}[character]));
const headers = {
  "Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store",
  "Content-Security-Policy":"default-src 'none'; style-src "+cabinetStyleHash+"; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Referrer-Policy":"same-origin", "X-Content-Type-Options":"nosniff", "X-Robots-Tag":"noindex"
};
function page(statusCode, content) {
  return {statusCode,headers,body:cabinetDocument("Сотрудники",'<h1>Сотрудники</h1>'+content+
    (statusCode===200?"":'<p><a href="/cabinet">Вернуться в кабинет</a></p>'),
    {role:statusCode===200?"owner":null,current:"/cabinet/staff"})};
}

export async function staffPage({method, incoming, origin, actor, session, staff, body, owners}) {
  if (actor?.role !== "owner") return page(actor ? 403 : 401, "<p>Управление сотрудниками доступно владельцам.</p>");
  if (method === "GET") {
    const accounts = await staff.list(session);
    const roles = {owner:"Владелец", manager:"Менеджер", florist:"Флорист"};
    const founderOption = actor.id === "owner" && !accounts.some(account => account.id === "founder") ?
      '<option value="owner">Сооснователь</option>' : "";
    const linked = accounts.filter(account => account.role === "florist" && account.active).map(account =>
      '<form method="post" action="'+path+'"><input type="hidden" name="account" value="'+escape(account.id)+'">'+
      '<label>MAX ID для '+escape(account.name)+' <input name="maxId" inputmode="numeric" required></label>'+
      '<button>Сохранить получателя уведомлений</button></form>').join("");
    return page(200, '<ul>'+accounts.map(account => '<li>'+escape(account.name)+' · '+(account.id === 'founder' ? 'Основатель' : roles[account.role])+'</li>').join("")+
      '</ul><h2>Добавить персональный вход</h2><form method="post" action="'+path+'">'+
      '<label>Имя <input name="name" maxlength="80" required></label>'+
      '<label>Роль <select name="role" required><option value="" selected disabled>Выберите роль</option>'+founderOption+'<option value="manager">Менеджер</option>'+
      '<option value="florist">Флорист</option></select></label>'+
      '<label>Логин <input name="login" autocomplete="off" required></label>'+
      '<label>Пароль <input name="password" type="password" minlength="12" maxlength="256" autocomplete="new-password" required></label>'+
      '<button>Создать аккаунт</button></form>'+(linked ? "<h2>Уведомления флористов</h2>"+linked : ""));
  }
  if (method !== "POST") return page(405, "<p>Метод недоступен.</p>");
  if (incoming.origin !== origin) return page(403, "<p>Действие доступно только из кабинета.</p>");
  if (incoming["content-type"]?.split(";")[0].trim() !== "application/x-www-form-urlencoded" || body === null) {
    return page(400, "<p>Проверьте форму.</p>");
  }
  const form = new URLSearchParams(body);
  try {
    const keys = [...form.keys()].sort().join(",");
    if (keys === "account,maxId") {
      if (owners.includes(Number(form.get("maxId")))) return page(409, "<p>Этот MAX ID уже используется владельцем.</p>");
      await staff.linkFlorist(session,{id:form.get("account"), maxId:form.get("maxId")});
    } else if (keys === "login,name,password,role") {
      const account = Object.fromEntries(form);
      await staff.create(session,account,{founder:account.role === "owner"});
    } else {
      return page(400, "<p>Проверьте поля формы.</p>");
    }
    return {statusCode:303, headers:{...headers, Location:path}, body:""};
  } catch (error) {
    const status = {BAD_REQUEST:400, FORBIDDEN:403, CONFLICT:409}[error.code] ?? 503;
    return page(status, "<p>Настройки не сохранены. Проверьте права, уникальность и лимит аккаунтов.</p>");
  }
}
