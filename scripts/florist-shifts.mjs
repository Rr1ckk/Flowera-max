import {randomUUID} from "node:crypto";
import {floristTask} from "./access-policy.mjs";

const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(v);
const fail=(code,message)=>Object.assign(Error(message),{code});
const deny=()=>fail("FORBIDDEN","Доступ запрещён.");
const conflict=()=>fail("CONFLICT","Данные изменились. Обновите экран.");
const bad=()=>fail("BAD_REQUEST","Некорректные данные.");
const roles=["owner","manager","florist"];
const manager=a=>["owner","manager"].includes(a.role);
const enabled=a=>a?.active===true&&validId(a.id)&&roles.includes(a.role);
const stamp=now=>{if(!(now instanceof Date)||!Number.isFinite(now.getTime()))throw bad();return now.toISOString()};
function keys(input,allowed){if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)))throw bad()}
async function actor(tx,p){
 if(!enabled(p))throw deny();
 const a=await tx.account(p.id);
 if(!enabled(a)||a.id!==p.id||a.role!==p.role)throw deny();
 return a;
}
const activeFor=(shift,id)=>shift?.employeeId===id&&validId(shift.id)&&shift.endedAt===null;
const shiftView=s=>({id:s.id,employeeId:s.employeeId,startedAt:s.startedAt,endedAt:s.endedAt});
const pendingView=t=>({id:t.id,title:t.title,composition:t.composition,quantity:t.quantity,referenceImage:t.referenceImage,dueAt:t.dueAt,assemblyNote:t.assemblyNote,status:t.status,version:t.version});
const isOpen=t=>t?.status==="open"&&t.assignedFloristId===null&&validId(t.id)&&Number.isSafeInteger(t.version)&&t.version>=0;

// Adapter contract: transaction is serializable, rolls back on failure and
// retries conflicts safely. Read account, active shift, task, unfinished count
// and write state/audit in the SAME transaction. Never use browser role/clock.
// An open shift is unique per employee. No in-memory production adapter.
export function createShiftService({store,clock=()=>new Date(),makeId=randomUUID}){
 if(typeof store?.transaction!=="function")throw Error("Transactional private store required");
 return {
  async overview(principal){
   return store.transaction(async tx=>{
    const a=await actor(tx,principal);
    const staff=manager(a)?await tx.floristAccounts():[a];
    const result=[];
    for(const employee of staff){
     if(employee?.role!=="florist"||!validId(employee.id))continue;
     const s=await tx.activeShift(employee.id);
     if(s&&!activeFor(s,employee.id))throw conflict();
     if(!employee.active&&!s)continue;
     result.push({employeeId:employee.id,name:typeof employee.name==="string"?employee.name:"Флорист",active:employee.active===true,shift:s?shiftView(s):null});
    }
    return result;
   });
  },
  async setShift(principal,employeeId,input){
   if(!validId(employeeId))throw bad();
   keys(input,["action","shiftId","confirmUnfinished"]);
   if(!["open","close"].includes(input.action))throw bad();
   if(input.action==="open"&&(Object.hasOwn(input,"shiftId")||Object.hasOwn(input,"confirmUnfinished")))throw bad();
   if(input.action==="close"&&(!validId(input.shiftId)||(Object.hasOwn(input,"confirmUnfinished")&&typeof input.confirmUnfinished!=="boolean")))throw bad();
   const at=stamp(clock());
   // Stable ID across storage transaction retries.
   const newId=input.action==="open"?makeId():null;
   if(newId!==null&&!validId(newId))throw bad();
   return store.transaction(async tx=>{
    const a=await actor(tx,principal);
    if(!manager(a)&&(a.role!=="florist"||a.id!==employeeId))throw deny();
    const employee=await tx.account(employeeId);
    if(!employee||employee.id!==employeeId||employee.role!=="florist"||(!employee.active&&input.action==="open"))throw deny();
    const current=await tx.activeShift(employeeId);
    if(current&&!activeFor(current,employeeId))throw conflict();
    if(input.action==="open"){
     if(current)return {shift:shiftView(current),changed:false};
     const shift={id:newId,employeeId,startedAt:at,endedAt:null,openedBy:a.id,closedBy:null};
     await tx.insertShift(shift);
     await tx.audit({action:"shift.open",actorId:a.id,employeeId,shiftId:shift.id,at});
     return {shift:shiftView(shift),changed:true};
    }
    if(!current||current.id!==input.shiftId)throw conflict();
    const unfinished=await tx.unfinishedCount(employeeId);
    if(!Number.isSafeInteger(unfinished)||unfinished<0)throw Error("Invalid unfinished count");
    if(unfinished>0&&input.confirmUnfinished!==true)return {shift:shiftView(current),changed:false,warning:"UNFINISHED_TASKS",unfinished};
    if(at<current.startedAt)throw conflict();
    const closed={...current,endedAt:at,closedBy:a.id};
    await tx.closeShift(closed);
    await tx.audit({action:"shift.close",actorId:a.id,employeeId,shiftId:closed.id,unfinished,at});
    return {shift:shiftView(closed),changed:true,unfinished};
   });
  },
  async listOpenTasks(principal){
   return store.transaction(async tx=>{
    const a=await actor(tx,principal);
    if(!manager(a)&&!activeFor(await tx.activeShift(a.id),a.id))return [];
    return (await tx.openTasks()).filter(isOpen).map(pendingView);
   });
  },
  async claim(principal,taskId,input){
   if(!validId(taskId))throw bad();
   keys(input,["version"]);
   if(!Number.isSafeInteger(input.version)||input.version<0)throw bad();
   const at=stamp(clock());
   return store.transaction(async tx=>{
    const a=await actor(tx,principal);
    if(a.role!=="florist"||!activeFor(await tx.activeShift(a.id),a.id))throw deny();
    const task=await tx.task(taskId);
    if(!isOpen(task)||task.id!==taskId||task.version!==input.version)throw conflict();
    const updated={...task,assignedFloristId:a.id,status:"assigned",version:task.version+1,updatedAt:at};
    await tx.updateTask(updated);
    await tx.audit({action:"task.claim",actorId:a.id,taskId,at,version:updated.version});
    return floristTask(a,updated);
   });
  }
 };
}
// Resolve notification candidates from trusted current records, not login state.
// Caller must recheck active account + shift at dispatch, not just enqueue time.
export function onDutyFloristIds(accounts,shifts){
 const activeIds=new Set(shifts.filter(s=>activeFor(s,s.employeeId)).map(s=>s.employeeId));
 return [...new Set(accounts.filter(a=>enabled(a)&&a.role==="florist"&&activeIds.has(a.id)).map(a=>a.id))].sort();
}
