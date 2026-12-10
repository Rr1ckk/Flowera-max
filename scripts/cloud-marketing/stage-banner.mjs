// Run in the marketing branch checkout. The caller commits and pushes both paths.
import {readFile, rename, stat, writeFile} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import {basename, extname} from "node:path";
import {digestOf} from "./queue.mjs";

const [input, title] = process.argv.slice(2);
const type = extname(input ?? "").toLowerCase();
if (!input || !title?.trim() || title.length > 100 || ![".jpg",".jpeg",".png"].includes(type))
  throw new Error("Usage: node scripts/cloud-marketing/stage-banner.mjs INPUT_IMAGE TITLE");
if ((await stat(input)).size > 20 * 1024 * 1024) throw new Error("Image exceeds 20 MiB");
const image = await readFile(input);
const sha256 = digestOf(image);
const root = new URL("../../assets/marketing-inbox/", import.meta.url);
const manifest = new URL("index.json", root);
const index = JSON.parse(await readFile(manifest,"utf8"));
if (index.version !== 1 || !Array.isArray(index.items)) throw new Error("Invalid inbox index");
const existing = index.items.find(item => item.sha256 === sha256);
if (existing) {
  if (digestOf(await readFile(new URL(existing.file,root))) !== sha256) throw new Error("Existing image changed");
  console.log("Already staged:",existing.file);
} else {
  if (index.items.length >= 100) throw new Error("Inbox is full");
  const stem = basename(input,extname(input)).toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,54);
  const file = (stem || "banner") + "-" + sha256.slice(0,16) + type;
  const target = new URL(file,root);
  try { await writeFile(target,image,{flag:"wx"}); }
  catch (error) {
    if (error.code !== "EEXIST" || digestOf(await readFile(target)) !== sha256) throw error;
  }
  index.items.push({file,title:title.trim(),sha256});
  const temporary = new URL(".index-" + randomUUID(),root);
  await writeFile(temporary,JSON.stringify(index,null,2)+"\n",{flag:"wx"});
  await rename(temporary,manifest);
  console.log("Staged:",file,sha256);
}
