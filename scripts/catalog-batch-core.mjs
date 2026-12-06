import { editProduct } from "./catalog-edit-core.mjs";
export function editBatch(catalog,changes){
 if(!Array.isArray(changes)||changes.length<1||changes.length>100)throw new Error("Пакет должен содержать от 1 до 100 товаров.");
 const seen=new Set();let next=catalog;const results=[];
 for(const change of changes){
  if(!change||typeof change!=="object"||Array.isArray(change))throw new Error("Некорректная запись.");
  const {id,oldPrice,oldCategory,price,category}=change;
  const key=String(id??"");
  if(seen.has(key))throw new Error("Повтор товара: "+key);seen.add(key);
  const old=next.products.find(p=>String(p.productId)===key);
  if(!old)throw new Error("Товар не найден: "+key);
  if(!Number.isSafeInteger(oldPrice)||typeof oldCategory!=="string")throw new Error("Не указана исходная цена или категория: "+key);
  if(Number(old.floweraPrice)!==oldPrice||old.floweraCategory!==oldCategory)throw new Error("Товар уже изменился: "+old.name+". Обновите список и повторите.");
  const result=editProduct(next,{id:key,price,category});next=result.catalog;
  if(result.changed)results.push({id:key,name:old.name,before:{price:old.floweraPrice,category:old.floweraCategory},after:{price:result.after.floweraPrice,category:result.after.floweraCategory}});
 }
 return {catalog:next,results};
}
