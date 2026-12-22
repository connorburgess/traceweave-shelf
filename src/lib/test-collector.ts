import type { CoreFinish, CoreSink } from "./core-observation";
/**
 * Test builds only (SHELF_TEST_COLLECTOR=1 at build time, see next.config.ts). The normal build
 * does not contain this module. Records stay in this page's memory for the test to read:
 * numeric events and each job's coverage, never names, contents or digests. Nothing is sent or stored.
 */
export function createTestCollector(): { sink: CoreSink; finish: CoreFinish } {
  const log = { events: [] as Parameters<CoreSink>[0][], jobs: [] as { operationId: number; coverage: string }[] };
  if (typeof window !== "undefined") Object.assign(window, { __shelfTestCollector: log });
  return {
    sink: event => { log.events.push(event); },
    finish: (operationId, coverage) => { log.jobs.push({ operationId, coverage }); },
  };
}
