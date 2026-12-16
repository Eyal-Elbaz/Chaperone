import { resolve } from "node:path";
import { defineConfig } from "vite";

// Content scripts are classic scripts injected with chrome.scripting; they
// cannot import ES modules, so this build emits one self-contained IIFE.
export default defineConfig({
  root: __dirname,
  publicDir: false,
  build: {
    outDir: resolve(__dirname, "dist"),
    emptyOutDir: false,
    target: "chrome116",
    sourcemap: true,
    rollupOptions: {
      input: resolve(__dirname, "src/content/bootstrap.ts"),
      output: {
        format: "iife",
        inlineDynamicImports: true,
        entryFileNames: "content.js",
      },
    },
  },
});
