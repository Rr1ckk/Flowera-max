import {beginSession,authenticateSession,endSession} from "./max-auth.mjs";
import {listAccounts,createAccount,changeAccount} from "./employee-accounts.mjs";
import {beginPasswordSession} from "./password-auth.mjs";
import {listTasks,updateTask} from "./florist-tasks.mjs";
import {requirePermission,floristTask} from "./access-policy.mjs";

const cookieName="__Host-flowera_session";
const failure=(code,message)=>Object.assign(new Error(message),{code});
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff",...headers}});
const cookie=(token,age)=>cookieName+"="+token+"; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age="+age;
function readCookie(request){
 const matches=(request.headers.get("cookie")||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(cookieName+"="));
 return matches.length===1?matches[0].slice(cookieName.length+1):"";
}
async function body(request){
 if(request.headers.get("content-type")?.split(";")[0].trim().toLowerCase()!=="application/json")throw failure("BAD_REQUEST","Ожидается JSON.");
 const reader=request.body?.getReader();
 if(!reader)throw failure("BAD_REQUEST","Нет данных.");
 const decoder=new TextDecoder("utf-8",{fatal:true});let result="",size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>32768){await reader.cancel();throw failure("TOO_LARGE","Слишком большой запрос.")}result+=decoder.decode(value,{stream:true})}result+=decoder.decode();const obj=JSON.parse(result);if(!obj||typeof obj!=="object"||Array.isArray(obj))throw Error();return obj}
 catch(e){if(e.code==="TOO_LARGE")throw e;throw failure("BAD_REQUEST","Некорректные данные.")}
}
// Fetch-compatible handler. No public deployment, no in-memory production fallback.
// Store adapter MUST restrict task queries by principal, and atomically compare task
// revision, assignment and current active account/role when committing updates + audit.
// External ingress MUST enforce request limits and login rate limits before this handler.
export function createCabinetApi({store,botToken,origin,passwordLogin=false,accountManagement=false,shiftService=null,clock=()=>new Date()}){
 if(typeof botToken!=="string"||!botToken||!store||typeof origin!=="string"||new URL(origin).origin!==origin||!origin.startsWith("https://"))throw Error("Invalid private API configuration");
 for(const method of ["findAccountByMaxId","findAccountById","consumeLaunchAndCreateSession","findSession","deleteSession","listTasksFor","findTask","commitTaskUpdate"])if(typeof store[method]!=="function")throw Error("Missing private store method: "+method);
 if(passwordLogin)for(const method of ["consumePasswordAttempt","findAccountByLogin","createPasswordSession"])if(typeof store[method]!=="function")throw Error("Missing password store method: "+method);
 if(accountManagement)for(const method of ["listAccountsFor","commitAccountCreate","commitAccountChange"])if(typeof store[method]!=="function")throw Error("Missing account store method: "+method);
 if(shiftService!==null)for(const name of ["overview","setShift","listOpenTasks","claim"])if(typeof shiftService[name]!=="function")throw Error("Missing shift service: "+name);
 return async function handle(request){
  try{
   const url=new URL(request.url),path=url.pathname,method=request.method;
   if(url.origin!==origin)return json({error:"NOT_FOUND"},404);
   if(method!=="GET"&&method!=="POST")return json({error:"METHOD_NOT_ALLOWED"},405);
   if(method==="POST"&&request.headers.get("origin")!==origin)return json({error:"FORBIDDEN"},403);
   const now=clock(),seconds=Math.floor(now.getTime()/1000),token=readCookie(request);
   if(path==="/api/session"&&method==="POST"){
    const input=await body(request);
    const session=await beginSession({initData:input.initData,botToken,store,now:seconds});
    return json({principal:session.principal},200,{"Set-Cookie":cookie(session.token,session.expiresAt-seconds)});
   }
   if(path==="/api/session/password"&&method==="POST"){
    if(!passwordLogin)return json({error:"NOT_FOUND"},404);
    const input=await body(request);
    const session=await beginPasswordSession({login:input.login,password:input.password,store,now:seconds});
    return json({principal:session.principal},200,{"Set-Cookie":cookie(session.token,session.expiresAt-seconds)});
   }
   if(path==="/api/logout"&&method==="POST"){
    await endSession({token,store});return json({ok:true},200,{"Set-Cookie":cookie("",0)});
   }
   const accountRoute=accountManagement&&((path==="/api/accounts"&&(method==="GET"||method==="POST"))||(method==="POST"&&/^\/api\/accounts\/[A-Za-z0-9_-]{1,80}$/.test(path)));
   const shiftRoute=shiftService!==null&&((path==="/api/shifts"||path==="/api/open-tasks")&&method==="GET"||method==="POST"&&(/^\/api\/shifts\/[A-Za-z0-9_-]{1,80}$/.test(path)||/^\/api\/open-tasks\/[A-Za-z0-9_-]{1,80}\/claim$/.test(path)));
   if(!shiftRoute&&!accountRoute&&!((path==="/api/me"||path==="/api/tasks")&&method==="GET")&&!(method==="POST"&&/^\/api\/tasks\/[A-Za-z0-9_-]{1,80}\/status$/.test(path)))return json({error:"NOT_FOUND"},404);
   const principal=await authenticateSession({token,store,now:seconds});
   if(shiftRoute){
    if(path==="/api/shifts")return json({staff:await shiftService.overview(principal)});
    if(path==="/api/open-tasks")return json({tasks:await shiftService.listOpenTasks(principal)});
    const id=path.split("/")[3],input=await body(request);
    if(path.startsWith("/api/shifts/"))return json(await shiftService.setShift(principal,id,input));
    return json({task:await shiftService.claim(principal,id,input)});
   }
   if(accountRoute){
    requirePermission(principal,"accounts.manage");
    if(method==="GET")return json({accounts:await listAccounts(principal,store)});
    const input=await body(request);
    if(path==="/api/accounts")return json({account:await createAccount(principal,input,store,seconds)},201);
    return json({account:await changeAccount(principal,path.split("/")[3],input,store,seconds)});
   }
   if(path==="/api/me")return json({principal});
   if(path==="/api/tasks")return json({tasks:listTasks(principal,await store.listTasksFor(principal))});
   const id=path.split("/")[3],task=await store.findTask(id);
   if(!task||task.id!==id)return json({error:"NOT_FOUND"},404);
   requirePermission(principal,"tasks.ready",task);
   const input=await body(request);
   if(!["start","ready"].includes(input.action)||!Number.isSafeInteger(input.version)||input.version<0)throw failure("BAD_REQUEST","Некорректное действие.");
   let changed;
   try{changed=updateTask(principal,task,{action:input.action,version:input.version},now)}
   catch(e){if(e.code)throw e;throw failure("CONFLICT","Задача уже изменилась.")}
   const saved=await store.commitTaskUpdate({principal,expectedVersion:task.version,expectedAssignedFloristId:task.assignedFloristId,task:changed.task,event:changed.event});
   if(saved!==true)throw failure("CONFLICT","Задача уже изменилась.");
   return json({task:floristTask(principal,changed.task)});
  }catch(e){
   const code=e?.code;const statuses={UNAUTHORIZED:401,FORBIDDEN:403,BAD_REQUEST:400,NOT_FOUND:404,CONFLICT:409,TOO_LARGE:413,RATE_LIMIT:429};
   return json({error:Object.hasOwn(statuses,code)?code:"SERVER_ERROR"},Object.hasOwn(statuses,code)?statuses[code]:500);
  }
 };
}
