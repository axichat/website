import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Connect, type Plugin } from "vite";
import { downloadGridTemplate } from "./src/download-grid";
import { defaultLandingTypeface, landingTypefaces, renderSiteHtml, siteIconLinks } from "./src/site-template";

const projectRoot = dirname(fileURLToPath(import.meta.url));
const repositoryName = process.env.GITHUB_REPOSITORY?.split("/")[1];
const githubActionsBase = repositoryName ? `/${repositoryName}/` : "/";
const base = process.env.VITE_BASE_PATH ?? (process.env.GITHUB_ACTIONS ? githubActionsBase : "/");
const axiBackendProxyPath = "/__axi_backend";
const axiServiceStatusProxyPath = "/__axi_service_status";
const downloadGridPlaceholder = "<!-- AXICHAT_DOWNLOAD_GRID -->";
const routeDirectories = ["/downloads", "/register", "/donate", "/terms", "/privacy"];
const basePrefix = base === "/" ? "" : base.replace(/\/$/, "");

function fingerprintPublicAssets(html: string) {
  return html.replace(/((?:%BASE_URL%|https:\/\/axi\.chat\/)([^"'\s<>?]+))\?v=asset/g,
    (_match, url: string, path: string) => {
      const bytes = readFileSync(resolve(projectRoot, "public", path));
      return `${url}?v=${createHash("sha256").update(bytes).digest("hex").slice(0, 12)}`;
    });
}

function cleanRoutePlugin(): Plugin {
  const routes = new Map(routeDirectories.map((route) => [`${basePrefix}${route}`, route]));
  const install = (middlewares: Connect.Server) => {
    middlewares.use((request, response, next) => {
      if (!request.url || (request.method !== "GET" && request.method !== "HEAD")) {
        next();
        return;
      }
      const url = new URL(request.url, "http://vite.local");
      const route = routes.get(url.pathname);
      if (route) {
        response.statusCode = 308;
        response.setHeader("Location", `${url.pathname}/${url.search}`);
        response.end();
        return;
      }
      next();
    });
  };

  return {
    name: "axichat-clean-routes",
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}

function typographyPreviewPlugin(): Plugin {
  return {
    name: "axichat-typography-preview",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url || "/", "http://vite.local");
        if (url.pathname !== `${basePrefix}/__design/type/` && url.pathname !== `${basePrefix}/__design/type`) return next();
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        const data = JSON.stringify({ base, typefaces: landingTypefaces, defaultTypeface: defaultLandingTypeface }).replace(/</g, "\\u003c");
        const html = readFileSync(resolve(projectRoot, "design/typography-preview.html"), "utf8")
          .replace("<!-- PREVIEW_FAVICONS -->", fingerprintPublicAssets(siteIconLinks).replace(/%BASE_URL%/g, base))
          .replace("<!-- TYPEFACE_DATA -->", data);
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.setHeader("Cache-Control", "no-store");
        response.end(request.method === "HEAD" ? "" : html);
      });
    },
  };
}

export default defineConfig({
  base,
  appType: "mpa",
  plugins: [
    cleanRoutePlugin(),
    typographyPreviewPlugin(),
    {
      name: "axichat-download-grid",
      transformIndexHtml: {
        order: "pre",
        handler(html, context) {
          const typeface = context.server
            ? new URL(context.originalUrl || context.path, "http://vite.local").searchParams.get("type") || defaultLandingTypeface
            : defaultLandingTypeface;
          return fingerprintPublicAssets(renderSiteHtml(html.replace(downloadGridPlaceholder, downloadGridTemplate.trim()), typeface));
        },
      },
    },
  ],
  build: {
    rollupOptions: {
      input: {
        main: resolve(projectRoot, "index.html"),
        notFound: resolve(projectRoot, "404.html"),
        register: resolve(projectRoot, "register/index.html"),
        downloads: resolve(projectRoot, "downloads/index.html"),
        donate: resolve(projectRoot, "donate/index.html"),
        privacy: resolve(projectRoot, "privacy/index.html"),
        terms: resolve(projectRoot, "terms/index.html"),
      },
    },
  },
  server: {
    proxy: {
      [axiBackendProxyPath]: {
        target: "https://axi.im",
        changeOrigin: true,
        secure: true,
        rewrite: (path) => path.replace(new RegExp(`^${axiBackendProxyPath}`), ""),
      },
      [axiServiceStatusProxyPath]: {
        target: "https://axi.im:8443",
        changeOrigin: true,
        secure: true,
        rewrite: () => "/status",
      },
    },
  },
});
