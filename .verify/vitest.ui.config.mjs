import { defineConfig } from 'vitest/config'
import vuePlugin from '/workspace/frontend/node_modules/@vitejs/plugin-vue/dist/index.mjs'

export default defineConfig({
  root: '/workspace/frontend',
  plugins: [vuePlugin()],
  resolve: {
    alias: { '@': '/workspace/frontend/src' },
  },
  server: {
    fs: { allow: ['/workspace'] },
  },
  test: {
    environment: 'happy-dom',
    globals: true,
    include: ['.ui-verify/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
})
