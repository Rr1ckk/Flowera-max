// No cloud entrypoint. The adapter must lock one pre-seeded row in a
// serializable transaction and commit before returning the response.
import {createHash} from "node:crypto";
import {orderKey} from "../../scripts/order-service.mjs";

const routes = new Map([["/pickup","guest"],["/review","owner"]]);
const digest = code => createHash("sha256").update(code).digest("hex");
const denied = {statusCode:403,body:"Closed","headers":{"Cache-Control":"no-store"}};

export function mobile({origin, enabled, atomic, clock=Date.now}) {
  return async event => {
    try {
      const role = routes.get(event.rawPath);
      const h = event.headers;
      if (enabled !== true || !role || !/^https:\/\/[a-z0-9-]+\.apigw\.yandexcloud\.net$/.test(origin)
          || event.version !== "2.0" || event.requestContext.http.method !== "POST"
          || event.rawQueryString || event.isBase64Encoded || h.origin !== origin
          || h["content-type"] !== "text/plain" || typeof event.body !== "string"
          || !/^[a-f0-9]{64}$/.test(event.body)) return denied;
      const hash = digest(event.body);
      const number = await atomic(row => {
        const age = clock()-row.start;
        if (!Number.isSafeInteger(row.start) || !(age>=0 && age<600000)
            || typeof row.id !== "string" || !orderKey.test(row.id)
            || row.guest===row.owner || hash!==row[role]
            || row.phase !== (role==="guest"?"armed":"received")) return null;
        // One immutable fixture. Neither contacts nor item identifiers are inputs.
        return {phase:role==="guest"?"received":"reviewed",number:"FL-"+row.id.toUpperCase()};
      });
      if (!/^FL-[A-F0-9-]{36}$/.test(number)) return denied;
      return {statusCode:200,headers:{"Cache-Control":"no-store","Content-Type":"application/json"},
        body:JSON.stringify({number,method:"Самовывоз",fixture:"ТЕСТ",total:150000})};
    } catch {return denied}
  };
}

// Private teardown controller only. Inventory is scoped to a dedicated folder.
// Resolve ownership from a durable manifest, never from a browser request.
export async function clean(manifest, adapter) {
  const kinds=["gateway","function","database"];
  if (!manifest?.folder || !manifest.run || !Array.isArray(manifest.resources)
      || manifest.resources.length>3 || new Set(manifest.resources.map(r=>r.kind)).size!==manifest.resources.length
      || manifest.resources.some(r=>!kinds.includes(r.kind)||!r.id)) throw Error("invalid manifest");
  for (const kind of kinds) {
    const entry=manifest.resources.find(r=>r.kind===kind);
    if (!entry) continue;
    const current=await adapter.read(kind,entry.id);
    if (current===null) continue;
    if (!current || current.id!==entry.id || current.folder!==manifest.folder ||
        current.run!==manifest.run || current.kind!==kind) throw Error("ownership mismatch");
    await adapter.removeAndWait(kind,entry.id);
    if (await adapter.read(kind,entry.id)!==null) throw Error("cleanup incomplete");
  }
  if (await adapter.empty(manifest.folder)!==true) throw Error("inventory not empty");
}
