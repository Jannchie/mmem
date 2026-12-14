import presetWind4 from "@unocss/preset-wind4"
import { defineConfig } from "unocss"

export default defineConfig({
  presets: [presetWind4({ dark: "media" })],
  theme: {
    font: {
      sans: 'Inter, "Segoe UI", system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
      mono: '"Berkeley Mono", ui-monospace, "Cascadia Mono", Consolas, "Sarasa Mono SC", "Microsoft YaHei", monospace',
    },
  },
  shortcuts: {
    btn: "h-8 px-3 rounded-md text-sm border border-stone-300 bg-white hover:bg-stone-100 disabled:opacity-40 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800 cursor-pointer",
    "btn-primary":
      "h-8 px-3 rounded-md text-sm bg-stone-900 text-white hover:bg-stone-700 disabled:opacity-40 dark:bg-stone-100 dark:text-stone-900 dark:hover:bg-stone-300 cursor-pointer",
    "btn-danger":
      "h-8 px-3 rounded-md text-sm border border-red-300 text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950 cursor-pointer",
    field:
      "h-8 px-2.5 rounded-md text-sm border border-stone-300 bg-white outline-none focus:border-stone-500 dark:border-stone-700 dark:bg-stone-900",
    muted: "text-stone-500 dark:text-stone-400",
    hairline: "border-stone-200 dark:border-stone-800",
  },
})
