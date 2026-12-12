import {createHash} from "node:crypto";

export const orderKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const orderError = code => Object.assign(new Error(code), {code});
export const digestOrder = value => createHash("sha256").update(value).digest("hex");
export const trustMoods=Object.freeze({any:"На усмотрение флориста",soft:"Нежный",bright:"Яркий",calm:"Спокойный"});
export const trustBudgets=Object.freeze([200000,300000,400000,500000,700000]);
const phonePattern = /^\+?\d{10,15}$/;

function catalogOffers(catalog) {
  const hidden = new Set((catalog.hiddenProductIds ?? []).map(String));
  const offers = new Map();
  for (const product of catalog.products) {
    const id = String(product?.productId);
    const price = Math.round(Number(product?.floweraPrice) * 100);
    if (/^\d{1,20}$/.test(id) && !offers.has(id) && !hidden.has(id) &&
        product.isActive === true && product.isArchived !== true &&
        product.reviewStatus === "price_approved" && typeof product.name === "string" &&
        product.name.trim() && Number.isSafeInteger(price) && price > 0 &&
        product.floweraCategory && product.images?.some(url => typeof url === "string" && url.startsWith("https://"))) {
      offers.set(id, {id, name: product.name, price});
    }
  }

  return offers;
}

export function createOrderService({catalog, loadCatalog, store, trustFlorist=false, clock = () => new Date()}) {
  const fixedOffers = catalog && catalogOffers(catalog);
  return async function submit(input) {
    if (!input || typeof input.key !== "string" || !orderKey.test(input.key) ||
        !Array.isArray(input.items) || input.items.length > 30) {
      throw orderError("BAD_REQUEST");
    }
    let trust=null;
    if(input.trust!==undefined){
      if(!trustFlorist||input.items.length||!input.trust||typeof input.trust!=="object"||Array.isArray(input.trust)||!trustBudgets.includes(input.trust.budget)||typeof input.trust.mood!=="string"||!Object.hasOwn(trustMoods,input.trust.mood))throw orderError("BAD_REQUEST");
      trust={budget:input.trust.budget,mood:trustMoods[input.trust.mood]};
    }else if(!input.items.length)throw orderError("BAD_REQUEST");
    const ids = new Set();
    const requested = input.items.map(item => {
      if (typeof item?.id !== "string" || !/^\d{1,20}$/.test(item.id) ||
          ids.has(item.id) || !Number.isInteger(item.quantity) || item.quantity < 1 ||
          item.quantity > 99 || !Number.isSafeInteger(item.price) || item.price < 1) {
        throw orderError("BAD_REQUEST");
      }
      ids.add(item.id);
      return {id: item.id, quantity: item.quantity, price: item.price};
    }).sort((a, b) => a.id.localeCompare(b.id));
    const text = (name, max) => {
      const value = input[name] ?? "";
      if (typeof value !== "string" || value.length > max || /[\x00-\x08\x0b-\x1f\x7f]/.test(value)) {
        throw orderError("BAD_REQUEST");
      }
      return value.trim();
    };
    const phone = name => {
      const raw = text(name, 40);
      if (raw && !/^[+\d\s().-]+$/.test(raw)) throw orderError("BAD_REQUEST");
      const normalized = raw.replace(/[\s().-]/g, "");
      if (raw && !phonePattern.test(normalized)) throw orderError("BAD_REQUEST");
      return normalized;
    };
    const method = text("method", 20);
    const contact = {
      phone: phone("phone"), method, address: method === "Доставка" ? text("address", 240) : "",
      customer: text("customer", 100), recipient: text("recipient", 100),
      recipientphone: phone("recipientphone"), date: text("date", 10), time: text("time", 5),
      comment: text("comment", 1000), surprise: input.surprise === true, postcard: input.postcard === true
    };
    if (!contact.phone || !["Доставка", "Самовывоз"].includes(method) ||
        (method === "Доставка" && (!contact.address || !contact.recipientphone)) ||
        (contact.date && !/^\d{4}-\d{2}-\d{2}$/.test(contact.date)) ||
        (contact.time && (!contact.date || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(contact.time)))) {
      throw orderError("BAD_REQUEST");
    }
    const fingerprint = digestOrder(JSON.stringify(trust?{requested,contact,trust}:{requested,contact}));
    const prior = await store.find(input.key);
    if (prior) return receipt(prior, fingerprint);
    if (contact.date) {
      const parsed = new Date(contact.date + "T00:00:00Z");
      const now = clock();
      const date = new Intl.DateTimeFormat("sv-SE", {timeZone: "Europe/Ulyanovsk", dateStyle: "short"}).format(now);
      const time = new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Ulyanovsk", hour: "2-digit", minute: "2-digit", hourCycle: "h23"}).format(now);
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== contact.date ||
          contact.date < date || (contact.date === date && contact.time && contact.time < time)) {
        throw orderError("BAD_REQUEST");
      }
    }
    if(trust)return receipt(await store.createTrust({key:input.key,fingerprint,contact,trust,total:trust.budget}),fingerprint);
    const offers = fixedOffers ?? catalogOffers(await loadCatalog());
    const items = requested.map(line => {
      const product = offers.get(line.id);
      if (!product) throw orderError("UNAVAILABLE_PRODUCT");
      if (line.price !== product.price) throw orderError("PRICE_CHANGED");
      return {...product, quantity: line.quantity};
    });
    const total = items.reduce((sum, item) => sum + item.quantity * item.price, 0);
    if (!Number.isSafeInteger(total)) throw orderError("BAD_REQUEST");
    return receipt(await store.create({key: input.key, fingerprint, items, contact, total}), fingerprint);
  };
}

function receipt(order, fingerprint) {
  if (!order) throw orderError("OUT_OF_STOCK");
  if (order.fingerprint !== fingerprint) throw orderError("KEY_CONFLICT");
  return {number: "FL-" + order.order_id.toUpperCase(), status: order.status, total: Number(order.total)};
}
