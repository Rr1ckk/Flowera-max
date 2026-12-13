// Daily operational ledger. No real data, payment credentials, bank integration or persistence.
import {requirePermission} from "./access-policy.mjs";
export const amountFields=Object.freeze([
 "cashSales","cardSales","transferSales","marketplaceSales","salesRefunds",
 "cashReceived","moneyPaid","flowerPurchases","inventoryCostSold","writeOffCost","operatingCosts"
]);
const bad=()=>Object.assign(Error("Проверьте финансовые данные."),{code:"BAD_REQUEST"});
const cap=100000000000; // kopecks; safe integers and bounded monthly totals.
export function rublesToKopecks(raw){
 if(typeof raw!=="string"||!/^\d{1,9}(?:[.,]\d{1,2})?$/.test(raw.trim()))throw bad();
 const [r,k=""]=raw.trim().replace(",",".").split(".");
 const n=Number(r)*100+Number(k.padEnd(2,"0"));
 if(!Number.isSafeInteger(n)||n<0||n>cap)throw bad();
 return n;
}
export function validDay(day){
 if(typeof day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(day)||day<"2026-01-01"||day>"2100-12-31")return false;
 const d=new Date(day+"T00:00:00Z");
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===day;
}
export function cityDay(now=new Date()){
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Ulyanovsk",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(p=>[p.type,p.value]));
 return parts.year+"-"+parts.month+"-"+parts.day;
}
const validMoney=n=>Number.isSafeInteger(n)&&n>=0&&n<=cap;
export const defaultDailyTarget=700000;
export const validDailyTarget=n=>validMoney(n)&&n>0;
export const validPlanMonth=month=>typeof month==='string'&&validDay(month+'-01');
export function normalizeDaily(input,today=cityDay()){
 if(!input||typeof input!=="object"||Array.isArray(input)||!validDay(today)||!validDay(input.date)||input.date>today||
 Object.keys(input).some(k=>!["date","salesComplete","cashComplete","costsComplete","note",...amountFields].includes(k)))throw bad();
 const out={date:input.date};
 // Blank is unknown, never silently treated as zero. User may explicitly enter 0.
 for(const k of amountFields){
  const value=input[k]??null;
  if(value!==null&&!validMoney(value))throw bad();
  out[k]=value;
 }
 for(const k of ["salesComplete","cashComplete","costsComplete"]){
  if(input[k]!==undefined&&typeof input[k]!=="boolean")throw bad();
  out[k]=input[k]===true;
 }
 if(out.salesComplete&&["cashSales","cardSales","transferSales","marketplaceSales","salesRefunds"].some(k=>out[k]===null))throw bad();
 if(out.cashComplete&&["cashReceived","moneyPaid"].some(k=>out[k]===null))throw bad();
 if(out.costsComplete&&["inventoryCostSold","writeOffCost","operatingCosts"].some(k=>out[k]===null))throw bad();
 if(input.note!==undefined&&(typeof input.note!=="string"||input.note.length>500||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input.note)))throw bad();
 out.note=(input.note??"").trim();
 return out;
}
const salesFields=["cashSales","cardSales","transferSales","marketplaceSales","salesRefunds"];
const sumFields=(row,keys)=>keys.reduce((n,k)=>n+(row[k]??0),0);
export function dayMetrics(row,target=defaultDailyTarget){
 if(!validMoney(target)||target<=0)throw bad();
 const gross=sumFields(row,salesFields.slice(0,4));
 const revenue=gross-(row.salesRefunds??0);
 const revenueKnown=row.salesComplete===true&&salesFields.every(k=>validMoney(row[k]));
 const cashKnown=row.cashComplete===true&&["cashReceived","moneyPaid"].every(k=>validMoney(row[k]));
 const costsKnown=row.costsComplete===true&&["inventoryCostSold","writeOffCost","operatingCosts"].every(k=>validMoney(row[k]));
 return {revenue:revenueKnown?revenue:null,recordedRevenue:revenue,planPercent:revenueKnown?Math.round(revenue/target*100):null,
 cashReceived:row.cashReceived??null,moneyPaid:row.moneyPaid??null,cashNet:cashKnown?row.cashReceived-row.moneyPaid:null,
 flowerPurchases:row.flowerPurchases??null,writeOffCost:row.writeOffCost??null,
 operatingResult:revenueKnown&&costsKnown?revenue-sumFields(row,["inventoryCostSold","writeOffCost","operatingCosts"]):null};
}
export function periodMetrics(rows,{from,to,today=cityDay(),target=defaultDailyTarget}={}){
 if(!validDay(from)||!validDay(to)||!validDay(today)||from>to||to>today||!validMoney(target)||target<=0||!Array.isArray(rows))throw bad();
 const days=Math.round((Date.parse(to)-Date.parse(from))/86400000)+1;
 if(days>366)throw bad();
 const seen=new Set(),metrics=[];
 for(const raw of rows){
  const row=normalizeDaily(raw,today);
  if(row.date<from||row.date>to||seen.has(row.date))throw bad();
  seen.add(row.date);metrics.push(dayMetrics(row,target));
 }
 const full=key=>metrics.length===days&&metrics.every(m=>m[key]!==null);
 const total=key=>metrics.reduce((sum,m)=>sum+(m[key]??0),0);
 const revenue=full("revenue")?total("revenue"):null;
 return {days,enteredDays:metrics.length,revenue,recordedRevenue:total("recordedRevenue"),
 plan:days*target,planPercent:revenue===null?null:Math.round(revenue/(days*target)*100),
 cashNet:full("cashNet")?total("cashNet"):null,recordedCashNet:metrics.filter(m=>m.cashNet!==null).reduce((n,m)=>n+m.cashNet,0),
 operatingResult:full("operatingResult")?total("operatingResult"):null,
 recordedWriteOffCost:total("writeOffCost"),completeRevenueDays:metrics.filter(m=>m.revenue!==null).length,
 completeCashDays:metrics.filter(m=>m.cashNet!==null).length,completeResultDays:metrics.filter(m=>m.operatingResult!==null).length};
}
// Call only with a verified principal from a private server-side session.
// Persist via a private transactional adapter, never public catalog or browser storage.
export function prepareDailyWrite(principal,input,{expectedVersion,today=cityDay()}={}){
 requirePermission(principal,"finance.write");
 if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)throw bad();
 return {actorId:principal.id,expectedVersion,record:normalizeDaily(input,today)};
}
export function readFinancialSummary(principal,rows,period){
 requirePermission(principal,"finance.read");
 return periodMetrics(rows,period);
}
