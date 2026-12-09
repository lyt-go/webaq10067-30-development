import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { installReviewGlobalApi } from './api/review-service'
import './styles/global.css'

installReviewGlobalApi()

const app = createApp(App)
app.use(router)
app.mount('#app')
