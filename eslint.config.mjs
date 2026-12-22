import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextVitals,
  ...nextTs,
  {
    ignores: [".next/**", "out/**", "out-test-collector/**", "node_modules/**", "public/wasm/**"],
  },
];

export default eslintConfig;
