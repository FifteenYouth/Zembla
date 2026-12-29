import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Tauri 期望前端固定跑在 1420，并在失败时直接报错而不是自动换端口。
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Tauri 用固定端口，端口被占用应当失败而不是悄悄换一个。
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // Rust 侧、链接器临时目录与构建缓存不由 Vite 监听，节省文件句柄与避免 Windows EBUSY 报错。
      ignored: [
        "**/src-tauri/**",
        "**/crates/**",
        "**/Build/**",
        "**/target/**",
        "**/linktmp/**",
        "**/.tmp/**",
        "**/.toolchain/**",
      ],
    },
  },
  build: {
    // WebView2 在现代 Windows 上是常青的，可以放心用较新的语法。
    outDir: "Build/web",
    target: "chrome110",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    // Vite 8 起默认用 oxc 压缩；旧值 "esbuild" 需要单独装 esbuild，已不适用。
    minify: process.env.TAURI_ENV_DEBUG ? false : "oxc",
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
  },
});
