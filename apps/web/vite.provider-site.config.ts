import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

/** Server-only build of the provider direct-site renderer (src/provider-site): one self-contained CommonJS file, no client bundle. */
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  // the shared stylesheets are inlined as they are: no Tailwind pass
  css: { postcss: {} },
  ssr: { noExternal: true, target: "node" },
  build: {
    outDir: "dist-provider-site", emptyOutDir: true, ssr: true, sourcemap: false, target: "node24", minify: false,
    rollupOptions: { input: "src/provider-site/server.ts", output: { format: "cjs", entryFileNames: "server.cjs", codeSplitting: false } },
  },
});
