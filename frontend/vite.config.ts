import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // 使用相對路徑，確保部署至 GitHub Pages 子路徑或根網域皆可正常載入靜態資源
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
  },
});
