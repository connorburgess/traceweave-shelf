import type { NextConfig } from "next";
import { workerSource } from "./scripts/worker-source";

// Set only by tests/core-collector: that build records job phases in the page for the test to read.
// The value is fixed into the code here, so nothing in the browser can change it, and the test build
// is written to its own directory, never to out/.
const testCollector = process.env.SHELF_TEST_COLLECTOR === "1";

const nextConfig: NextConfig = {
  env: {
    SHELF_TEST_COLLECTOR: testCollector ? "1" : "0",
    // The workers' code, put in the page so that starting a job is not a request. Restart `next dev` after changing it.
    SHELF_WORKER_SOURCE: workerSource(process.cwd(), testCollector),
  },
  ...(testCollector ? { distDir: "out-test-collector" } : {}),
  output: "export",
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
