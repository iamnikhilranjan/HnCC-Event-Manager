import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";
import { copy } from "./src/copy.ts";

const version: string = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version;

export default defineConfig(({ command, mode }) => {
  if (command === "build" && process.env.VERCEL === "1") {
    const env = loadEnv(mode, process.cwd(), "VITE_SUPABASE_");
    if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
      throw new Error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY before deploying to Vercel.");
    }
  }
  return {
    define: { __APP_VERSION__: JSON.stringify(version) },
    plugins: [
      {
        name: "app-title",
        transformIndexHtml: () => [
          { tag: "title", children: copy.appName, injectTo: "head" },
        ],
      },
      react(),
      VitePWA({
        injectRegister: "script",
        registerType: "autoUpdate",
        manifest: {
          id: "/",
          name: copy.appName,
          short_name: copy.shortName,
          start_url: "/",
          scope: "/",
          display: "standalone",
          theme_color: "#000000",
          background_color: "#000000",
          icons: [192, 512].map((size) => ({
            src: `/icons/icon-${size}.png`,
            sizes: `${size}x${size}`,
            type: "image/png",
          })),
        },
        workbox: {
          globPatterns: ["**/*.{html,js,css,woff2,png}"],
          // Certificate tools (PDF rendering) are admin-only and large: load on demand, never precache.
          globIgnores: ["**/workbox-*.js", "**/sw.js", "**/Certificates-*.js", "**/pdf-*.js", "**/pdf.worker*"],
          directoryIndex: "",
          navigateFallback: null,
          skipWaiting: true,
          clientsClaim: true,
          runtimeCaching: [
            {
              urlPattern: ({ request, url, sameOrigin }) =>
                sameOrigin && request.mode === "navigate" &&
                !/^\/(?:api|accept-invite)(?:\/|$)/.test(url.pathname),
              handler: "NetworkOnly",
              options: { precacheFallback: { fallbackURL: "/index.html" } },
            },
          ],
          cleanupOutdatedCaches: true,
        },
      }),
    ],
  };
});
