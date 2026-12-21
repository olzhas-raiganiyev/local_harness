import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Рендерер — обычное веб-приложение: в Electron грузится из dist/renderer, в браузере — с dev-сервера.
export default defineConfig({
  root: "src/renderer",
  base: "./",
  plugins: [react()],
  build: { outDir: "../../dist/renderer", emptyOutDir: true },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  // тесты — и рендерера, и main-процесса (терминал): корень пакета, а не src/renderer
  test: { root: import.meta.dirname },
});
