import test from "node:test";
import assert from "node:assert/strict";
import {inspectFeed} from "./yandex-feed-health.mjs";
const now=Date.parse("2026-12-18T12:00:00Z");
const offer='<offer id="1"><picture>https://example.invalid/a.jpg</picture><url>https://rr1ckk.github.io/Flowera-max/?bouquet=1&amp;utm_source=yandex_business</url></offer>';
const feed=(body=offer,date="2026-12-18 10:00")=>'<yml_catalog date="'+date+'">'+body+'</yml_catalog>';
test("fresh feed counts products and links",()=>{const r=inspectFeed(feed(),now);assert.equal(r.count,1);assert.equal(r.ageHours,2);assert.deepEqual(r.issues,[]);assert.equal(r.urls.length,2)});
test("stale, duplicate, empty and invalid links are detected",()=>{for(const xml of [feed(offer,"2026-12-17 10:00"),feed(offer+offer),feed(""),feed(offer.replace("bouquet=1","bouquet=2")),feed(offer.replace("https://example","http://example"))])assert.ok(inspectFeed(xml,now).issues.length)});
