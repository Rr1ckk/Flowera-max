(async () => {
 "use strict";
 async function mountHolidayCollection(config,holidayItems){
  const home=document.getElementById("home-shortcuts");
  if(!home||document.getElementById("newyearcollection"))return;
  const response=await fetch("./data/flowera-catalog-draft.json?v="+Date.now(),{cache:"no-store"});
  if(!response.ok)return;
  const data=await response.json();
  if(!Array.isArray(data.products))return;
  const hidden=new Set((Array.isArray(data.hiddenProductIds)?data.hiddenProductIds:[]).map(String));
  const list=holidayItems(data.products,hidden,config);
  if(!list.length)return;
  const section=document.createElement("section");section.id="newyearcollection";section.setAttribute("aria-labelledby","newyear-title");
  const title=document.createElement("h2");title.id="newyear-title";title.textContent="Новогодняя коллекция ✳";
  const desc=document.createElement("p");desc.className="newyear-caption";desc.textContent="Праздничные цветы и композиции. Наличие и окончательную цену подтвердит флорист.";
  const track=document.createElement("div");track.className="shelf-track";track.setAttribute("aria-label","Новогодняя коллекция");
  for(const p of list){
   const card=document.createElement("button");card.className="shelf-card holiday-card";card.type="button";card.addEventListener("click",()=>{if(typeof window.openProduct==="function")window.openProduct(String(p.productId));});
   const frame=document.createElement("span");frame.className="shelf-photo";
   const image=document.createElement("img");image.src=p.images.find(u=>typeof u==="string"&&u.startsWith("https://"));image.alt="";image.loading="lazy";image.addEventListener("error",()=>{const exhausted=()=>{frame.classList.add("image-missing");image.remove()};if(typeof window.retryStorefrontPhoto==="function")window.retryStorefrontPhoto(image,p.images,exhausted);else exhausted()});frame.append(image);
   const name=document.createElement("span");name.className="shelf-card-name";name.textContent=p.name;
   const price=document.createElement("strong");price.className="shelf-card-price";price.textContent=new Intl.NumberFormat("ru-RU").format(Number(p.floweraPrice))+" ₽";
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
  if(preview==="off")return;
  const {holidayEnabled,holidayItems}=await import("./holiday-policy.mjs?v=2");
  try{
   const response=await fetch("assets/seasonal/settings.json",{cache:"no-store"});
   if(response.ok)config=await response.json();
  }catch{/* Explicit preview still works without settings. */}
  if(!holidayEnabled(config,new Date(),preview))return;
  const id="newyear";
  mountHolidayCollection(config,holidayItems).catch(()=>{});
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
