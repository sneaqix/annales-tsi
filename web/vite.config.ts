import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Served from https://sneaqix.github.io/annales-tsi/
export default defineConfig({
  base: '/annales-tsi/',
  plugins: [react()],
})
