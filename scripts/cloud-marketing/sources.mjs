import {digestOf, failure} from "./queue.mjs";

const repo = "Rr1ckk/Flowera-max";
const incoming = "assets/marketing-inbox/";
const raw = "https://raw.githubusercontent.com/" + repo + "/";
const git = "https://api.github.com/repos/" + repo;
const inboxRef = "automation/flowera-marketing";
const validImage = /^[a-z0-9][a-z0-9_-]{0,79}\.(?:jpe?g|png)$/;

async function get(fetcher, url, limit, type) {
  const response = await fetcher(url, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000),
    headers: {Accept: type, "User-Agent": "FloweraCampaign/1.0"},
  });
  if (!response.ok || !response.body) throw failure(503, "Источник GitHub временно недоступен.");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw failure(413, "Файл в GitHub превышает лимит.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function githubSources(fetcher = fetch) {
  const json = async (url, limit) => JSON.parse((await get(fetcher, url, limit, "application/json")).toString("utf8"));
  return {
    catalog: () => json(raw + "main/data/flowera-catalog-draft.json", 2_000_000),
    async inbox() {
      const branch = await json(git + "/branches/" + encodeURIComponent(inboxRef), 128_000);
      const sha = branch.commit?.sha;
      if (!/^[a-f0-9]{40}$/.test(sha ?? "")) throw failure(503, "Не удалось проверить версию входящих материалов.");
      const index = await json(raw + sha + "/" + incoming + "index.json", 24_000);
      if (index.version !== 1 || !Array.isArray(index.items) || index.items.length > 100)
        throw failure(409, "Некорректный список баннеров в GitHub.");
      const names = new Set();
      for (const row of index.items) {
        if (!row || typeof row.file !== "string" || !validImage.test(row.file) || names.has(row.file) ||
            !/^[a-f0-9]{64}$/.test(row.sha256 ?? "") || typeof row.title !== "string" || !row.title.trim() ||
            row.title.length > 100) throw failure(409, "Некорректная запись в списке баннеров GitHub.");
        names.add(row.file);
      }
      return {
        items: index.items.map(row => ({file:row.file, sha256:row.sha256, title:row.title.trim(), commit:sha})),
        async download(item) {
          const bytes = await get(fetcher, raw + sha + "/" + incoming + item.file, 20 * 1024 * 1024, "image/*");
          if (digestOf(bytes) !== item.sha256) throw failure(409, "SHA-256 файла в GitHub не совпадает.");
          return bytes;
        },
      };
    },
  };
}
