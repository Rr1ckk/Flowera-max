import {DatabaseSync} from "node:sqlite";
import {lstatSync,realpathSync,openSync,closeSync,constants} from "node:fs";
import {isAbsolute,dirname,join} from "node:path";
import {can} from "./access-policy.mjs";

// Single-host adapter. Directory must be provisioned outside the public web root
// and checkout, owned by the service user, mode 0700. No in-memory fallback.
export function openPrivateStore(directory){
 if(typeof directory!=="string"||!isAbsolute(directory)||realpathSync(directory)!==directory)throw Error("Private directory must be an absolute real path");
 const dir=lstatSync(directory);
 if(!dir.isDirectory()||(dir.mode&0o077)!==0||(typeof process.getuid==="function"&&dir.uid!==process.getuid()))throw Error("Unsafe private directory");
 const file=join(directory,"flowera.sqlite");
 if(dirname(file)!==directory)throw Error("Invalid private directory");
 const fd=openSync(file,constants.O_CREAT|constants.O_RDWR|constants.O_NOFOLLOW,0o600);closeSync(fd);
 const stat=lstatSync(file);
 if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o077)!==0||(typeof process.getuid==="function"&&stat.uid!==process.getuid()))throw Error("Unsafe private database");
 const db=new DatabaseSync(file);
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,role TEXT NOT NULL CHECK(role IN ('owner','manager','florist')),login TEXT UNIQUE,maxId TEXT UNIQUE, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,accountId TEXT NOT NULL REFERENCES accounts(id),expiresAt INTEGER NOT NULL,authMethod TEXT NOT NULL,passwordVersion INTEGER);
 CREATE TABLE IF NOT EXISTS launches(hash TEXT PRIMARY KEY,expiresAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS attempts(login TEXT PRIMARY KEY,window INTEGER NOT NULL,count INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,assignedFloristId TEXT,data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,data TEXT NOT NULL);
 `);
 const one=(sql,...args)=>db.prepare(sql).get(...args);
 const all=(sql,...args)=>db.prepare(sql).all(...args);
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 const decode=row=>row?JSON.parse(row.data):undefined;
 const get=id=>decode(one("SELECT data FROM accounts WHERE id=?",id));
 const current=p=>{const a=get(p.id);return a?.active===true&&a.role===p.role?a:null};
 const owner=p=>!!current(p)&&p.role==="owner";
 const audit=e=>run("INSERT INTO audit(data) VALUES(?)",JSON.stringify(e));
 const atomic=fn=>{db.exec("BEGIN IMMEDIATE");try{const result=fn();db.exec("COMMIT");return result}catch(e){db.exec("ROLLBACK");throw e}};
 const saveAccount=a=>run("UPDATE accounts SET login=?,maxId=?,data=? WHERE id=?",a.login??null,a.maxId??null,JSON.stringify(a),a.id);
 const insert=a=>run("INSERT INTO accounts(id,role,login,maxId,data) VALUES(?,?,?,?,?)",a.id,a.role,a.login??null,a.maxId??null,JSON.stringify(a));
 const unique=a=>!one("SELECT id FROM accounts WHERE id<>? AND ((login IS NOT NULL AND login=?) OR (maxId IS NOT NULL AND maxId=?))",a.id,a.login??null,a.maxId??null);
 function session(x,method){
  run("DELETE FROM sessions WHERE expiresAt<=?",x.now);
  run("INSERT INTO sessions(hash,accountId,expiresAt,authMethod,passwordVersion) VALUES(?,?,?,?,?)",x.sessionHash,x.accountId,x.expiresAt,method,x.passwordVersion??null);return true;
 }
 return {
  close:()=>db.close(),
  hasOwner:()=>!!one("SELECT id FROM accounts WHERE role='owner'"),
  // Offline maintenance only. VACUUM INTO creates a consistent SQLite snapshot.
  snapshot:destination=>db.prepare("VACUUM INTO ?").run(destination),
  // Offline provisioning only; never expose as an HTTP endpoint.
  bootstrapOwner:a=>atomic(()=>{
   if(one("SELECT id FROM accounts LIMIT 1"))return false;
   if(a?.role!=="owner"||a.active!==true||a.version!==0||typeof a.id!=="string"||!a.id||(!a.maxId&&!a.passwordHash))throw Error("Invalid initial owner");
   insert(a);return true;
  }),
  findAccountById:get,
  findAccountByMaxId:id=>decode(one("SELECT data FROM accounts WHERE maxId=?",id)),
  findAccountByLogin:login=>decode(one("SELECT data FROM accounts WHERE login=?",login)),
  listAccountsFor:p=>owner(p)?all("SELECT data FROM accounts ORDER BY role,id").map(decode):[],
  commitAccountCreate:x=>atomic(()=>{
   const a=x.account;
   if(!owner(x.principal)||!["manager","florist"].includes(a.role)||!unique(a)||one("SELECT count(*) AS n FROM accounts WHERE role=?",a.role).n>=(a.role==="manager"?1:2))return false;
   insert(a);audit(x.event);return true;
  }),
  commitAccountChange:x=>atomic(()=>{
   const old=get(x.account.id),a=x.account;
   if(!owner(x.principal)||!old||old.role==="owner"||a.role!==old.role||old.version!==x.expectedVersion||a.version!==old.version+1||!unique(a))return false;
   saveAccount(a);
   if(x.revoke==="all")run("DELETE FROM sessions WHERE accountId=?",a.id);
   else if(x.revoke==="password")run("DELETE FROM sessions WHERE accountId=? AND authMethod='password'",a.id);
   audit(x.event);return true;
  }),
  consumeLaunchAndCreateSession:x=>atomic(()=>{
   const a=get(x.accountId);
   if(!a?.active||a.maxId!==x.expectedMaxId||x.replayExpiresAt<=x.now)return false;
   run("DELETE FROM launches WHERE expiresAt<=?",x.now);
   if(one("SELECT hash FROM launches WHERE hash=?",x.replayKey))return false;
   run("INSERT INTO launches(hash,expiresAt) VALUES(?,?)",x.replayKey,x.replayExpiresAt);
   return session(x,"max");
  }),
  consumePasswordAttempt:x=>atomic(()=>{
   const window=Math.floor(x.now/300);
   run("DELETE FROM attempts WHERE window<?",window-1);
   const global="*";
   const bump=key=>run("INSERT INTO attempts(login,window,count) VALUES(?,?,1) ON CONFLICT(login) DO UPDATE SET count=CASE WHEN window=excluded.window THEN count+1 ELSE 1 END,window=excluded.window",key,window);
   bump(global);if(one("SELECT count FROM attempts WHERE login=?",global).count>100)return false;
   bump(x.login);return one("SELECT count FROM attempts WHERE login=?",x.login).count<=8;
  }),
  createPasswordSession:x=>atomic(()=>{
   const a=get(x.accountId);
   if(!a?.active||a.role!==x.expectedRole||a.passwordVersion!==x.passwordVersion)return false;
   return session(x,"password");
  }),
  findSession:hash=>one("SELECT accountId,expiresAt,authMethod,passwordVersion FROM sessions WHERE hash=?",hash),
  deleteSession:hash=>run("DELETE FROM sessions WHERE hash=?",hash),
  listTasksFor:p=>!current(p)?[]:(p.role==="florist"?all("SELECT data FROM tasks WHERE assignedFloristId=?",p.id):all("SELECT data FROM tasks")).map(decode),
  findTask:id=>decode(one("SELECT data FROM tasks WHERE id=?",id)),
  commitTaskUpdate:x=>atomic(()=>{
   const a=current(x.principal),old=decode(one("SELECT data FROM tasks WHERE id=?",x.task.id));
   if(!a||!old||!can(x.principal,"tasks.ready",old)||old.version!==x.expectedVersion||old.assignedFloristId!==x.expectedAssignedFloristId||x.task.assignedFloristId!==old.assignedFloristId)return false;
   run("UPDATE tasks SET data=? WHERE id=?",JSON.stringify(x.task),old.id);audit(x.event);return true;
  })
 };
}
