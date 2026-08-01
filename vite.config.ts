import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Connect, type Plugin } from "vite";
import { downloadGridTemplate } from "./src/download-grid";

const projectRoot = dirname(fileURLToPath(import.meta.url));
const repositoryName = process.env.GITHUB_REPOSITORY?.split("/")[1];
const githubActionsBase = repositoryName ? `/${repositoryName}/` : "/";
const base = process.env.VITE_BASE_PATH ?? (process.env.GITHUB_ACTIONS ? githubActionsBase : "/");
const axiBackendProxyPath = "/__axi_backend";
const axiServiceStatusProxyPath = "/__axi_service_status";
const downloadGridPlaceholder = "<!-- AXICHAT_DOWNLOAD_GRID -->";
const routeDirectories = ["/downloads", "/register", "/donate", "/terms", "/privacy"];
const publicIndexRoutes = new Set(["/downloads", "/donate", "/terms", "/privacy"]);
const basePrefix = base === "/" ? "" : base.replace(/\/$/, "");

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
      const slashlessPath = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : "";
      const relativeRoute = routes.get(slashlessPath);
      if (relativeRoute && publicIndexRoutes.has(relativeRoute)) {
        request.url = `${url.pathname}index.html${url.search}`;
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

export default defineConfig({
  base,
  appType: "mpa",
  plugins: [
    cleanRoutePlugin(),
    {
      name: "axichat-download-grid",
      transformIndexHtml: {
        order: "pre",
        handler(html) {
          return html.replace(downloadGridPlaceholder, downloadGridTemplate.trim());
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
