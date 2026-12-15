// The order is the whole integration: a reset, the classes of Roku UI, the app's own classes, the
// utilities (written on an element, they win over a class), then the tokens.
import "@roku-ui/vue/reset.css"
import "@roku-ui/vue/components.css"
import "./app.css"
import "virtual:uno.css"
import "@roku-ui/vue/tokens.css"

import { createApp } from "vue"

import App from "./App.vue"

createApp(App).mount("#app")
