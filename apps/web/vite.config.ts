import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import { copy } from "./src/copy.ts";

export default defineConfig({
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
        globIgnores: ["**/workbox-*.js", "**/sw.js"],
        directoryIndex: "",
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
});
