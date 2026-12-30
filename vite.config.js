import { defineConfig } from "vite";
// Relative base so the same build works at / and under a sub-path such as GitHub Pages /parts-back/.
export default defineConfig({ base: "./", build: { outDir: "dist", assetsInlineLimit: 0 } });
