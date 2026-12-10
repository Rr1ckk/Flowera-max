import {createHash, randomUUID} from "node:crypto";
import {maxJpeg} from "./media.mjs";
import {legacyId} from "./vk.mjs";

export const digestOf = data => createHash("sha256").update(data).digest("hex");
export const failure = (code, message) => Object.assign(new Error(message), {code});
const conflict = () => failure(409, "Очередь изменилась. Обновите страницу.");
const hour = 3_600_000;
const legacyKey = "legacy-" + legacyId;
const blocked = new Set(["sending", "needs_review"]);
const final = new Set(["cancelled", "rejected"]);
const zone = "Europe/Ulyanovsk";
const clockFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
export const localTime = ms => clockFormat.format(ms).replace(" ", "T");

function scheduledTime(value, now) {
  const due = typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)
    ? Date.parse(value + ":00+04:00") : NaN;
  if (!Number.isFinite(due) || due <= now || due > now + 365 * 24 * hour || localTime(due) !== value)
    throw failure(400, "Выберите будущую дату и время по Ульяновску.");
  return due;
}

export function createMarketingQueue({store, catalog, convert, now = Date.now}) {
  async function apply(change, options) {
    for (let count = 0; count < 4; count++) {
      const {revision, items} = await store.read();
      const result = change(items);
      if (result === null || await store.commit(revision, items, options)) return result;
    }
    throw conflict();
  }

  async function offers() {
    const snapshot = await catalog();
    const age = now() - Date.parse(snapshot.syncedAt);
    if (!(age >= 0 && age <= 8 * hour) || !Array.isArray(snapshot.products))
      throw failure(409, "Каталог старше 8 часов или время обновления не подтверждено.");
    const hidden = new Set((snapshot.hiddenProductIds ?? []).map(String));
    const counts = new Map();
    for (const row of snapshot.products) {
      const id = String(row.productId);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return {
      syncedAt: snapshot.syncedAt,
      items: snapshot.products.filter(row => counts.get(String(row.productId)) === 1 &&
        !hidden.has(String(row.productId)) && row.isActive === true && row.isArchived === false &&
        row.reviewStatus === "price_approved" && Number.isInteger(row.stock) && row.stock > 0 &&
        Number.isFinite(Number(row.floweraPrice)) && Number(row.floweraPrice) > 0)
        .map(row => ({id:String(row.productId), name:row.name || String(row.productId),
          rubles:Number(row.floweraPrice),stock:row.stock})),
    };
  }

  async function assertOffer(product, expected = undefined) {
    const offer = (await offers()).items.find(row => row.id === product);
    if (!offer || expected !== undefined && offer.rubles !== expected)
      throw failure(409, "Свежий каталог не подтверждает цену и остаток товара.");
    return offer.rubles;
  }

  function required(items, id) {
    const row = items.find(item => item.id === id);
    if (!row) throw failure(404, "Публикация не найдена.");
    return row;
  }

  async function submit(session, input) {
    const {image, sha256, product, scheduled, replaces = ""} = input;
    if (typeof image !== "string" || image.length > 1_400_000 ||
        typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) ||
        typeof product !== "string" || !/^\d{1,20}$/.test(product) ||
        typeof replaces !== "string") throw failure(400, "Проверьте файл, товар и цену.");
    const original = Buffer.from(image, "base64");
    if (original.toString("base64") !== image || digestOf(original) !== sha256)
      throw failure(400, "SHA-256 файла не совпадает.");
    const due = scheduledTime(scheduled, now());
    const rubles = await assertOffer(product);
    let jpeg;
    try { jpeg = await convert(original); }
    catch { throw failure(400, "Загрузите корректный JPEG или PNG размером до 1 МБ."); }
    if (!Buffer.isBuffer(jpeg) || jpeg.length > maxJpeg) throw failure(400, "Предпросмотр превышает 2 МиБ.");
    const digest = digestOf(jpeg);
    return apply(items => {
      if (items.some(item => !final.has(item.status) && (item.sourceSha === sha256 || item.digest === digest)))
        throw failure(409, "Такой баннер уже есть в журнале.");
      if (replaces) {
        const target = required(items, replaces);
        if (target.status !== "published" || !target.storyId ||
            ![undefined, null, "done", "expired"].includes(target.retirement) ||
            items.some(item => item.replaces === replaces && !final.has(item.status)))
          throw conflict();
      }
      const row = {id: randomUUID(), digest, sourceSha: sha256, product, rubles, due, replaces, planVersion:randomUUID(), status: "draft", created: now()};
      items.push(row);
      return row;
    }, {session, media: {digest, jpeg: jpeg.toString("base64")}});
  }

  async function importInbox(session, source, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 100) throw failure(400, "Некорректная позиция импорта.");
    const inbox = await source();
    const existing = new Set((await store.read()).items.map(item => item.sourceSha));
    const imported = [], failed = [];
    let next = offset;
    while (next < inbox.items.length && imported.length + failed.length < 1) {
      const item = inbox.items[next++];
      if (existing.has(item.sha256)) continue;
      let jpeg;
      try {
        jpeg = await convert(await inbox.download(item));
        if (!Buffer.isBuffer(jpeg) || jpeg.length > maxJpeg) throw new Error("JPEG too large");
      } catch (error) {
        failed.push({file:item.file, reason:error.code === 409 ? error.message : "Файл недоступен или не удалось подготовить JPEG."});
        continue;
      }
      const digest = digestOf(jpeg);
      const record = await apply(items => {
        if (items.some(row => row.sourceSha === item.sha256 || row.digest === digest)) return null;
        const row = {id:randomUUID(),digest,sourceSha:item.sha256,title:item.title,sourceCommit:item.commit,
          sourceFile:item.file,status:"draft",created:now(),replaces:""};
        items.push(row);
        return row;
      }, {session, media:{digest,jpeg:jpeg.toString("base64")}});
      if (record) imported.push(record);
      else existing.add(item.sha256);
    }
    return {imported,failed,next:next < inbox.items.length ? next : null};
  }

  async function plan(session, id, {product, scheduled, replaces = ""}) {
    const rubles = await assertOffer(product);
    const due = scheduledTime(scheduled, now());
    return apply(items => {
      const row = required(items,id);
      if (row.status !== "draft" || typeof replaces !== "string" || replaces === id) throw conflict();
      if (replaces) {
        const target = required(items,replaces);
        if (target.status !== "published" || !target.storyId ||
            ![undefined, null, "done", "expired"].includes(target.retirement) ||
            items.some(item => item.id !== id && item.replaces === replaces && !final.has(item.status))) throw conflict();
      }
      Object.assign(row,{product,rubles,due,replaces,planVersion:randomUUID()});
      return row;
    }, {session});
  }

  async function approve(session, id, digest, planVersion) {
    const row = required((await store.read()).items, id);
    if (!row.planVersion || row.planVersion !== planVersion) throw failure(409, "Сначала проверьте сохранённый план.");
    await assertOffer(row.product, row.rubles);
    return apply(items => {
      const current = required(items, id);
      if (current.status !== "draft" || !(current.due > now()) || current.digest !== digest || current.planVersion !== planVersion) throw conflict();
      Object.assign(current, {status: "queued", approvedAt: now(), approvedBy: "owner"});
      return current;
    }, {session});
  }

  function cancel(session, id) {
    return apply(items => {
      const row = required(items, id);
      if (!["draft", "queued"].includes(row.status)) throw conflict();
      Object.assign(row, {status: "cancelled", cancelledAt: now(), cancelledBy: "owner"});
      return row;
    }, {session});
  }

  async function importLegacy(session, vk) {
    if ((await store.read()).items.some(item => item.id === legacyKey)) throw conflict();
    const story = await vk.activeStory(legacyId);
    if (!story || !Number.isSafeInteger(story.date) || story.date <= 0 || story.date * 1000 > now())
      throw failure(409, "VK не подтвердил активную фотоисторию «Снежный нобилис».");
    return apply(items => {
      if (items.some(item => item.storyId === legacyId)) throw conflict();
      const row = {id: legacyKey, title: "Снежный нобилис", status: "published", storyId: legacyId,
        publishedAt: story.date * 1000, importedAt: now(), importedBy: "owner"};
      items.push(row);
      return row;
    }, {session});
  }

  async function preview(id) {
    const row = required((await store.read()).items, id);
    if (!row.digest) throw failure(404, "Предпросмотр недоступен.");
    const jpeg = await store.media(row.digest);
    if (!jpeg || digestOf(jpeg) !== row.digest) throw failure(404, "Предпросмотр недоступен.");
    return jpeg;
  }

  function update(id, values) {
    return apply(items => Object.assign(required(items, id), values));
  }

  async function tick(vk) {
    const row = await apply(items => {
      if (items.some(item => blocked.has(item.status) || item.retirement === "deleting")) return null;
      const next = items.filter(item => item.status === "queued" && item.approvedBy === "owner" &&
        item.approvedAt && item.due <= now()).sort((a, b) => a.due - b.due)[0];
      if (!next) return null;
      Object.assign(next, {status: "sending", claimedAt: now()});
      return next;
    });
    if (row) {
      let upload;
      try {
        await assertOffer(row.product, row.rubles);
        upload = await vk.prepare(await preview(row.id));
        await assertOffer(row.product, row.rubles);
      } catch {
        upload = undefined;
        await update(row.id, {status: "rejected", reason: "Проверка каталога или загрузка файла не прошла."});
      }
      if (upload) {
        let storyId;
        try { storyId = await vk.save(upload); }
        catch {
          await update(row.id, {status: "needs_review", reason: "VK не подтвердил результат сохранения."});
        }
        if (storyId) await apply(items => {
          const saved = required(items, row.id);
          if (items.some(item => item.storyId === storyId)) {
            Object.assign(saved, {status: "needs_review", reason: "VK вернул уже известный ID."});
          } else {
            Object.assign(saved, {status: "published", storyId, publishedAt: now(),
              retirement: row.replaces ? "pending" : null});
          }
          return saved;
        });
      }
    }

    const retirement = await apply(items => {
      if (items.some(item => item.retirement === "deleting")) return null;
      const next = items.find(item => item.retirement === "pending");
      if (!next) return null;
      next.retirement = "deleting";
      return {id: next.id, old: required(items, next.replaces)};
    });
    if (retirement) {
      let state;
      try { state = await vk.retire(retirement.old.storyId); }
      catch { state = "needs_review"; }
      await apply(items => {
        const next = required(items, retirement.id);
        next.retirement = state;
        if (["done", "expired"].includes(state))
          required(items, retirement.old.id).replacedBy = next.id;
        return next;
      });
    }

    const statsClaim = await apply(items => {
      const current = items.find(item => item.storyId && !item.replacedBy &&
        now() - item.publishedAt < 24 * hour && (item.nextStats ?? 0) <= now());
      if (!current) return null;
      current.nextStats = now() + 15 * 60_000;
      return {id: current.id, storyId: current.storyId, at: now()};
    });
    if (statsClaim) {
      let stats;
      try { stats = await vk.stats(statsClaim.storyId); }
      catch { return; }
      await apply(items => {
        const current = required(items, statsClaim.id);
        if ((current.statsAt ?? 0) >= statsClaim.at) return null;
        return Object.assign(current, {stats, statsAt: statsClaim.at});
      });
    }
  }

  return {list: async () => (await store.read()).items, offers, submit, importInbox, plan, approve, cancel, importLegacy, preview, tick};
}
