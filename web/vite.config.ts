import { createRequire } from "node:module";
import { defineConfig } from "vite";

// Locus 0.1.24's ESM entry re-exports type-only names at runtime.
// Bundle its published CommonJS entry until the ESM build is corrected.
export default defineConfig({
  resolve: {
    extensions: [".js", ".mjs", ".mts", ".ts", ".jsx", ".tsx", ".json"],
    alias: [{ find: /^@locus-ui\/components$/, replacement: createRequire(import.meta.url).resolve("@locus-ui/components") }]
  },
  build: { outDir: "../dist/web", emptyOutDir: true }
});
