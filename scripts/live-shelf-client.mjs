const $=id=>document.getElementById(id);
const api="/cabinet/live-shelf/api";
const status=$("live-status"),form=$("live-form");
let photo=null,preview=null,selection=0,busy=false,pending=null;
const message=(text)=>{status.textContent=text};
function setLocked(value){for(const input of form.elements)input.disabled=value;}
async function prepare(file){
 if(!file||file.size>24*1024*1024)throw Error("PHOTO");
 const url=URL.createObjectURL(file);
 try{
  const img=new Image();img.src=url;await img.decode();
  if(!img.naturalWidth||!img.naturalHeight||img.naturalWidth*img.naturalHeight>48000000)throw Error("PHOTO");
  const scale=Math.min(1,1000/Math.max(img.naturalWidth,img.naturalHeight));
  const canvas=document.createElement("canvas");
  canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
  const ctx=canvas.getContext("2d");ctx.fillStyle="#fffaf2";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
  for(const q of [.82,.65,.45]){
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",q));
   if(blob&&blob.size<=1024*1024)return blob;
  }
  throw Error("PHOTO");
 }finally{URL.revokeObjectURL(url);}
}
for(const id of ["live-camera","live-file"])$(id).addEventListener("change",async event=>{
 const stamp=++selection;
 const file=event.target.files[0];if(!file)return;
 photo=null;pending=null;$("live-preview").hidden=true;
 if(preview)URL.revokeObjectURL(preview);
 message("Готовим фото…");
 try{
  const blob=await prepare(file);if(stamp!==selection)return;
  photo=blob;preview=URL.createObjectURL(blob);$("live-preview").src=preview;$("live-preview").hidden=false;message("Фото готово.");
 }catch{if(stamp===selection)message("Не удалось открыть фото. Попробуйте JPEG или PNG.")}
});
async function request(body,type){
 const response=await fetch(api,{method:"POST",credentials:"same-origin",headers:{"Content-Type":type},body,cache:"no-store"});
 const data=await response.json();
 if(!response.ok)throw Object.assign(new Error("REQUEST"),{code:data.error});
 return data;
}
form.addEventListener("submit",async e=>{
 e.preventDefault();if(busy)return;
 if(!photo){message("Сначала добавьте фото букета.");return}
 busy=true;setLocked(true);message("Публикуем…");
 try{
  if(!pending)pending={key:crypto.randomUUID(),name:$("live-name").value.trim(),price:Math.round(Number($("live-price").value)*100),quantity:Number($("live-quantity").value)};
  if(!pending.photoKey)pending.photoKey=(await request(photo,"image/jpeg")).photoKey;
  await request(JSON.stringify({action:"publish",...pending}),"application/json");
  pending=null;photo=null;form.reset();$("live-preview").hidden=true;if(preview)URL.revokeObjectURL(preview);preview=null;
  message("Букет опубликован.");await refresh();
 }catch{message("Не удалось подтвердить публикацию. Повторите с теми же данными.");}
 finally{busy=false;setLocked(false);if(pending)for(const id of ["live-camera","live-file","live-name","live-price","live-quantity"])$(id).disabled=true;}
});
const saleKeys=new Map();
function button(label,fn){const b=document.createElement("button");b.type="button";b.textContent=label;b.addEventListener("click",fn);return b;}
async function refresh(){
 const list=$("live-list"),info=$("live-list-status");
 try{
  const res=await fetch(api,{credentials:"same-origin",cache:"no-store"});if(!res.ok)throw Error();const data=await res.json();
  list.replaceChildren();info.textContent=data.items.length?"":"Пока нет готовых букетов.";
  for(const item of data.items){
   const article=document.createElement("article"),name=document.createElement("h3"),img=document.createElement("img"),detail=document.createElement("p");
   article.className="fl-card";name.textContent=item.name;img.src=item.image;img.alt=item.name;img.width=120;img.loading="lazy";
   detail.textContent=(item.price/100).toLocaleString("ru-RU")+" ₽ · "+item.available+" шт.";
   async function mutate(action){
    if(article.dataset.busy)return;
    if(!confirm(action==="sale"?"Отметить продажу одного букета в магазине?":"Снять букет с витрины?"))return;
    article.dataset.busy="1";
    try{
     const payload={action,id:item.id};
     if(action==="sale"){if(!saleKeys.has(item.id))saleKeys.set(item.id,crypto.randomUUID());payload.key=saleKeys.get(item.id);payload.quantity=1;}
     await request(JSON.stringify(payload),"application/json");if(action==="sale")saleKeys.delete(item.id);await refresh();
    }catch{info.textContent="Изменение не подтверждено. Повторите то же действие.";}
    finally{delete article.dataset.busy;}
   }
   article.append(img,name,detail,button("Продан · 1 шт.",()=>mutate("sale")),button("Снять с витрины",()=>mutate("withdraw")));list.append(article);
  }
 }catch{info.textContent="Не удалось загрузить витрину. Обновите страницу.";}
}
refresh();
