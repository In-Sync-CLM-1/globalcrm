import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
    cssCodeSplit: false,
    assetsInlineLimit: 8192,
    rollupOptions: {
      output: {
        // 'r2' renames every file once, so browsers holding a bad copy from 9 Dec fetch fresh ones.
        entryFileNames: 'assets/[name]-r2-[hash].js',
        chunkFileNames: 'assets/[name]-r2-[hash].js',
        assetFileNames: 'assets/[name]-r2-[hash][extname]',
        manualChunks: (id) => {
          if (id.includes('node_modules')) {
            if (id.includes('@radix-ui') || id.includes('cmdk') || id.includes('vaul')) {
              return 'vendor-ui';
            }
            if (id.includes('@supabase') || id.includes('@tanstack')) {
              return 'vendor-data';
            }
            // PDF export (jspdf, html2canvas) is loaded only when someone exports: no fixed chunk here, because
            // a fixed chunk made every page load it at start-up.
            if (id.includes('jspdf') || id.includes('html2canvas')) {
              return undefined;
            }
            if (id.includes('echarts') || id.includes('zrender')) {
              return 'vendor-echarts';
            }
            // Only pulled in when someone actually picks an Excel file to import,
            // so keep it out of the always-loaded vendor bundle.
            if (id.includes('read-excel-file')) {
              return 'vendor-excel';
            }
            // The Dialuno softphone (Ajimos only) loads when it is used.
            if (id.includes('/sip.js/')) {
              return 'vendor-softphone';
            }
            return 'vendor';
          }
        },
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./src/test/setup.ts",
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: [
        "node_modules/",
        "src/test/",
        "**/*.d.ts",
        "**/*.config.*",
        "**/dist/**"
      ]
    }
  }
}));
