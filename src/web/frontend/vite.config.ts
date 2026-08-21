import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Frontend for OpenMind Actions.
// The Flask backend runs at 127.0.0.1:8410; /api is proxied there in dev.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8410",
        changeOrigin: true,
      },
    },
  },
});
