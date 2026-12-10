(async () => {
 "use strict";
 function cityDate(now){
  const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Ulyanovsk",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));
  return p.year+"-"+p.month+"-"+p.day;
 }
 function selectTheme(now,preview,config){
  if(preview==="off")return "";
  if(preview==="newyear")return "newyear";
  if(!config||!["auto","off","newyear"].includes(config.mode))return "";
  if(config.mode==="off")return "";
  if(config.mode==="newyear")return "newyear";
  const today=cityDate(now);
  return /^\d{4}-\d{2}-\d{2}$/.test(config.from)&&/^\d{4}-\d{2}-\d{2}$/.test(config.through)&&today>=config.from&&today<=config.through?"newyear":"";
 }

 const holidayIds=["78126530","78126431","78030466","78128976","78130362"];
 function holidayItems(items,hidden){
  return holidayIds.map(id=>items.find(p=>String(p.productId)===id)).filter(p=>p&&p.isActive===true&&p.isArchived!==true&&!hidden.has(String(p.productId))&&typeof p.name==="string"&&p.name.trim()&&Array.isArray(p.images)&&p.images.some(u=>typeof u==="string"&&u.startsWith("https://")));
 }
 async function mountHolidayCollection(){
  const home=document.getElementById("home-shortcuts");
  if(!home||document.getElementById("newyearcollection"))return;
  const response=await fetch("./data/flowera-catalog-draft.json",{cache:"no-store"});
  if(!response.ok)return;
  const data=await response.json();
  if(!Array.isArray(data.products))return;
  const hidden=new Set((Array.isArray(data.hiddenProductIds)?data.hiddenProductIds:[]).map(String));
  const list=holidayItems(data.products,hidden);
  if(!list.length)return;
  const section=document.createElement("section");section.id="newyearcollection";section.setAttribute("aria-labelledby","newyear-title");
  const title=document.createElement("h2");title.id="newyear-title";title.textContent="Новогодняя коллекция ✳";
  const desc=document.createElement("p");desc.className="newyear-caption";desc.textContent="Праздничные цветы и композиции. Наличие и окончательную цену подтвердит флорист.";
  const track=document.createElement("div");track.className="shelf-track";track.setAttribute("aria-label","Новогодняя коллекция");
  for(const p of list){
   const approved=p.reviewStatus==="price_approved"&&Number(p.floweraPrice)>0&&Number.isFinite(Number(p.floweraPrice))&&typeof p.floweraCategory==="string"&&p.floweraCategory.length>0;
   const card=document.createElement(approved?"button":"a");card.className="shelf-card holiday-card";
   if(approved){card.type="button";card.addEventListener("click",()=>{if(typeof window.openProduct==="function")window.openProduct(String(p.productId));});}
   else {card.href="https://max.ru/id732811954585_bot";card.target="_blank";card.rel="noopener";card.setAttribute("aria-label","Уточнить цену: "+p.name);}
   const frame=document.createElement("span");frame.className="shelf-photo";
   const image=document.createElement("img");image.src=p.images.find(u=>typeof u==="string"&&u.startsWith("https://"));image.alt="";image.loading="lazy";image.addEventListener("error",()=>{frame.classList.add("image-missing");image.remove()},{once:true});frame.append(image);
   const name=document.createElement("span");name.className="shelf-card-name";name.textContent=p.name;
   const price=document.createElement("strong");price.className="shelf-card-price";price.textContent=approved?new Intl.NumberFormat("ru-RU").format(Number(p.floweraPrice))+" ₽":"Цена уточняется";
   card.append(frame,name,price);track.append(card);
  }
  const nav=document.createElement("div");nav.className="holiday-navigation";
  const hint=document.createElement("button");hint.type="button";hint.className="holiday-next";hint.textContent="Листайте →";hint.setAttribute("aria-label","Следующие новогодние букеты");
  const back=document.createElement("button");back.type="button";back.className="holiday-back hidden";back.textContent="←";back.setAttribute("aria-label","Предыдущие новогодние букеты");
  const refresh=()=>{const max=Math.max(0,track.scrollWidth-track.clientWidth);nav.classList.toggle("hidden",max<=2);back.classList.toggle("hidden",track.scrollLeft<=2);hint.disabled=track.scrollLeft>=max-2;hint.textContent=hint.disabled?"Все букеты":"Листайте →";};
  const move=direction=>{const first=track.firstElementChild;if(!first)return;const step=first.getBoundingClientRect().width+10;track.scrollBy({left:direction*step,behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth"});};
  hint.addEventListener("click",()=>move(1));back.addEventListener("click",()=>move(-1));track.addEventListener("scroll",refresh,{passive:true});
  nav.append(back,hint);
  const heading=document.createElement("div");heading.className="holiday-heading";
  const kicker=document.createElement("p");kicker.className="holiday-kicker";kicker.textContent="Праздничная подборка";
  const sparkle=document.createElement("span");sparkle.className="holiday-sparkle";sparkle.textContent="✦  ✧";sparkle.setAttribute("aria-hidden","true");
  heading.append(kicker,title,sparkle);section.append(heading,desc,nav,track);home.prepend(section);
  requestAnimationFrame(refresh);if(typeof ResizeObserver==="function")new ResizeObserver(refresh).observe(track);else window.addEventListener("resize",refresh);
 }

 try{
  const header=document.getElementById("homeheader");
  if(!header)return;
  const preview=new URLSearchParams(location.search).get("season");
  let config=null;
  if(preview!=="off"&&preview!=="newyear"){
   const response=await fetch("assets/seasonal/settings.json",{cache:"no-store"});
   if(!response.ok)return;
   config=await response.json();
  }
  const id=selectTheme(new Date(),preview,config);
  if(!id)return;
  if(id==="newyear")mountHolidayCollection().catch(()=>{});
  // Apply the decoration only when both the stylesheet and artwork are available.
  const artwork={newyear:"assets/seasonal/newyear-garland.svg?v=2"}[id];
  if(!artwork)return;
  const link=document.createElement("link");
  link.rel="stylesheet";link.href="assets/seasonal/"+id+".css?v=5";
  let styleReady=false,failed=false,applied=false;
  const apply=()=>{
   if(failed||applied||!styleReady)return;
   applied=true;
   const layer=document.createElement("div");
   layer.className="flowera-season-layer";layer.setAttribute("aria-hidden","true");layer.setAttribute("inert","");
   header.prepend(layer);header.dataset.season=id;
  };
  const fail=()=>{failed=true;link.remove();};
  link.addEventListener("load",()=>{styleReady=true;apply();},{once:true});
  link.addEventListener("error",fail,{once:true});
  document.head.appendChild(link);

 }catch(error){/* The ordinary storefront remains available. */}
})();