import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { defineConfig, type Plugin } from "vite";

/** Writes a .br and a .gz next to every text file of the build; the server sends those (src/app.ts, preCompressed). */
function precompress(): Plugin {
  return {
    name: "precompress",
    apply: "build",
    writeBundle: {
      order: "post",
      handler({ dir }, bundle) {
        for (const name of Object.keys(bundle).filter((n) => /\.(js|css|html|svg)$/.test(n))) {
          const file = join(dir!, name);
          const content = readFileSync(file);
          writeFileSync(`${file}.br`, brotliCompressSync(content));
          writeFileSync(`${file}.gz`, gzipSync(content, { level: 9 }));
        }
      },
    },
  };
}

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react(), tailwindcss(), precompress()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Libraries in a file of their own: its name stays the same across app-only deploys, so devices keep it.
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: "vendor", test: /node_modules[\\/]/ }] } } },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    proxy: { "/api": "http://127.0.0.1:8790" },
  },
});
