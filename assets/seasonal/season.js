(() => {
 "use strict";
 // Change mode to "off" to disable or "auto" for dates.
 const config={mode:"auto",themes:[{id:"newyear",from:"2026-12-05",until:"2027-01-15"}]};
 function cityDate(now){
  const p=Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Ulyanovsk",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now).map(x=>[x.type,x.value]));
  return p.year+"-"+p.month+"-"+p.day;
 }
 function selectTheme(now,preview){
  const valid=id=>config.themes.some(t=>t.id===id);
  if(preview==="off")return "";
  if(valid(preview))return preview;
  if(config.mode==="off")return "";
  if(valid(config.mode))return config.mode;
  if(config.mode!=="auto")return "";
  const today=cityDate(now);
  return config.themes.find(t=>today>=t.from&&today<t.until)?.id||"";
 }
 try{
  const header=document.getElementById("homeheader");
  if(!header)return;
  const id=selectTheme(new Date(),new URLSearchParams(location.search).get("season"));
  if(!id)return;
  const link=document.createElement("link");
  link.rel="stylesheet";link.href="assets/seasonal/"+id+".css?v=2";
  link.addEventListener("load",()=>{
   const layer=document.createElement("div");
   layer.className="flowera-season-layer";layer.setAttribute("aria-hidden","true");layer.setAttribute("inert","");
   header.prepend(layer);header.dataset.season=id;
  },{once:true});
  document.head.appendChild(link);
 }catch(error){/* The ordinary storefront remains available. */}
})();