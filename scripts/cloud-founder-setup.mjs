import {createHash} from "node:crypto";

export const founderSetupPath = "/cabinet/founder-setup";
const script = 'const token=location.hash.slice(1);history.replaceState(null,"",location.pathname);if(/^\\d{10}\\.[A-Za-z0-9_-]{43}$/.test(token)){document.querySelector("[name=token]").value=token;document.querySelector("button").disabled=false;}';
const scriptHash = createHash("sha256").update(script).digest("base64");
const headers = {
  "Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer",
  "X-Robots-Tag":"noindex", "X-Content-Type-Options":"nosniff",
  "Content-Security-Policy":"default-src 'none'; script-src 'sha256-"+scriptHash+
    "'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
};
function page(statusCode,message) {
  return {statusCode,headers,body:'<!doctype html><html lang="ru"><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Flowera · первый вход</title>'+
    '<main><h1>Первый вход в Flowera</h1>'+message+'</main></html>'};
}

export async function founderSetup({method,incoming,origin,body,staff}) {
  if (method==="GET") return page(200,'<p>Логин для входа — <strong>anna</strong>.</p>'+
    '<form method="post" action="'+founderSetupPath+'">'+
    '<input type="hidden" name="token"><label>Новый пароль <input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="256"></label>'+
    '<label>Повторите пароль <input type="password" name="confirm" autocomplete="new-password" required minlength="12" maxlength="256"></label>'+
    '<button disabled>Сохранить пароль</button></form><script>'+script+'</script>');
  if(method!=="POST")return page(405,"<p>Метод недоступен.</p>");
  if(incoming.origin!==origin)return page(403,"<p>Действие доступно только в кабинете.</p>");
  if(body===null||incoming["content-type"]?.split(";")[0].trim()!=="application/x-www-form-urlencoded"){
    return page(400,"<p>Проверьте форму.</p>");
  }
  const form=new URLSearchParams(body);
  if([...form.keys()].sort().join(",")!=="confirm,password,token"||form.get("password")!==form.get("confirm")){
    return page(400,"<p>Пароли должны совпадать.</p>");
  }
  try {
    await staff.activateFounder(form.get("token"),form.get("password"));
    return {statusCode:303,headers:{...headers,Location:"/cabinet"},body:""};
  } catch(error) {
    const status={BAD_REQUEST:400,FORBIDDEN:403}[error.code]??503;
    return page(status,"<p>Пароль не сохранён. Используйте действующую ссылку из MAX.</p>");
  }
}
