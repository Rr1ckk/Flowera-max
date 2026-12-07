import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {hashPassword} from "./password-auth.mjs";
import {createCabinetApi} from "./cabinet-api.mjs";
const origin="https://cabinet.example.invalid",botToken="test-only-secret",now=1796551200;
function signed(id){const p={auth_date:String(now),user:JSON.stringify({id,role:"owner"}),query_id:"test-"+id};const key=createHmac("sha256","WebAppData").update(botToken).digest();const hash=createHmac("sha256",key).update(Object.keys(p).sort().map(k=>k+"="+p[k]).join("\n")).digest("hex");return new URLSearchParams({...p,hash}).toString()}
function setup(passwordLogin=false,shiftService=null){
 const accounts=new Map([["1",{id:"f1",role:"florist",active:true}],["2",{id:"f2",role:"florist",active:true}],["3",{id:"m1",role:"manager",active:true}]]);
 const sessions=new Map(),used=new Set(),events=[];
 const tasks=new Map([["t1",{id:"t1",assignedFloristId:"f1",version:0,status:"assigned",title:"Test",customerPhone:"PRIVATE",price:4500}],["t2",{id:"t2",assignedFloristId:"f2",version:0,status:"assigned",title:"Test2"}]]);
 const store={async findAccountByMaxId(id){return accounts.get(id)},async findAccountById(id){return [...accounts.values()].find(a=>a.id===id)},async consumeLaunchAndCreateSession(x){if(used.has(x.replayKey))return false;used.add(x.replayKey);sessions.set(x.sessionHash,{accountId:x.accountId,expiresAt:x.expiresAt});return true},async findSession(k){return sessions.get(k)},async deleteSession(k){sessions.delete(k)},async listTasksFor(){return [...tasks.values()]},async findTask(id){return tasks.get(id)},async commitTaskUpdate(x){const t=tasks.get(x.task.id),a=await this.findAccountById(x.principal.id);if(!a?.active||a.role!==x.principal.role||t.version!==x.expectedVersion||t.assignedFloristId!==x.expectedAssignedFloristId)return false;tasks.set(t.id,x.task);events.push(x.event);return true}};
 if(passwordLogin){store.consumePasswordAttempt=async()=>true;store.findAccountByLogin=async login=>login==='florist.test'?accounts.get('1'):undefined;store.createPasswordSession=async v=>{sessions.set(v.sessionHash,v);return true}}
 const api=createCabinetApi({store,botToken,origin,passwordLogin,shiftService,clock:()=>new Date(now*1000)});
 const call=(path,{method="GET",data,cookie="",requestOrigin=origin}={})=>api(new Request(origin+path,{method,headers:{"Origin":requestOrigin,"Cookie":cookie,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(data??{})}:{})}));
 const login=async id=>{const r=await call("/api/session",{method:"POST",data:{initData:signed(id),role:"owner"}});assert.equal(r.status,200);return {cookie:r.headers.get("set-cookie").split(";")[0],response:r}};
 return {call,login,accounts,tasks,events,store};
}
test("login sets secure HTTP-only cookie and ignores supplied role",async()=>{const s=setup();const {response}=await s.login(1);const h=response.headers.get("set-cookie");for(const v of ["Secure","HttpOnly","SameSite=Strict","Path=/"])assert.ok(h.includes(v));const data=await response.json();assert.equal(data.principal.role,"florist");assert.equal(Object.hasOwn(data,"token"),false);assert.equal(response.headers.get("cache-control"),"no-store")});
test("rejects anonymous task access, unknown account and replay",async()=>{const s=setup();assert.equal((await s.call("/api/tasks")).status,401);assert.equal((await s.call("/api/session",{method:"POST",data:{initData:signed(99)}})).status,401);await s.login(1);assert.equal((await s.call("/api/session",{method:"POST",data:{initData:signed(1)}})).status,401)});
test("task list is filtered and redacted even with overbroad storage result",async()=>{const s=setup(),{cookie}=await s.login(1);const r=await s.call("/api/tasks",{cookie});const {tasks}=await r.json();assert.equal(tasks.length,1);assert.equal(tasks[0].id,"t1");assert.equal(Object.hasOwn(tasks[0],"price"),false);assert.equal(Object.hasOwn(tasks[0],"customerPhone"),false)});
test("direct task update enforces permissions, origin and revision",async()=>{const s=setup(),{cookie}=await s.login(1);const data={action:"start",version:0};assert.equal((await s.call("/api/tasks/t2/status",{method:"POST",cookie,data})).status,403);assert.equal((await s.call("/api/tasks/t1/status",{method:"POST",cookie,data,requestOrigin:"https://evil.example.invalid"})).status,403);assert.equal((await s.call("/api/tasks/t1/status",{method:"POST",cookie,data:{...data,version:9}})).status,409);assert.equal(s.events.length,0);const r=await s.call("/api/tasks/t1/status",{method:"POST",cookie,data:{...data,price:1,assignedFloristId:"f2"}});assert.equal(r.status,200);assert.equal(s.tasks.get("t1").price,4500);assert.equal(s.tasks.get("t1").assignedFloristId,"f1");assert.equal(s.events[0].actorId,"f1");assert.equal((await s.call("/api/tasks/t1/status",{method:"POST",cookie,data:{action:"ready",version:1}})).status,200)});
test("disabled account and logout block subsequent access",async()=>{const s=setup(),a=await s.login(1),b=await s.login(2);s.accounts.get("1").active=false;assert.equal((await s.call("/api/me",{cookie:a.cookie})).status,401);const r=await s.call("/api/logout",{method:"POST",cookie:b.cookie});assert.match(r.headers.get("set-cookie"),/Max-Age=0/);assert.equal((await s.call("/api/me",{cookie:b.cookie})).status,401)});
test("malformed, unsupported and oversized requests fail safely",async()=>{const s=setup();assert.equal((await s.call("/api/session",{method:"POST",data:{initData:"x".repeat(33000)}})).status,413);assert.equal((await s.call("/api/missing")).status,404);assert.equal((await s.call("/api/session",{method:"POST",data:[]})).status,400)});
test("manager sees all tasks; failed atomic update returns conflict",async()=>{const s=setup(),{cookie}=await s.login(3);assert.equal((await (await s.call("/api/tasks",{cookie})).json()).tasks.length,2);s.store.commitTaskUpdate=async()=>false;assert.equal((await s.call("/api/tasks/t1/status",{method:"POST",cookie,data:{action:"start",version:0}})).status,409)});

test("browser login uses same cookie, tasks and permissions without MAX",async()=>{const s=setup(true),a=s.accounts.get("1");a.passwordHash=await hashPassword("test-only secure password");a.passwordVersion=1;const response=await s.call("/api/session/password",{method:"POST",data:{login:"florist.test",password:"test-only secure password",role:"owner"}});assert.equal(response.status,200);assert.equal((await response.json()).principal.role,"florist");const cookie=response.headers.get("set-cookie").split(";")[0];const tasks=(await (await s.call("/api/tasks",{cookie})).json()).tasks;assert.equal(tasks.length,1);assert.equal(tasks[0].id,"t1");assert.equal((await s.call("/api/tasks/t2/status",{method:"POST",cookie,data:{action:"start",version:0}})).status,403);a.passwordVersion++;assert.equal((await s.call("/api/me",{cookie})).status,401)});
test("password endpoint disabled until storage configured; login rate limit returns 429",async()=>{assert.equal((await setup().call("/api/session/password",{method:"POST",data:{}})).status,404);const s=setup(true);s.store.consumePasswordAttempt=async()=>false;assert.equal((await s.call("/api/session/password",{method:"POST",data:{login:"florist.test",password:"test-only secure password"}})).status,429)});

test("shift routes opt in, authenticate and use verified principal",async()=>{
 const events=[];
 const shiftService={overview:async p=>{events.push(p.id);return []},setShift:async(p,id,input)=>{events.push([p.id,id,input.action]);return {changed:true}},listOpenTasks:async()=>[],claim:async(p,id,input)=>{events.push([p.id,id,input.version]);return {id}}};
 const s=setup(false,shiftService);
 assert.equal((await s.call("/api/shifts")).status,401);
 assert.equal((await setup().call("/api/shifts")).status,404);
 const {cookie}=await s.login(1);
 assert.equal((await s.call("/api/shifts",{cookie})).status,200);
 assert.equal((await s.call("/api/shifts/f1",{method:"POST",cookie,data:{action:"open"},requestOrigin:"https://evil.invalid"})).status,403);
 assert.equal((await s.call("/api/shifts/f1",{method:"POST",cookie,data:{action:"open"}})).status,200);
 assert.equal((await s.call("/api/open-tasks/t1/claim",{method:"POST",cookie,data:{version:0}})).status,200);
 assert.deepEqual(events,["f1",["f1","f1","open"],["f1","t1",0]]);
});
