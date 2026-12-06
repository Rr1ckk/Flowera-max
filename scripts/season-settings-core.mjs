export function validateSeason(value){
 if(!value||typeof value!=="object"||Array.isArray(value)||!["auto","off","newyear"].includes(value.mode))throw Error("Некорректный режим оформления.");
 const date=s=>typeof s==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
 if(!date(value.from)||!date(value.through)||value.from>value.through)throw Error("Проверьте даты начала и окончания.");
 return {mode:value.mode,from:value.from,through:value.through};
}
export function prepareSeason(current,patch){
 const before=validateSeason(current),old=validateSeason(patch?.before),after=validateSeason(patch?.after);
 if(JSON.stringify(before)!==JSON.stringify(old))throw Error("Настройки уже изменились. Обновите страницу и повторите.");
 return {before,after,changed:JSON.stringify(before)!==JSON.stringify(after)};
}
