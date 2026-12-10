export const roles=Object.freeze({owner:"Администратор Flowera",manager:"Основатель и владелец Flowera",florist:"Флорист"});
export const errors=Object.freeze({401:"Вход не подтверждён или сессия завершилась.",403:"Нет доступа к этому действию.",404:"Раздел ещё не подключён или запись не найдена.",409:"Данные изменились, заняты или достигнут лимит. Обновите список.",429:"Слишком много попыток. Попробуйте позже.",400:"Проверьте введённые данные.",503:"Кабинет временно недоступен."});
export function remainingSlots(accounts){
 return {manager:Math.max(0,1-accounts.filter(a=>a.role==="manager").length),florist:Math.max(0,2-accounts.filter(a=>a.role==="florist").length)};
}
export function accountActions(a){
 if(a.role==="owner")return [];
 return ["rename","password","max",a.active?"block":"unblock"];
}
export function buildCreate(values){
 const data={name:values.name,role:values.role};
 const login=values.login.trim(),maxId=values.maxId.trim();
 if(login||values.password){if(!login||!values.password)throw Error("Укажите логин и пароль вместе.");data.login=login;data.password=values.password}
 if(maxId)data.maxId=maxId;
 if(!data.maxId&&!data.password)throw Error("Добавьте хотя бы один способ входа.");
 return data;
}
export function buildChange(a,action,values){
 if(!accountActions(a).includes(action))throw Error("Действие недоступно.");
 const data={version:a.version,action};
 if(action==="rename")data.name=values.name;
 if(action==="password"){data.password=values.password;if(values.login.trim())data.login=values.login.trim()}
 if(action==="max")data.maxId=values.maxId.trim()||null;
 return data;
}
export function createApi(fetcher=fetch){
 return async(path,data)=>{
  if(!/^\/api\/(?:me|logout|session(?:\/password)?|accounts(?:\/[A-Za-z0-9_-]{1,80})?|tasks(?:\/[A-Za-z0-9_-]{1,80}\/status)?)$/.test(path)&&!/^\/api\/marketing\?days=(?:7|30|90)$/.test(path))throw Error("Invalid API path");
  const response=await fetcher(path,{method:data===undefined?"GET":"POST",credentials:"same-origin",cache:"no-store",redirect:"error",...(data===undefined?{}:{headers:{"Content-Type":"application/json"},body:JSON.stringify(data)})});
  if(!response.ok)throw Object.assign(Error(errors[response.status]||"Не удалось выполнить запрос."),{status:response.status});
  if(!response.headers.get("content-type")?.startsWith("application/json"))throw Error("Рабочий API не подключён.");
  return response.json();
 };
}
