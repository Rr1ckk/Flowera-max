import {readFileSync} from "node:fs";
import {createMarketingQueue, failure} from "./queue.mjs";
import {createYdbMarketing} from "./store.mjs";
import {createVkStories} from "./vk.mjs";
import {githubSources} from "./sources.mjs";
import {prepareStory} from "./media.mjs";

// Staging packages replace this constant at build time.
export const stagingOnly = false;

export const root = "/cabinet/marketing";
const api = root + "/api";
const assets = new Map([
  [root, ["index.html", "text/html; charset=utf-8"]],
  [root + "/client.mjs", ["client.mjs", "text/javascript; charset=utf-8"]],
  [root + "/style.css", ["style.css", "text/css; charset=utf-8"]],
  [root + "/logo.svg", ["logo.svg", "image/svg+xml"]],
]);
const security = {
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const response = (statusCode, body, type, isBase64Encoded = false) =>
  ({statusCode, body, headers: {...security, "Content-Type": type}, isBase64Encoded});
const json = (code, data) => response(code, JSON.stringify(data), "application/json; charset=utf-8");
const values = (event, name) => Object.entries(event.headers ?? {})
  .filter(([key]) => key.toLowerCase() === name).map(([, value]) => value);

function parse(event, limit) {
  const types = values(event, "content-type");
  if (types.length !== 1 || types[0].split(";")[0].trim().toLowerCase() !== "application/json")
    throw failure(400, "Ожидаются данные JSON.");
  if (typeof event.body !== "string" || Buffer.byteLength(event.body) > Math.ceil(limit * 4 / 3) + 4)
    throw failure(413, "Запрос слишком велик.");
  const bytes = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
  if (bytes.length > limit) throw failure(413, "Запрос слишком велик.");
  try {
    const input = JSON.parse(bytes.toString("utf8"));
    if (!input || typeof input !== "object" || Array.isArray(input)) throw Error();
    return input;
  } catch { throw failure(400, "Некорректные данные."); }
}

export async function marketingRoute(event, {origin, auth, queue, legacyReader, inbox = githubSources().inbox, getAsset = readFileSync}) {
  try {
    const {rawPath: path} = event;
    const method = event.requestContext?.http?.method;
    if (!["GET", "POST"].includes(method)) return json(405, {error: "Действие недоступно."});
    if (method === "POST") {
      const origins = values(event, "origin");
      if (origins.length !== 1 || origins[0] !== origin) return json(403, {error: "Доступ запрещён."});
    }
    const session = await auth(event);
    if (!session) return json(401, {error: "Войдите в кабинет как администратор."});
    if (method === "GET" && assets.has(path)) {
      const [file, contentType] = assets.get(path);
      return response(200, getAsset(new URL(file, import.meta.url)).toString("base64"), contentType, true);
    }
    if (path === api && method === "GET") return json(200, {items: await queue.list(), staging: stagingOnly});
    if (path === api + "/catalog" && method === "GET") return json(200, await queue.offers());
    if (path === api + "/import" && method === "POST")
      return json(200, await queue.importInbox(session, inbox, parse(event, 1024).offset));
    if (path === api && method === "POST") return json(201, await queue.submit(session, parse(event, 1_410_000)));
    if (path === api + "/import-nobilis" && method === "POST") {
      if (stagingOnly) return json(403, {error:"VK отключён в тестовой версии."});
      if (parse(event, 1024).confirm !== true) throw failure(400, "Подтвердите подключение истории.");
      return json(201, await queue.importLegacy(session, legacyReader()));
    }
    const match = new RegExp("^" + api + "/([a-z0-9-]{1,110})/(preview|plan|approve|cancel)$").exec(path);
    if (match) {
      const [, id, action] = match;
      if (method === "GET" && action === "preview")
        return response(200, (await queue.preview(id)).toString("base64"), "image/jpeg", true);
      if (method === "POST" && action === "plan")
        return json(200, await queue.plan(session, id, parse(event, 4096)));
      if (method === "POST" && action === "approve") {
        const input = parse(event, 1024);
        return json(200, await queue.approve(session, id, input.digest, input.planVersion));
      }
      if (method === "POST" && action === "cancel") {
        parse(event, 1024);
        return json(200, await queue.cancel(session, id));
      }
    }
    return json(404, {error: "Страница не найдена."});
  } catch (error) {
    const code = error?.code;
    if ([400, 404, 409, 413].includes(code)) return json(code, {error: error.message});
    return json(503, {error: "Маркетинг временно недоступен."});
  }
}

export function createCloudQueue(run) {
  return createMarketingQueue({
    store: createYdbMarketing(run),
    catalog: githubSources().catalog,
    convert: prepareStory,
  });
}

// This export belongs to a separate private function entrypoint. The cabinet
// HTTP entrypoint never calls it, including when presented with a timer payload.
export async function runScheduled(queue, event, env = process.env) {
  const messages = event?.messages;
  if (stagingOnly || env.FLOWERA_MARKETING_LIVE !== "1" || !env.FLOWERA_MARKETING_TIMER_ID ||
      !Array.isArray(messages) || messages.length !== 1 ||
      messages[0]?.event_metadata?.event_type !== "yandex.cloud.events.serverless.triggers.TimerMessage" ||
      messages[0]?.details?.trigger_id !== env.FLOWERA_MARKETING_TIMER_ID)
    return {statusCode: 204};
  await queue.tick(createVkStories(env.VK_COMMUNITY_TOKEN));
  return {statusCode: 204};
}
