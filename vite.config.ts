import { fileURLToPath } from "node:url"

import { schemeScript } from "@roku-ui/vue"
import vue from "@vitejs/plugin-vue"
import UnoCSS from "unocss/vite"
import { defineConfig } from "vite"

export default defineConfig({
  root: "ui",
  base: "./",
  plugins: [
    vue(),
    UnoCSS({ configFile: fileURLToPath(new URL("./uno.config.ts", import.meta.url)) }),
    {
      // Light or dark is decided before the first paint, so a light system never flashes the dark default.
      name: "mmem-scheme",
      transformIndexHtml: (html) => html.replace("</head>", `<script>${schemeScript()}</script></head>`),
    },
  ],
  // One Vue, also when Roku UI is linked from a checkout with a Vue of its own.
  resolve: { dedupe: ["vue"] },
  build: { outDir: "../dist/ui", emptyOutDir: true },
})
