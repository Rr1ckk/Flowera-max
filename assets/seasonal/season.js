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
  // Apply the decoration only when both the stylesheet and artwork are available.
  const artwork={newyear:"assets/seasonal/newyear-garland.svg?v=2"}[id];
  if(!artwork)return;
  const link=document.createElement("link");
  link.rel="stylesheet";link.href="assets/seasonal/"+id+".css?v=2";
  let styleReady=false,artReady=false,failed=false,applied=false;
  const apply=()=>{
   if(failed||applied||!styleReady||!artReady)return;
   applied=true;
   const layer=document.createElement("div");
   layer.className="flowera-season-layer";layer.setAttribute("aria-hidden","true");layer.setAttribute("inert","");
   header.prepend(layer);header.dataset.season=id;
  };
  const fail=()=>{failed=true;link.remove();};
  const image=new Image();
  image.onload=()=>{artReady=true;apply();};
  image.onerror=fail;
  link.addEventListener("load",()=>{styleReady=true;apply();},{once:true});
  link.addEventListener("error",fail,{once:true});
  document.head.appendChild(link);
  image.src=artwork;
 }catch(error){/* The ordinary storefront remains available. */}
})();