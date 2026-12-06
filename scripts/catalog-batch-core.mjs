import { editProduct, hiddenIds, categories } from "./catalog-edit-core.mjs";
export function editBatch(catalog,changes){
 if(!Array.isArray(changes)||changes.length<1||changes.length>100)throw new Error("Пакет должен содержать от 1 до 100 товаров.");
 const seen=new Set();let next=catalog;const results=[];
 for(const change of changes){
  if(!change||typeof change!=="object"||Array.isArray(change))throw new Error("Некорректная запись.");
  const {id,oldPrice,oldCategory,price,category,oldHidden,hidden}=change;
  const key=String(id??"");
  if(seen.has(key))throw new Error("Повтор товара: "+key);seen.add(key);
  const old=next.products.find(p=>String(p.productId)===key);
  if(!old)throw new Error("Товар не найден: "+key);
  if(!Number.isSafeInteger(oldPrice)||typeof oldCategory!=="string")throw new Error("Не указана исходная цена или категория: "+key);
  if(Number(old.floweraPrice)!==oldPrice||old.floweraCategory!==oldCategory)throw new Error("Товар уже изменился: "+old.name+". Обновите список и повторите.");
  if(hidden!==undefined&&(typeof hidden!=="boolean"||typeof oldHidden!=="boolean"))throw new Error("Укажите исходную и новую доступность товара: "+key);
  if(oldHidden!==undefined&&(typeof oldHidden!=="boolean"||hiddenIds(next).has(key)!==oldHidden))throw new Error("Доступность товара уже изменилась: "+old.name);
  const result=editProduct(next,{id:key,price,category,hidden});next=result.catalog;
  if(result.changed)results.push({id:key,name:old.name,before:{price:old.floweraPrice,category:old.floweraCategory,hidden:result.wasHidden},after:{price:result.after.floweraPrice,category:result.after.floweraCategory,hidden:result.isHidden}});
 }
 if(changes.some(c=>c.hidden===true)){
  const ids=hiddenIds(next);
  if(!next.products.some(p=>p.isActive===true&&p.isArchived!==true&&p.reviewStatus==="price_approved"&&Number(p.floweraPrice)>0&&categories.includes(p.floweraCategory)&&Array.isArray(p.images)&&p.images.some(u=>typeof u==="string"&&/^https:\/\//i.test(u))&&!ids.has(String(p.productId))))throw new Error("Нельзя скрыть все доступные товары. Оставьте хотя бы один букет на витрине.");
 }
 return {catalog:next,results};
}
