import {can,requirePermission,floristTask} from "./access-policy.mjs";

// Pure task operations for the future private API. The adapter must supply
// a verified principal and load the task from trusted storage.
export function listTasks(principal,tasks){
 if(!principal||principal.active!==true||!["owner","manager","florist"].includes(principal.role)||typeof principal.id!=="string"||!principal.id.trim())requirePermission(principal,"tasks.read");
 if(!Array.isArray(tasks))throw Error("Некорректный список задач.");
 return tasks.filter(task=>can(principal,"tasks.read",task)).map(task=>floristTask(principal,task));
}
export function updateTask(principal,task,command,now=new Date()){
 if(!task||typeof task!=="object")throw Error("Задача не найдена.");
 const action=command?.action;
 // Only a whitelisted transition, never arbitrary object updates.
 if(action!=="start"&&action!=="ready")throw Error("Неизвестное действие.");
 requirePermission(principal,"tasks.ready",task);
 if(!Number.isSafeInteger(task.version)||task.version<0||command.version!==task.version){
  const e=new Error("Задача уже изменилась. Обновите список.");e.code="CONFLICT";throw e;
 }
 const status=action==="start"?"assembling":"ready";
 if((action==="start"&&task.status!=="assigned")||(action==="ready"&&task.status!=="assembling"))throw Error("Недопустимый переход.");
 const updated={...task,status,version:task.version+1,updatedAt:now.toISOString()};
 return {task:updated, event:{taskId:task.id,actorId:principal.id,action,from:task.status,to:status,at:updated.updatedAt}};
}
// No photo URL accepted directly from an untrusted browser.
// The authenticated upload adapter must validate image content and provide
// a private-storage reference. Photo bytes are not handled by this module.
export function attachPhoto(principal,task,{version,photoRef},now=new Date()){
 requirePermission(principal,"tasks.photo",task);
 if(!Number.isSafeInteger(task.version)||version!==task.version){const e=new Error("Задача уже изменилась.");e.code="CONFLICT";throw e}
 if(!["assembling","ready"].includes(task.status))throw Error("Сначала начните сборку.");
 if(typeof photoRef!=="string"||!/^task-photos\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(photoRef)||photoRef.split("/")[1]!==String(task.id))throw Error("Некорректная ссылка на фото задачи.");
 const updated={...task,finishedPhoto:photoRef,version:task.version+1,updatedAt:now.toISOString()};
 return {task:updated,event:{taskId:task.id,actorId:principal.id,action:"photo",at:updated.updatedAt}};
}
