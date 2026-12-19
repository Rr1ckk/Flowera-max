// Only an explicit, published override is authoritative. Never infer one from
// the existing source description. Both XML feeds cap descriptions at 3000.
export function validateDescriptionOverride(value){
  if(typeof value!=="string" || !value.trim() || value.length>3000 ||
      /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u.test(value))
    throw new Error("Invalid manual description override");
  return value;
}
export const categories=["Авторские букеты","Монобукеты","Свадебные букеты","Композиции","Цветы поштучно","Открытки"];
export function hiddenIds(catalog){return new Set((Array.isArray(catalog?.hiddenProductIds)?catalog.hiddenProductIds:[]).map(String).filter(id=>/^\d+$/.test(id)))}
export function editProduct(catalog,{id,price="",category="",hidden}){
 id=String(id??"").trim();price=String(price??"").trim();category=String(category??"").trim();
 if(!/^\d+$/.test(id))throw new Error("Введите ID товара цифрами.");
 if(hidden!==undefined&&typeof hidden!=="boolean")throw new Error("Некорректная доступность товара.");
 if(!price&&!category&&hidden===undefined)throw new Error("Укажите новую цену, категорию или доступность.");
 if(price&&(!/^\d+$/.test(price)||!Number.isSafeInteger(Number(price))||Number(price)<=0))throw new Error("Цена должна быть целым положительным числом в рублях.");
 if(category&&!categories.includes(category))throw new Error("Категория не поддерживается каталогом.");
 if(!catalog||!Array.isArray(catalog.products))throw new Error("Некорректный каталог.");
 const matches=catalog.products.filter(p=>String(p.productId)===id);
 if(matches.length!==1)throw new Error("Товар не найден или ID не уникален.");
 const old=matches[0];
 if(old.isActive!==true||old.isArchived===true)throw new Error("Товар не активен на Flowwow.");
 // Do not approve new or unreviewed offers as a side effect of editing.
 if(old.reviewStatus!=="price_approved")throw new Error("Сначала согласуйте новый товар.");
 const next={...old};
 if(price){next.floweraPrice=Number(price);next.priceMode="manual_approved";next.priceSource="manual_approved";}
 if(category)next.floweraCategory=category;
 if(!categories.includes(next.floweraCategory)||!Number.isFinite(Number(next.floweraPrice))||Number(next.floweraPrice)<=0)throw new Error("У товара должна быть согласованная цена и категория.");
 const ids=hiddenIds(catalog),wasHidden=ids.has(id);
 if(hidden===true)ids.add(id);else if(hidden===false)ids.delete(id);
 const isHidden=ids.has(id);
 const changed=JSON.stringify(old)!==JSON.stringify(next)||wasHidden!==isHidden;
 return {catalog:{...catalog,products:catalog.products.map(p=>p===old?next:p),...(hidden!==undefined?{hiddenProductIds:[...ids]}:{})},before:old,after:next,wasHidden,isHidden,changed};
}
