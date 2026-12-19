import {cabinetDocument,cabinetStyleHash} from "./cloud-cabinet-ui.mjs";
import {catalogMarketingPeriod,createCatalogMarketingReader} from "./catalog-marketing-reader.mjs";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const number=n=>typeof n==="number"&&Number.isFinite(n)?new Intl.NumberFormat("ru-RU").format(n):"—";
export const canReadCatalogMarketing = actor => actor?.role==="owner"&&["owner","founder"].includes(actor.id);
const dayOptions = [[1,"Сегодня"],[7,"7 дней"],[30,"30 дней"],[90,"90 дней"]];
const headers={"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"same-origin","X-Content-Type-Options":"nosniff","X-Frame-Options":"DENY","X-Robots-Tag":"noindex,nofollow","Content-Security-Policy":"default-src 'none'; style-src "+cabinetStyleHash+"; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"};
const response=(body,statusCode=200)=>({statusCode,headers,body});
const list=(group,empty)=>group===null?'<p>Данные пока недоступны.</p>':group.rows.length?'<dl>'+group.rows.map(r=>'<dt>'+esc(r.label)+'</dt><dd>'+number(r.count)+'</dd>').join("")+'</dl>':'<p>'+empty+'</p>';
let reader;
function existingReader(loadCatalog) {
  if(!process.env.YANDEX_ANALYTICS_TOKEN)return null;
  if(!reader) reader=createCatalogMarketingReader({token:process.env.YANDEX_ANALYTICS_TOKEN,loadCatalog});
  return reader;
}
export async function catalogMarketingResponse({actor,query,loadCatalog,read}) {
  // A verified cabinet session is required before any analytics read.
  if(!canReadCatalogMarketing(actor))return response("Доступ к маркетингу закрыт.",actor?403:401);
  const params=new URLSearchParams(query??"");
  const raw=params.get("days")??"1";
  if(!["1","7","30","90"].includes(raw)||params.getAll("days").length>1)return response("Некорректный период.",400);
  const days=Number(raw);
  let data=null;
  try {const fetchReport=read??existingReader(loadCatalog);if(fetchReport)data=await fetchReport(days);}catch{}
  const period=data?.period??catalogMarketingPeriod(days);
  const formatDate=s=>esc(String(s).split("-").reverse().join("."));
  const links=dayOptions.map(([n,label])=>'<a class="fl-text-link" href="/cabinet?view=marketing&amp;days='+n+'"'+(n===days?' aria-current="page"':'')+'>'+label+'</a>').join(" · ");
  const totals=data?.totals;
  const content='<p><a href="/cabinet">← В кабинет</a></p><h1>Маркетинг</h1><p>'+links+'</p><p class="fl-subtitle">'+formatDate(period.from)+(period.from===period.to?"":" — "+formatDate(period.to))+' · Ульяновск</p>'+
    '<section><h2>Посещения каталога</h2><dl><dt>Посетители</dt><dd>'+number(totals?.users)+'</dd><dt>Визиты</dt><dd>'+number(totals?.visits)+'</dd><dt>Просмотры страниц</dt><dd>'+number(totals?.views)+'</dd></dl>'+
    (!totals?'<p>Метрика пока недоступна: проверьте доступ к счётчику.</p>':'')+'<p class="fl-subtitle">Только браузерная версия и посетители, согласившиеся на аналитику. Сегодняшние данные могут поступать с задержкой.</p></section>'+
    '<section><h2>Источники переходов</h2>'+list(data?.traffic??null,"Переходов пока нет.")+(data?.traffic?.partial?'<p>Показана часть источников.</p>':'')+
    '<p class="fl-subtitle">UTM-метки различают органику профиля и товаров Яндекса и рекламу. Ссылки профиля доступны не только в Картах, но и в Поиске и Навигаторе. Неопределённые переходы Яндекса показаны отдельно.</p></section>'+
    '<section><h2>Популярные букеты</h2>'+list(data?.bouquets??null,"Просмотры карточек пока не зарегистрированы.")+'<p class="fl-subtitle">Количество событий просмотра, не покупки.</p></section>'+
    '<section><h2>Обращения</h2><dl><dt>Нажатия «Позвонить»</dt><dd>'+number(data?.goals?.values?.call)+'</dd><dt>Переходы в MAX</dt><dd>'+number(data?.goals?.values?.max)+'</dd></dl>'+
    (data?.goals?.values?.call==null||data?.goals?.values?.max==null?'<p>Цели ещё не доступны. Их нужно настроить в Метрике.</p>':'')+'<p class="fl-subtitle">Нажатия не равны отправленным сообщениям, звонкам и продажам.</p></section>'+
    ([data?.totals,data?.traffic,data?.bouquets,data?.goals].some(r=>r?.sampled)?'<p>Часть отчётов построена с выборкой.</p>':'')+
    '<section><h2>Счётчики Яндекса</h2><p class="fl-subtitle">Счётчик профиля 107184603 показывает действия в сервисах Яндекса, включая нажатия на сайт и маршруты. Счётчик каталога 115131815 показывает визиты и нажатия только после согласия на аналитику. Эти показатели не складываются и не равны продажам.</p>'+
    (actor.id==="owner"?'<p><a href="/cabinet?view=overview#marketing">Статистика Яндекс Бизнеса</a> · <a href="https://metrika.yandex.ru/dashboard?id=107184603" target="_blank" rel="noopener noreferrer">Открыть Метрику профиля</a></p>':'')+
    '<p><a href="https://metrika.yandex.ru/dashboard?id=115131815" target="_blank" rel="noopener noreferrer">Открыть Метрику каталога</a></p></section>';
  return response(cabinetDocument("Маркетинг",content,{role:actor.role,current:"/cabinet?view=marketing"}));
}
