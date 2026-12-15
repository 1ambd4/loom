import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    globals: true,
    // `pnpm test:unit` 在没有测试文件时不应报错（CI 里先跑通再补测试）
    passWithNoTests: true,
    coverage: {
      reporter: ["text", "lcov"],
    },
  },
});
