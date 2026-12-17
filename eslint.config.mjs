import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // The Node test scripts are compiled to CommonJS and load node:sqlite with require().
    files: ["scripts/**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  globalIgnores([
    ".next/**",
    "out/**",
    "dist/**",
    "build/**",
    "freebuff-sites-build/**",
    ".open-next/**",
    ".wrangler/**",
    "artifacts/**",
    ".test-build/**",
    ".test-ads/**",
    ".test-d1/**",
    ".test-auth/**",
    "test-results/**",
    "playwright-report/**",
    ".playwright/**",
    "next-env.d.ts",
  ]),
]);
