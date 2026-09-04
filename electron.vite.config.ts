import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'node:path'

export default defineConfig({
  // The protocol package is TypeScript source shared with the server; bundle it instead of requiring it.
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@ai-chat-tool/protocol'] })]
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@ai-chat-tool/protocol'] })]
  },
  renderer: {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    }
  }
})
