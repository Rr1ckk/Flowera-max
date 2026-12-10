import {randomBytes} from "node:crypto";

export const community = 243301102;
export const legacyId = 456239028;
const trustedHosts = ["vk.com", "vk.ru", "userapi.com", "vkuseraudio.net", "vkuserphoto.ru", "vkuservideo.net"];

export function createVkStories(token, fetcher = fetch) {
  if (!token) throw new Error("VK configuration unavailable");

  async function post(url, type, body) {
    // Match the successful recovery workflow. Never forward credentials on redirects.
    const response = await fetcher(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000),
      headers: {"Content-Type": type, "User-Agent": "FloweraCampaign/1.0", Accept: "application/json"},
      body,
    });
    if (!response.ok || !response.body) throw new Error("VK HTTP error");
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.byteLength;
      if (size > 2 * 1024 * 1024) throw new Error("VK response too large");
      parts.push(part);
    }
    const data = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data) || data.error) throw new Error("VK response invalid");
    return data;
  }

  async function api(method, values) {
    const params = new URLSearchParams({...values, access_token: token, v: "5.199"});
    return (await post("https://api.vk.com/method/" + method, "application/x-www-form-urlencoded", params)).response;
  }

  async function activeStory(id) {
    const result = await api("stories.getById", {stories: `-${community}_${id}`});
    if (!Array.isArray(result?.items) || result.count !== result.items.length || result.items.length > 1)
      throw new Error("VK story lookup ambiguous");
    if (result.items.length === 0) return null;
    const story = result.items[0];
    if (story.id !== id || story.owner_id !== -community) throw new Error("VK story identity mismatch");
    if (story.is_deleted || story.is_expired) return null;
    if (story.type !== "photo") throw new Error("VK story is not a photo");
    return story;
  }

  async function prepare(jpeg) {
    const group = await api("groups.getById", {group_ids: "flowera_ulsk"});
    const rows = group?.groups ?? group;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.id !== community || rows[0]?.screen_name !== "flowera_ulsk")
      throw new Error("VK community mismatch");
    const server = await api("stories.getPhotoUploadServer", {group_id: community, add_to_news: 1});
    const url = new URL(server?.upload_url);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !trustedHosts.some(host => url.hostname === host || url.hostname.endsWith("." + host)))
      throw new Error("VK upload host invalid");
    const boundary = randomBytes(24).toString("hex");
    const header = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="flowera.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`;
    const uploaded = await post(url, "multipart/form-data; boundary=" + boundary,
      Buffer.concat([Buffer.from(header), jpeg, Buffer.from(`\r\n--${boundary}--\r\n`)]));
    const receipt = (uploaded.response ?? uploaded).upload_result;
    if (typeof receipt !== "string" || !receipt) throw new Error("VK upload receipt missing");
    return receipt;
  }

  async function save(receipt) {
    const result = await api("stories.save", {upload_results: receipt});
    const rows = result?.items ?? result;
    const story = rows?.[0];
    if (!Array.isArray(rows) || rows.length !== 1 || story?.owner_id !== -community ||
        !Number.isSafeInteger(story.id) || story.id <= 0) throw new Error("VK save ambiguous");
    return story.id;
  }

  async function retire(id) {
    if (!await activeStory(id)) return "expired";
    if (await api("stories.delete", {stories: `-${community}_${id}`}) !== 1)
      throw new Error("VK deletion ambiguous");
    return "done";
  }

  async function stats(id) {
    const result = await api("stories.getStats", {owner_id: -community, story_id: id});
    if (!result?.views || typeof result.views !== "object") throw new Error("VK statistics unavailable");
    return Object.fromEntries(["views", "likes", "shares", "replies", "open_link", "subscribers"]
      .filter(key => Number.isSafeInteger(result[key]?.count) && result[key].count >= 0)
      .map(key => [key, result[key].count]));
  }

  return {activeStory, prepare, save, retire, stats};
}
