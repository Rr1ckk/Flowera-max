// Offline-testable guard for a future Flowwow synchronization candidate.
// Not wired into the live synchronization job until separately reviewed.
export async function collectFlowwowSnapshot(loadPage, {limit = 1000, maxPages = 100} = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(maxPages) || maxPages < 1) {
    throw new Error("Invalid pagination bounds");
  }
  let expectedTotal;
  const items = [];
  const seen = new Set();
  for (let page = 0; page < maxPages; page++) {
    const payload = await loadPage({page, limit});
    const raw = payload?.total;
    const total = typeof raw === "number" ? raw :
      typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(total) || total < 1 || !Array.isArray(payload?.items)) {
      throw new Error("Invalid or empty Flowwow snapshot");
    }
    if (expectedTotal === undefined) expectedTotal = total;
    if (total !== expectedTotal) throw new Error("Flowwow total changed during pagination");
    if (payload.items.length === 0 || payload.items.length > limit ||
        items.length + payload.items.length > expectedTotal) {
      throw new Error("Incomplete or oversized Flowwow page");
    }
    for (const product of payload.items) {
      const rawId = product?.productId;
      const id = typeof rawId === "string" || (typeof rawId === "number" && Number.isSafeInteger(rawId)) ? String(rawId) : "";
      if (!/^[1-9]\d*$/.test(id) || seen.has(id)) throw new Error("Invalid or duplicate Flowwow product ID");
      seen.add(id);
      items.push(product);
    }
    if (items.length === expectedTotal) return items;
  }
  throw new Error("Flowwow pagination exceeded safe page limit");
}
