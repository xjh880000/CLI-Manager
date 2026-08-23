import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },

  // 构建时间戳：前端 console.log 输出，用于确认浏览器加载的 bundle 版本
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },

  build: {
    rollupOptions: {
      output: {
        // 文件名带构建时间戳：内容 hash 理论上应随内容变化，但曾出现两次不同内容
        // 同名的情况（浏览器 immutable 缓存导致手机端永远拿不到新代码）——时间戳强制破缓存
        entryFileNames: `assets/[name]-[hash]-${Date.now().toString(36)}.js`,
        chunkFileNames: `assets/[name]-[hash]-${Date.now().toString(36)}.js`,
      },
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || "localhost",
    cors: true,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : {
          protocol: "ws",
          host: "localhost",
          port: 1420,
        },
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**", "**/node_modules/**"],
    },
  },
}));
