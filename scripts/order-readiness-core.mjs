import {catalogOffers} from "./order-service.mjs";
import {requiresReadyStock} from "./ydb-orders.mjs";

export function summarizeReadiness(catalog, rows, {madeToOrder = false} = {}) {
  const offers = catalogOffers(catalog);
  const stock = new Map(rows.map(row => [String(row.product_id), row]));
  const summary = {approved:offers.size, missing:0, available:0, zero:0, debt:0, invalid:0, outsideCatalog:0};
  if (madeToOrder) summary.workshop = 0;
  for (const id of offers.keys()) {
    if (madeToOrder && !requiresReadyStock(id)) {
      summary.workshop++;
      continue;
    }
    const row = stock.get(id);
    if (!row) {summary.missing++;continue;}
    const available = Number(row.available), debt = Number(row.flowwow_debt ?? 0);
    if (row.available == null || !Number.isSafeInteger(available) || available < 0 || !Number.isSafeInteger(debt) || debt < 0) {
      summary.invalid++;continue;
    }
    if (debt > 0) summary.debt++;
    if (available > 0 && debt === 0) summary.available++;
    else if (available === 0) summary.zero++;
  }
  for (const id of stock.keys()) if (!offers.has(id)) summary.outsideCatalog++;
  return summary;
}
