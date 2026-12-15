import presetWind4 from "@unocss/preset-wind4"
import { presetRoku } from "@roku-ui/vue/uno"
import { defineConfig } from "unocss"

// Roku UI draws the interface (ui/src/main.ts loads its classes and tokens); UnoCSS is here for layout
// utilities, the colour utilities named after the tokens (text-text-3, border-line) and the icons.
export default defineConfig({
  presets: [presetRoku(), presetWind4()],
  // The tree names its icons in ui/src/tree.ts, which the default pipeline does not read.
  content: { pipeline: { include: [/\.(vue|ts)($|\?)/] } },
})
