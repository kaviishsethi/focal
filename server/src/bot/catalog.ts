import type { Catalog } from "../basket/index.ts";
import { loadCatalog } from "../../test/fixtures/load.ts";

export interface CatalogProvider {
  forTime(now: number): Catalog;
}

export function recordedCatalog(): CatalogProvider {
  const { instruments, perps, events } = loadCatalog("quoted");
  return { forTime: (now) => ({ asOf: now, instruments, perps, events }) };
}
