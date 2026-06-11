import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Dev server proxies API + WebSocket to the Node backend on :5174.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5180,
    proxy: {
      "/api": "http://localhost:5174",
      "/ws": { target: "ws://localhost:5174", ws: true },
    },
  },
});
