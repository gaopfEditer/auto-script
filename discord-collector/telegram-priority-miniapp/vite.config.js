import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: "/tg-priority/",
  publicDir: false,
  build: {
    outDir: path.resolve(root, "../public/telegram-priority-miniapp"),
    emptyOutDir: true,
    rollupOptions: {
      input: path.join(root, "index.html"),
    },
  },
  preview: {
    port: 5182,
    strictPort: true,
  },
  server: {
    port: 5182,
    strictPort: true,
    fs: { allow: [path.resolve(root, "..")] },
    proxy: {
      "/queue": {
        target: "http://127.0.0.1:3852",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:3852",
        ws: true,
      },
    },
  },
});