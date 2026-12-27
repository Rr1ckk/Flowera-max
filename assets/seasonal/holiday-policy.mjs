// Shared selection for the home shelf, storefront and both feeds. Presentation only.
const categories=new Set(["Авторские букеты","Монобукеты","Свадебные букеты","Композиции","Цветы поштучно","Открытки"]);
const seasonalSource=new Set(["41/129","41/452","41/465","41/512"]);
const normalize=v=>String(v??"").toLowerCase().replaceAll("ё","е");
export function holidayEnabled(settings,now=new Date(),preview=""){
  if(preview==="off")return false;
  if(preview==="newyear")return true;
  if(settings?.mode==="newyear")return true;
  if(settings?.mode!=="auto"||!/^\d{4}-\d{2}-\d{2}$/.test(settings.from)||!/^\d{4}-\d{2}-\d{2}$/.test(settings.through))return false;
  const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Ulyanovsk",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));
  const today=p.year+"-"+p.month+"-"+p.day;
  return today>=settings.from&&today<=settings.through;
}
function seasonalRank(p){
  const name=normalize(p.name),text=name+" "+normalize(p.description);
  const source=String(p.sourceCategoryId)+"/"+String(p.sourceSubCategoryId);
  if(source==="41/465"||/(?:^|[^а-я])(?:елочк|елк|ель(?:$|[^а-я]))/u.test(text))return 0;
  if(/нобилис/u.test(text))return 1;
  if(/амариллис/u.test(text))return 2;
  if(seasonalSource.has(source)||/новогод|нов(?:ый|ого|ому|ым) год|рождествен|(?:^|[^а-я])нг(?:$|[^а-я])/u.test(text))return 3;
  // Winter names count; ordinary care descriptions that mention winter do not.
  if(/зимн|(?:^|[^а-я])зима(?:$|[^а-я])/u.test(name))return 4;
  return Infinity;
}
export function holidayItems(items,hidden=new Set(),settings={}){
  const excluded=new Set((Array.isArray(settings?.excludedProductIds)?settings.excludedProductIds:[]).map(String));
  // Owner-selected featured items are ranked only after the normal eligibility filter.
  const preferred=new Map((Array.isArray(settings?.preferredProductIds)?settings.preferredProductIds:[]).map((id,index)=>[String(id),index]));
  const preferredRank=p=>preferred.get(String(p.productId))??Number.MAX_SAFE_INTEGER;
  const seen=new Set();
  return (Array.isArray(items)?items:[]).filter(p=>{
    const id=String(p?.productId??"");
    const ok=/^\d+$/.test(id)&&!seen.has(id)&&!hidden.has(id)&&!excluded.has(id)&&p.isActive===true&&p.isArchived!==true&&
      p.reviewStatus==="price_approved"&&Number.isFinite(Number(p.floweraPrice))&&Number(p.floweraPrice)>0&&categories.has(p.floweraCategory)&&
      typeof p.name==="string"&&p.name.trim()&&Array.isArray(p.images)&&p.images.some(u=>typeof u==="string"&&u.startsWith("https://"))&&
      Number.isFinite(seasonalRank(p));
    if(ok)seen.add(id);
    return ok;
  }).sort((a,b)=>preferredRank(a)-preferredRank(b)||seasonalRank(a)-seasonalRank(b));
}
export function holidayPriority(items,hidden,settings,now=new Date(),preview=""){
  return holidayEnabled(settings,now,preview)?holidayItems(items,hidden,settings).map(p=>String(p.productId)):[];
}
