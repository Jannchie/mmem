import { fileURLToPath } from "node:url"

import vue from "@vitejs/plugin-vue"
import UnoCSS from "unocss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [vue(), UnoCSS({ configFile: fileURLToPath(new URL("./uno.config.ts", import.meta.url)) })],
  build: { outDir: "../dist/ui", emptyOutDir: true },
})
