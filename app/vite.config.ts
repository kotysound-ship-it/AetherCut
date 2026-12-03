import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 화면은 file:// 로 열리므로 상대 경로(./)로 빌드한다.
export default defineConfig({
  plugins: [react()],
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
});
