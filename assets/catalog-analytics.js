/* Public storefront only. No form, customer, account or order data is sent by this integration. */
(() => {
  "use strict";
  const counter = 115131815;
  const key = "flowera_catalog_analytics_consent_v1";
  const banner = document.getElementById("catalog-analytics-consent");
  const settings = document.getElementById("catalog-analytics-settings");
  if (!banner || !settings) return;
  const page = new URL(location.href);
  // Never start from a MAX launch context, an unexpected path or a URL carrying
  // unknown parameters/fragments (which may contain private launch information).
  const allowed = new Set(["bouquet","utm_source","utm_medium","utm_campaign","utm_content","utm_term","utm_id","yclid","vk_click_id"]);
  if (page.origin !== "https://rr1ckk.github.io" ||
      !["/Flowera-max/","/Flowera-max/index.html"].includes(page.pathname) ||
      page.hash || window.WebApp?.initData ||
      [...page.searchParams].some(([name,value]) => !allowed.has(name) ||
        (name === "bouquet" ? !/^\d{1,20}$/.test(value) : !/^[\p{L}\p{N}_. ~:+-]{1,160}$/u.test(value)))) return;

  let choice = null;
  try { choice = localStorage.getItem(key); } catch {}
  let active = false;
  let currentProduct = null;
  const tag = "https://mc.yandex.ru/metrika/tag.js?id=" + counter;
  const referrer = (() => {
    try { const ref = new URL(document.referrer); return /^https?:$/.test(ref.protocol) ? ref.origin + "/" : ""; }
    catch { return ""; }
  })();
  function send(...args) {
    if (active && typeof window.ym === "function") {
      try { window.ym(counter, ...args); } catch { /* Analytics must not interrupt shopping. */ }
    }
  }
  function reportProduct() {
    if (currentProduct) send("params", { bouquet_view: currentProduct.name });
  }
  function start() {
    if (active || choice !== "yes") return;
    try {
      if (typeof window.ym !== "function") {
        const queue = function() { (queue.a = queue.a || []).push(arguments); };
        queue.l = Date.now();
        window.ym = queue;
      }
      active = true;
      send("init", { ssr:true, webvisor:false, clickmap:false, ecommerce:false,
        trackLinks:false, accurateTrackBounce:false, url:page.href, referrer });
      const script = document.createElement("script");
      script.async = true;
      script.src = tag;
      script.referrerPolicy = "origin";
      script.onerror = () => { active = false; };
      document.head.append(script);
      reportProduct();
    } catch { active = false; }
  }
  function render() {
    banner.hidden = choice === "yes" || choice === "no";
    settings.hidden = false;
    settings.textContent = choice === "yes" ? "Отключить аналитику посещений" : "Разрешить аналитику посещений";
  }
  function choose(value) {
    choice = value;
    try { localStorage.setItem(key, value); } catch {}
    if (value === "yes") start();
    else if (active) {
      // Unloading the page removes the vendor script and queued trackers.
      send("destruct");
      active = false;
      location.reload();
    }
    render();
  }
  banner.querySelector("[data-analytics-accept]").addEventListener("click", () => choose("yes"));
  banner.querySelector("[data-analytics-decline]").addEventListener("click", () => choose("no"));
  settings.addEventListener("click", () => choose(choice === "yes" ? "no" : "yes"));
  window.FloweraCatalogAnalytics = {
    product(id, name) {
      if (!/^\d{1,20}$/.test(String(id)) || typeof name !== "string" || !name.trim()) return;
      currentProduct = { name:name.trim().slice(0,120) };
      reportProduct();
    }
  };
  document.addEventListener("click", event => {
    const link = event.target?.closest?.("a[href]");
    if (!link || link.closest("#checkout,#resultscreen,#orderreceipt")) return;
    if (link.getAttribute("href") === "tel:+79050351489") send("reachGoal", "flowera_call");
    if (link.getAttribute("href") === "https://max.ru/id732811954585_bot") send("reachGoal", "flowera_max");
  }, true);
  // This deferred script may run after the inline storefront has already
  // opened the linked item. Seed the same consent-gated path before start().
  const initialId = page.searchParams.get("bouquet");
  if (initialId && typeof detailProductId === "string" && detailProductId === initialId &&
      typeof products !== "undefined" && Array.isArray(products) &&
      document.getElementById("productdetail")?.classList.contains("hidden") === false) {
    const item = products.find(p => p.id === initialId);
    if (item) window.FloweraCatalogAnalytics.product(item.id, item.name);
  }
  render();
  start();
})();
