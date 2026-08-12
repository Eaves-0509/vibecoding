import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

export default defineConfig([
  ...nextVitals,
  {
    files: ["**/*.{js,jsx,mjs}"],
    rules: {
      "no-undef": "error"
    }
  },
  globalIgnores([".next/**", ".next-dev/**", ".next-home/**", ".next-preview/**", ".next-build-home/**", "data/**"])
]);
