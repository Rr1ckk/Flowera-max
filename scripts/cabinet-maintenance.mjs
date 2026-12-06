import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {lstatSync,mkdtempSync,renameSync,rmSync,chmodSync,existsSync} from "node:fs";
import {openPrivateStore} from "./private-store.mjs";
import {privatePath} from "./cabinet-runtime.mjs";
import {hashPassword,normalizeLogin} from "./password-auth.mjs";

export async function provisionOwner(store,input){
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!["name","login","password","maxId"].includes(k)))throw Error("Invalid owner input");
 if(typeof input.name!=="string"||!input.name.trim()||input.name.trim().length>80||/[\x00-\x1f\x7f]/.test(input.name))throw Error("Invalid owner name");
 if(store.hasOwner())return false;
 const login=input.login==null?null:normalizeLogin(input.login);
 const maxId=input.maxId??null;
 if(input.login!=null&&!login||maxId!==null&&(typeof maxId!=="string"||!/^[1-9][0-9]{0,15}$/.test(maxId)||!Number.isSafeInteger(Number(maxId))))throw Error("Invalid owner identity");
 if((login!==null)!==(input.password!=null)||!login&&!maxId)throw Error("Provide login and password together or confirmed MAX ID");
 const passwordHash=login?await hashPassword(input.password):null;
 return store.bootstrapOwner({id:randomUUID(),name:input.name.trim(),role:"owner",active:true,version:0,maxId,login,passwordHash,passwordVersion:passwordHash?1:0});
}
export function backupDatabase(store,directory,now=new Date()){
 privatePath(directory);
 const stat=lstatSync(directory);
 if(!stat.isDirectory()||(stat.mode&0o077)!==0||(typeof process.getuid==="function"&&stat.uid!==process.getuid()))throw Error("Unsafe backup directory");
 const tmp=mkdtempSync(join(directory,".snapshot-"));
 try{
  const path=join(tmp,"snapshot.sqlite");
  store.snapshot(path);chmodSync(path,0o600);
  // Restoring a snapshot must never revive an old session.
  const copy=new DatabaseSync(path);
  try{copy.exec("PRAGMA secure_delete=ON; DELETE FROM sessions; VACUUM;");if(copy.prepare("PRAGMA integrity_check").get().integrity_check!=="ok")throw Error("Invalid snapshot")}finally{copy.close()}
  const target=join(directory,"flowera-"+now.toISOString().replace(/[:.]/g,"-")+"-"+randomUUID()+".sqlite");
  if(existsSync(target))throw Error("Backup target exists");
  renameSync(path,target);
  return target;
 }finally{rmSync(tmp,{recursive:true,force:true})}
}
async function readInput(){
 const parts=[];let size=0;
 for await(const part of process.stdin){size+=part.length;if(size>4096)throw Error("Invalid owner input");parts.push(part)}
 return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
async function main(){
 process.umask(0o077);
 const command=process.argv[2];
 if(!["init-owner","backup"].includes(command)||process.argv.length!==3)throw Error("Use init-owner or backup");
 const directory=privatePath(process.env.FLOWERA_PRIVATE_DIR);
 const store=openPrivateStore(directory);
 try{
  if(command==="init-owner"){
   if(process.stdin.isTTY)throw Error("Supply protected JSON via standard input, not command line");
   if(!await provisionOwner(store,await readInput()))throw Error("Owner already exists");
   console.log("Owner initialized.");
  }else{
   if(!store.hasOwner())throw Error("Owner missing");
   const backupDir=privatePath(process.env.FLOWERA_BACKUP_DIR);
   if(backupDir===directory)throw Error("Use a separate backup directory");
   backupDatabase(store,backupDir);
   console.log("Private database snapshot created.");
  }
 }finally{store.close()}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 try{await main()}catch{console.error("Maintenance failed. Check command, private configuration and input; no secret values logged.");process.exitCode=1}
}
