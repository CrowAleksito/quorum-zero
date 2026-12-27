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
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      output: {
        manualChunks: {
          stellar: ["@stellar/stellar-sdk", "@stellar/freighter-api"],
          circomlib: ["circomlibjs"],
          snarkjs: ["snarkjs"],
        },
      },
    },
  },
});
