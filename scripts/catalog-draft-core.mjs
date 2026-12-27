// Shared draft data only. No filesystem writes, publication or catalog mutation.
import {categories,validateDescriptionOverride} from './catalog-edit-core.mjs';
export const maxDraftBytes=65536;
export const maxDraftChanges=100;
const bad=()=>{throw Object.assign(Error('Invalid catalog draft'),{code:'BAD_REQUEST'})};
const plain=o=>o!==null&&typeof o==='object'&&Object.getPrototypeOf(o)===Object.prototype;
const exact=(o,keys)=>plain(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const validators={price:v=>Number.isSafeInteger(v)&&v>0,category:v=>categories.includes(v),hidden:v=>typeof v==='boolean',descriptionOverride:v=>{if(v===null)return true;try{validateDescriptionOverride(v);return true}catch{return false}}};
export function normalizeCatalogDraft(input){
 if(!exact(input,['baseCatalogSha','changes'])||typeof input.baseCatalogSha!=='string'||!/^[0-9a-f]{64}$/.test(input.baseCatalogSha)||!Array.isArray(input.changes)||input.changes.length>maxDraftChanges)bad();
 const ids=new Set(),changes=[];
 for(const change of input.changes){
  if(!exact(change,['id','before','after'])||typeof change.id!=='string'||!/^[1-9]\d{0,19}$/.test(change.id)||ids.has(change.id)||!plain(change.before)||!plain(change.after))bad();
  const keys=Object.keys(change.before).sort();
  if(!keys.length||!exact(change.after,keys)||!keys.every(k=>Object.hasOwn(validators,k)))bad();
  const before={},after={};
  for(const key of keys){
   const b=change.before[key],a=change.after[key];
   if(!validators[key](b)||!validators[key](a)||b===a)bad();
   before[key]=b;after[key]=a;
  }
  ids.add(change.id);changes.push({id:change.id,before,after});
 }
 const draft={baseCatalogSha:input.baseCatalogSha,changes};
 if(Buffer.byteLength(JSON.stringify(draft),'utf8')>maxDraftBytes)bad();
 return draft;
}
