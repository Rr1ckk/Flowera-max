import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {randomBytes} from "node:crypto";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";

const root = resolve(process.argv[2]);
const require = createRequire(resolve(root,"index.js"));
const sharp = require("sharp");
const {prepareStory,maxJpeg} = await import(pathToFileURL(resolve(root,"cloud-marketing/media.mjs")));
const {stagingOnly,runScheduled,marketingRoute} = await import(pathToFileURL(resolve(root,"cloud-marketing/cabinet.mjs")));
assert.equal(stagingOnly,true);
const env = {FLOWERA_MARKETING_LIVE:"1",FLOWERA_MARKETING_TIMER_ID:"timer"};
const timer = {messages:[{event_metadata:{event_type:"yandex.cloud.events.serverless.triggers.TimerMessage"},details:{trigger_id:"timer"}}]};
assert.deepEqual(await runScheduled({tick:()=>assert.fail("Staging must never send to VK")},timer,env),{statusCode:204});
const origin = "https://cabinet.test";
const imported = await marketingRoute({rawPath:"/cabinet/marketing/api/import-nobilis",
  requestContext:{http:{method:"POST"}},headers:{origin,"content-type":"application/json"},body:'{"confirm":true}'},
{origin,auth:async()=>"synthetic",legacyReader:()=>assert.fail("Staging must never call VK")});
assert.equal(imported.statusCode,403);
const width=1080,height=1920;
const png = await sharp(randomBytes(width*height*3),{raw:{width,height,channels:3}}).png().toBuffer();
assert.ok(png.length > 1_048_576);
for (const source of [png,await sharp(png).jpeg({quality:95}).toBuffer()]) {
  const jpeg = await prepareStory(source);
  const meta = await sharp(jpeg).metadata();
  assert.deepEqual([meta.format,meta.width,meta.height],["jpeg",1080,1920]);
  assert.ok(jpeg.length <= maxJpeg);
  console.log("Source bytes:",source.length,"Staging story JPEG bytes:",jpeg.length);
}
