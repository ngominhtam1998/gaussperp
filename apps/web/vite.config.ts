import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "/gaussperp/",
  plugins: [react(), tailwindcss()],
  define: {
    global: "globalThis",
  },
  resolve: {
    alias: {
      buffer: "buffer/",
    },
  },
  optimizeDeps: {
    include: [
      "buffer",
      "bs58",
      "@solana/web3.js",
      "@solana/spl-token",
      "@anchor-lang/core",
      "@pm-amm/sdk",
      "@gaussperp/core",
    ],
    esbuildOptions: {
      target: "esnext",
      define: {
        global: "globalThis",
      },
    },
  },
  build: {
    target: "esnext",
    sourcemap: false,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes("/node_modules/buffer/") ||
            id.includes("\\node_modules\\buffer\\") ||
            id.includes("/node_modules/base64-js/") ||
            id.includes("\\node_modules\\base64-js\\") ||
            id.includes("/node_modules/ieee754/") ||
            id.includes("\\node_modules\\ieee754\\")
          ) {
            return "polyfills";
          }
          if (
            id.includes("@solana/") ||
            id.includes("@anchor-lang/") ||
            id.includes("@pm-amm/")
          ) {
            return "solana";
          }
          if (id.includes("/node_modules/react/") || id.includes("\\node_modules\\react\\") || id.includes("react-dom")) {
            return "react";
          }
          return undefined;
        },
      },
    },
  },
});
