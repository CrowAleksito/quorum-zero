import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    global: "globalThis",
  },
  resolve: {
    alias: {
      assert: "assert",
      buffer: "buffer",
      events: "events",
      util: "util",
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 3200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("commonjsHelpers") ||
            id.includes("preload-helper") ||
            id.includes("src/polyfills") ||
            id.includes("/buffer/") ||
            id.includes("\\buffer\\") ||
            id.includes("base64-js") ||
            id.includes("ieee754")
          ) {
            return "polyfills";
          }
          if (id.includes("circomlibjs")) {
            return "circomlib";
          }
          if (id.includes("snarkjs") || id.includes("ffjavascript")) {
            return "snarkjs";
          }
          if (
            id.includes("@stellar/stellar-sdk") ||
            id.includes("@stellar/stellar-base") ||
            id.includes("@stellar/freighter-api")
          ) {
            return "stellar";
          }
          return undefined;
        },
      },
    },
  },
});
