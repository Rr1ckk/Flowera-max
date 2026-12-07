import {roles,errors,remainingSlots,accountActions,buildCreate,buildChange,createApi} from "./client-core.mjs";
const $=id=>document.getElementById(id);
const api=createApi();
const message=(text="")=>{$("notice").textContent=text};
const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n};
const button=(text,action,cls)=>{const b=node("button",text,cls);b.type="button";b.addEventListener("click",action);return b};
const hide=(id,value=true)=>{$(id).hidden=value};
let principal=null,accounts=[],editorState=null,busy=false;
// MAX documents WebAppData in the URL fragment. Keep it only in memory,
// never send the fragment to a third party or load external scripts on login.
let launchData=window.WebApp?.initData||new URLSearchParams(location.hash.slice(1)).get("WebAppData")||"";
if(location.hash)history.replaceState(null,"",location.pathname+location.search);
const actions={rename:"Изменить имя",password:"Сменить пароль",max:"Привязка MAX",block:"Заблокировать",unblock:"Разблокировать"};
function clearEditor(){
 editorState=null;$("editForm").reset();$("fields").replaceChildren();$("editorNotice").textContent="";
 if($("editor").open)$("editor").close();
}
function clearPrivate(){
 principal=null;accounts=[];clearEditor();$("accounts").replaceChildren();$("tasks").replaceChildren();$("role").textContent="";$("quota").textContent="";hide("workspace");hide("accountsPanel");hide("tasksPanel");hide("shiftsPanel");hide("openTasksPanel");$("shifts").replaceChildren();$("openTasks").replaceChildren();hide("add");
}
function showLogin(){
 clearPrivate();hide("loginPanel",false);hide("maxLogin",!launchData);
}
function report(e){
 if(e.status===401){showLogin();message(errors[401]);return}
 message(e.message||"Не удалось выполнить запрос.");
}
async function run(fn){
 if(busy)return;busy=true;
 const buttons=[...document.querySelectorAll("button:not(:disabled)")];buttons.forEach(b=>b.disabled=true);
 try{await fn()}catch(e){report(e)}finally{busy=false;buttons.forEach(b=>b.disabled=false)}
}
function drawAccounts(){
 const list=$("accounts");list.replaceChildren();
 const slots=remainingSlots(accounts);
 $("quota").textContent="Аккаунтов: "+accounts.length+" из 4. Свободно: менеджер — "+slots.manager+", флористы — "+slots.florist+".";
 hide("add",!slots.manager&&!slots.florist);
 for(const a of accounts){
  const card=node("article",null,"card"+(a.active?"":" blocked"));
  card.append(node("h3",a.name||roles[a.role]),node("p",roles[a.role],"muted"),node("p",a.active?"Активен":"Заблокирован","status"),node("p","MAX: "+(a.maxLinked?"привязан":"не привязан")+" · Браузер: "+(a.passwordEnabled?"доступен":"не настроен"),"muted"));
  if(a.login)card.append(node("p","Логин: "+a.login,"muted"));
  const controls=node("div",null,"buttons");
  for(const action of accountActions(a))controls.append(button(actions[action],()=>openEditor(action,a),action==="block"?"danger":""));
  if(controls.children.length)card.append(controls);list.append(card);
 }
}
async function loadAccounts(){accounts=(await api("/api/accounts")).accounts;drawAccounts()}
async function loadTasks(){
 const tasks=(await api("/api/tasks")).tasks,list=$("tasks");list.replaceChildren();
 if(!tasks.length)list.append(node("p","Пока нет заданий.","muted"));
 for(const t of tasks){
  const card=node("article",null,"card");
  card.append(node("h3",t.title||"Задание"),node("p",({assigned:"Назначено",assembling:"В сборке",ready:"Готово"})[t.status]||"Статус не определён","status"));
  for(const [key,label] of [["composition","Состав"],["quantity","Количество"],["dueAt","Срок"],["assemblyNote","Комментарий"]]){
   if(t[key]!=null)card.append(node("p",label+": "+(Array.isArray(t[key])?t[key].join(", "):String(t[key]))));
  }
  if(["assigned","assembling"].includes(t.status))card.append(button(t.status==="assigned"?"Начать сборку":"Букет готов",()=>run(async()=>{await api("/api/tasks/"+encodeURIComponent(t.id)+"/status",{action:t.status==="assigned"?"start":"ready",version:t.version});await loadTasks();message("Статус обновлён.")}),"primary"));
  list.append(card);
 }
}
async function loadShifts(){
 const list=$("shifts"),open=$("openTasks");
 list.replaceChildren();open.replaceChildren();
 hide("shiftsPanel");hide("openTasksPanel");
 let staff;
 try{({staff}=await api("/api/shifts"))}catch(e){if(e.status===404)return;throw e}
 hide("shiftsPanel",false);
 $("shiftTitle").textContent=principal.role==="florist"?"Моя смена":"Рабочие смены";
 if(!staff.length)list.append(node("p","Нет активных сотрудников.","muted"));
 for(const employee of staff){
  const card=node("article",null,"card"),s=employee.shift;
  card.append(node("h3",employee.name),node("p",s?"На смене":"Вне смены","status"));
  if(s)card.append(node("p","Начало: "+new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short",timeZone:"Europe/Samara"}).format(new Date(s.startedAt))+" (Ульяновск)","muted"));
  if(s||employee.active)card.append(button(s?"Завершить смену":"Начать смену",()=>run(async()=>{
   const path="/api/shifts/"+encodeURIComponent(employee.employeeId);
   const input=s?{action:"close",shiftId:s.id}:{action:"open"};
   let result=await api(path,input);
   if(result.warning==="UNFINISHED_TASKS"){
    if(!window.confirm("Осталось незавершённых заданий: "+result.unfinished+". Завершить смену? Задания сохранятся."))return;
    result=await api(path,{...input,confirmUnfinished:true});
   }
   await loadShifts();await loadTasks();message(result.changed?"Смена обновлена.":"Смена уже открыта.");
  }),s?"":"accent"));
  list.append(card);
 }
 if(principal.role!=="florist"||!staff.some(e=>e.shift&&e.employeeId===principal.id))return;
 const {tasks}=await api("/api/open-tasks");
 hide("openTasksPanel",false);
 if(!tasks.length)open.append(node("p","Свободных заданий пока нет.","muted"));
 for(const t of tasks){
  const card=node("article",null,"card");card.append(node("h3",t.title||"Задание"));
  for(const [key,label] of [["composition","Состав"],["quantity","Количество"],["dueAt","Срок"],["assemblyNote","Комментарий"]])if(t[key]!=null)card.append(node("p",label+": "+(Array.isArray(t[key])?t[key].join(", "):String(t[key]))));
  card.append(button("Принять в работу",()=>run(async()=>{
   try{await api("/api/open-tasks/"+encodeURIComponent(t.id)+"/claim",{version:t.version})}
   catch(e){if(e.status===409||e.status===403){await loadShifts();await loadTasks()}throw e}
   await loadShifts();await loadTasks();message("Задание закреплено за вами.");
  }),"primary"));open.append(card);
 }
}
async function showWorkspace(p){
 if(!Object.hasOwn(roles,p?.role)||p.active!==true)throw Error("Некорректная сессия.");
 clearPrivate();principal=p;hide("loginPanel");$("loginForm").reset();hide("workspace",false);$("role").textContent=roles[p.role];
 if(p.role==="owner"){hide("accountsPanel",false);await loadAccounts()}
 hide("tasksPanel",false);await loadTasks();await loadShifts();
}
function field(name,label,{type="text",value="",required=false,options,maxlength,minlength,autocomplete}={}){
 const wrap=node("label",label),input=node(options?"select":"input");
 input.name=name;if(!options)input.type=type;if(options)for(const [v,t] of options){const o=node("option",t);o.value=v;input.append(o)}
 input.value=value;input.required=required;if(maxlength)input.maxLength=maxlength;if(minlength)input.minLength=minlength;if(autocomplete)input.autocomplete=autocomplete;
 if(name==="login"||name==="maxId"){input.autocapitalize="none";input.spellcheck=false}
 if(name==="maxId")input.inputMode="numeric";
 wrap.append(input);$("fields").append(wrap);
}
function openEditor(action,a){
 if(busy||principal?.role!=="owner")return;
 clearEditor();editorState={action,a};$("editorTitle").textContent=action==="create"?"Добавить сотрудника":actions[action];
 if(action==="create"){
  const slots=remainingSlots(accounts),opts=[];
  if(slots.manager)opts.push(["manager",roles.manager]);if(slots.florist)opts.push(["florist",roles.florist]);if(!opts.length)return;
  field("name","Имя",{required:true,maxlength:80});field("role","Роль",{options:opts,value:opts[0][0],required:true});
  field("maxId","MAX ID (необязательно)",{maxlength:16});field("login","Логин (необязательно)",{maxlength:40,minlength:3,autocomplete:"off"});field("password","Пароль (необязательно)",{type:"password",maxlength:256,minlength:12,autocomplete:"new-password"});
  $("fields").append(node("p","Нужен хотя бы один способ входа. Для браузера — логин и пароль от 12 символов.","muted"));
 }else{
  $("fields").append(node("p",a.name||roles[a.role],"muted"));
  if(action==="rename")field("name","Имя",{value:a.name||"",required:true,maxlength:80});
  if(action==="password"){field("login","Логин",{value:a.login||"",required:true,minlength:3,maxlength:40,autocomplete:"off"});field("password","Новый пароль",{type:"password",required:true,minlength:12,maxlength:256,autocomplete:"new-password"});$("fields").append(node("p","Старые браузерные сессии будут завершены.","muted"))}
  if(action==="max"){field("maxId","Новый MAX ID (пусто — отвязать)",{maxlength:16});$("fields").append(node("p","Изменение привязки завершит все сессии сотрудника.","muted"))}
  if(action==="block"||action==="unblock")$("fields").append(node("p",action==="block"?"Сотрудник потеряет доступ. Все его сессии будут завершены.":"Сотрудник снова сможет войти. Старые сессии не восстановятся."));
 }
 $("editor").showModal();
}
$("loginForm").addEventListener("submit",e=>{e.preventDefault();run(async()=>{
 const form=$("loginForm"),v=Object.fromEntries(new FormData(form));form.reset();
 const {principal:p}=await api("/api/session/password",{login:v.login,password:v.password});await showWorkspace(p);message("Вход выполнен.");
})});
$("maxLogin").addEventListener("click",()=>run(async()=>{
 const raw=launchData;launchData="";hide("maxLogin");if(typeof raw!=="string"||!raw)throw Error("Откройте мини-приложение в MAX.");
 const {principal:p}=await api("/api/session",{initData:raw});await showWorkspace(p);message("Вход выполнен.");
}));
$("logout").addEventListener("click",()=>run(async()=>{await api("/api/logout",{});showLogin();message("Вы вышли из кабинета.")}));
$("refreshShifts").addEventListener("click",()=>run(async()=>{await loadShifts();await loadTasks();message("Смены и задания обновлены.")}));
$("refresh").addEventListener("click",()=>run(async()=>{await loadAccounts();message("Список обновлён.")}));
$("add").addEventListener("click",()=>openEditor("create"));
$("cancel").addEventListener("click",clearEditor);
$("editor").addEventListener("close",()=>{editorState=null;$("editForm").reset();$("fields").replaceChildren()});
$("editForm").addEventListener("submit",e=>{e.preventDefault();if(!editorState||busy)return;run(async()=>{
 const {action,a}=editorState,v=Object.fromEntries(new FormData($("editForm")));
 try{
  const data=action==="create"?buildCreate(v):buildChange(a,action,v);
  const pwd=$("editForm").elements.namedItem("password");if(pwd)pwd.value="";
  await api(action==="create"?"/api/accounts":"/api/accounts/"+encodeURIComponent(a.id),data);
  clearEditor();await loadAccounts();message("Изменения сохранены.");
 }catch(err){
  if(err.status===401||err.status===403){clearEditor();throw err}
  if(err.status===409){clearEditor();await loadAccounts();throw err}
  $("editorNotice").textContent=err.message;
 }
})});
window.addEventListener("pagehide",()=>{launchData="";clearPrivate();$("loginForm").reset();hide("loginPanel")});
window.addEventListener("pageshow",e=>{if(e.persisted)location.reload()});
async function start(){
 if(location.protocol!=="https:"||!["/cabinet","/cabinet/"].includes(location.pathname)){message("Рабочий кабинет открывается только на защищённом сервере Flowera.");return}
 try{const {principal:p}=await api("/api/me");await showWorkspace(p);message()}
 catch(e){if(e.status===401){showLogin();message("Войдите в рабочий кабинет.")}else{clearPrivate();message("Рабочий кабинет пока недоступен. Проверьте подключение к серверу.")}}
}
start();
