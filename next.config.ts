import type { NextConfig } from "next";

// Set only by tests/core-collector: that build records job phases in the page for the test to read.
// The value is fixed into the code here, so nothing in the browser can change it, and the test build
// is written to its own directory, never to out/.
const testCollector = process.env.SHELF_TEST_COLLECTOR === "1";

const nextConfig: NextConfig = {
  env: { SHELF_TEST_COLLECTOR: testCollector ? "1" : "0" },
  ...(testCollector ? { distDir: "out-test-collector" } : {}),
  output: "export",
  poweredByHeader: false,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
