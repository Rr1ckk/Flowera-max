// Server-side authorization policy. This is not authentication.
// principal MUST come from a verified server-side session and trusted account store.
// Never construct a principal from a role or ID supplied by the browser.
const ownerOnly=new Set(["accounts.manage","integrations.manage","backups.manage","security.manage","ownership.transfer"]);
const business=new Set(["orders.read","orders.manage","orders.assign","orders.customerContacts","catalog.read","catalog.edit","catalog.price","catalog.visibility","season.manage","finance.read","finance.write","marketing.read","payroll.read","payroll.manage","history.read","history.restore"]);
const work=new Set(["tasks.read","tasks.photo","tasks.ready"]);
export function can(principal,action,resource){
 if(!principal||typeof principal.id!=="string"||!principal.id.trim()||principal.active!==true||!["owner","manager","florist"].includes(principal.role))return false;
 if(ownerOnly.has(action))return principal.role==="owner";
 if(business.has(action))return principal.role==="owner"||principal.role==="manager";
 if(work.has(action)){
  if(principal.role==="owner"||principal.role==="manager")return true;
  return !!resource&&typeof resource.assignedFloristId==="string"&&resource.assignedFloristId===principal.id;
 }
 return false;
}
export function requirePermission(principal,action,resource){
 if(!can(principal,action,resource)){
  const error=new Error("Доступ запрещён.");error.code="FORBIDDEN";throw error;
 }
}
// Whitelist fields for the florist's task response, not the entire order.
// Call only with an order/task read from a trusted source, never client-supplied data.
export function floristTask(principal,task){
 requirePermission(principal,"tasks.read",task);
 return {
  id:task.id,
  assignedFloristId:task.assignedFloristId,
  title:task.title,
  composition:task.composition,
  quantity:task.quantity,
  referenceImage:task.referenceImage,
  dueAt:task.dueAt,
  assemblyNote:task.assemblyNote,
  status:task.status,
  version:task.version,
  finishedPhoto:task.finishedPhoto
 };
}
