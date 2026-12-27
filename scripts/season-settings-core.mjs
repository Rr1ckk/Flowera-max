export function validateSeason(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||!["auto","off","newyear"].includes(value.mode))throw Error("Некорректный режим оформления.");
 const date=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
 if(!date(value.from)||!date(value.through)||value.from>value.through)throw Error("Проверьте даты начала и окончания.");
 return {mode:value.mode,from:value.from,through:value.through};
}
const own=(o,k)=>Object.hasOwn(o,k);
const idList=value=>{
 if(!Array.isArray(value)||value.length>250)throw Error("Некорректный список товаров.");
 const ids=value.map(id=>typeof id==="string"?id:Number.isSafeInteger(id)?String(id):"");
 if(ids.some(id=>!/^\d{1,20}$/.test(id)||/^0+$/.test(id))||new Set(ids).size!==ids.length)throw Error("Некорректный список товаров.");
 return ids;
};
export function seasonSnapshot(value){
 const theme=validateSeason(value);
 const excludedProductIds=idList(own(value,"excludedProductIds")?value.excludedProductIds:[]);
 const preferredProductIds=idList(own(value,"preferredProductIds")?value.preferredProductIds:[]);
 if(preferredProductIds.some(id=>excludedProductIds.includes(id)))throw Error("Товар не может быть одновременно исключён и закреплён.");
 return {...theme,excludedProductIds,preferredProductIds};
}
const themeKeys=["mode","from","through"],selectionKeys=["excludedProductIds","preferredProductIds"];
function patchMode(value){
 validateSeason(value);
 const keys=Object.keys(value);
 if(keys.length===3&&themeKeys.every(k=>own(value,k)))return "theme";
 if(keys.length===5&&[...themeKeys,...selectionKeys].every(k=>own(value,k)))return "selection";
 throw Error("Некорректный пакет настроек.");
}
export function prepareSeason(current,patch){
 if(!patch||Object.keys(patch).length!==2||!own(patch,"before")||!own(patch,"after"))throw Error("Некорректный пакет настроек.");
 const mode=patchMode(patch.before);
 if(mode!==patchMode(patch.after))throw Error("Неполный пакет настроек.");
 const snapshot=seasonSnapshot(current);
 const check=mode==="theme"?validateSeason:seasonSnapshot;
 const before=check(current),old=check(patch.before),next=check(patch.after);
 if(JSON.stringify(before)!==JSON.stringify(old))throw Error("Настройки уже изменились. Обновите страницу и повторите.");
 // Legacy appearance-only packets must never erase selections or unknown future settings.
 const changed=JSON.stringify(before)!==JSON.stringify(next);
 const after=changed?{...current,...next}:{...current};
 if(mode==="theme"&&JSON.stringify(seasonSnapshot(after))!==JSON.stringify({...snapshot,...next}))throw Error("Настройки подборки изменились.");
 return {before:{...current},after,changed};
}
