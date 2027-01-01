import { dirname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv, type Connect, type Plugin } from "vite";
import { downloadGridTemplate } from "./src/download-grid";
import { renderAccountFields } from "./src/account-field-template";
import { defaultLandingTypeface, landingTypefaces, renderSiteHtml, siteIconLinks } from "./src/site-template";
import pages from "./src/pages.json";

const projectRoot = dirname(fileURLToPath(import.meta.url));
const repositoryName = process.env.GITHUB_REPOSITORY?.split("/")[1];
const githubActionsBase = repositoryName ? `/${repositoryName}/` : "/";
const base = process.env.VITE_BASE_PATH ?? (process.env.GITHUB_ACTIONS ? githubActionsBase : "/");
const downloadGridPlaceholder = "<!-- AXICHAT_DOWNLOAD_GRID -->";
const routeDirectories = pages.filter(page => page.route !== "/" && page.route.endsWith("/")).map(page => page.route.slice(0, -1));
const basePrefix = base === "/" ? "" : base.replace(/\/$/, "");

function securityPolicyPlugin(backend: URL, pollBaseUrl?: string): Plugin {
  const turnstile = "https://challenges.cloudflare.com";
  return {
    name: "axichat-content-security-policy",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, context) {
        const verification = context.path === "/turnstile/index.html";
        const registration = context.path === "/register/index.html";
        const donations = context.path === "/donate/index.html";
        const scripts = ["'self'"];
        const account = html.includes('id="account-nav"');
        const frames: string[] = verification ? [] : ["https://status.axi.chat/badge"];
        const connections = verification ? ["'self'"] : ["'self'", backend.origin];
        if (!account && !verification) connections.push("https://api.github.com");
        if (registration || verification) {
          scripts.push(turnstile);
          frames.push(turnstile);
        }
        if (registration) {
          connections.push("https://api.pwnedpasswords.com", "https://status.axi.chat");
          if (pollBaseUrl) connections.push(new URL(pollBaseUrl).origin);
        }
        for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/gi)) {
          const digest = createHash("sha256").update(code.replace(/\r\n?/g, "\n")).digest("base64");
          scripts.push(`'sha256-${digest}'`);
        }
        const content = [
          "default-src 'none'", "base-uri 'none'", "form-action 'none'",
          `script-src ${scripts.join(" ")}`, "script-src-attr 'none'",
          "style-src 'self' 'unsafe-inline'", "style-src-elem 'self'", "style-src-attr 'unsafe-inline'",
          "font-src 'self'", "manifest-src 'self'", "media-src 'self'",
          donations ? "img-src 'self' https://img.buymeacoffee.com https://storage.ko-fi.com" : "img-src 'self'",
          `connect-src ${connections.join(" ")}`, `frame-src ${frames.join(" ")}`,
        ].join("; ");
        return html.replace(/<meta charset="UTF-8" \/>/i, match =>
          `${match}\n    <meta http-equiv="Content-Security-Policy" content="${content}" />`);
      },
    },
  };
}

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
      if (url.pathname.startsWith(basePrefix) && /^\/(plans|billing|pricing)(?:\/(?:index\.html)?)?$/.test(url.pathname.slice(basePrefix.length))) {
        response.writeHead(301, { Location: base });
        response.end();
        return;
      }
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

function componentsPreviewPlugin(): Plugin {
  return {
    name: "axichat-components-preview",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const url = new URL(request.url || "/", "http://vite.local");
        if (![`${basePrefix}/__design/components`, `${basePrefix}/__design/components/`].includes(url.pathname)) return next();
        if (request.method !== "GET" && request.method !== "HEAD") return next();
        try {
          const source = readFileSync(resolve(projectRoot, "design/components.html"), "utf8");
          const html = await server.transformIndexHtml(url.pathname, source);
          response.setHeader("Content-Type", "text/html; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(request.method === "HEAD" ? "" : html);
        } catch (error) { next(error); }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, projectRoot, "VITE_AXI_"), ...process.env };
  const source = readFileSync(resolve(projectRoot, "public/config.js"), "utf8");
  const defaults = JSON.parse(source.slice(source.indexOf("=") + 1).replace(/;\s*$/, ""));
  const config = {
    backendBaseUrl: env.VITE_AXI_BACKEND_BASE_URL || (mode === "staging" ? "https://stage.axi.im" : defaults.backendBaseUrl),
    accountDomain: env.VITE_AXI_ACCOUNT_DOMAIN || defaults.accountDomain,
    environment: mode === "staging" ? "sandbox" : "production",
    turnstileSiteKey: mode === "staging" ? "0x4AAAAAAF1oCNCYrHJoFdA9" : defaults.turnstileSiteKey,
    pollBaseUrl: defaults.pollBaseUrl,
  };
  const backend = new URL(config.backendBaseUrl);
  if (mode !== "staging" && (config.environment !== "production" || backend.hostname === "stage.axi.im" || backend.protocol !== "https:")) {
    throw new Error("Production configuration must not use staging or a non-HTTPS backend.");
  }
  if (mode === "staging" && backend.hostname === "axi.im") throw new Error("The sandbox preview must not use the production account backend.");
  const configJs = `window.AXI_CONFIG = ${JSON.stringify(config)};\n`;
  const configurationPlugin: Plugin = {
    name: "axichat-public-deployment-config",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== `${basePrefix}/config.js`) return next();
        response.setHeader("Content-Type", "application/javascript");
        response.setHeader("Cache-Control", "no-store");
        response.end(configJs);
      });
    },
    // Vite copies public/ verbatim, including local Finder metadata.
    writeBundle({ dir }) {
      if (dir) rmSync(resolve(dir, ".DS_Store"), { force: true });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "config.js", source: configJs });
    },
  };
  return {
  base,
  appType: "mpa",
  optimizeDeps: { include: ["@zip.js/zip.js/lib/zip-core-native.js"] },
  plugins: [
    configurationPlugin,
    securityPolicyPlugin(backend, config.pollBaseUrl),
    cleanRoutePlugin(),
    typographyPreviewPlugin(),
    componentsPreviewPlugin(),
    {
      name: "axichat-download-grid",
      transformIndexHtml: {
        order: "pre",
        handler(html, context) {
          const typeface = context.server
            ? new URL(context.originalUrl || context.path, "http://vite.local").searchParams.get("type") || defaultLandingTypeface
            : defaultLandingTypeface;
          const sections = html
            .replace("<!-- AXICHAT_ACCOUNT -->", () => readFileSync(resolve(projectRoot, "src/account-section.html"), "utf8").trim())
            .replace("<!-- AXICHAT_RECOVERY -->", () => readFileSync(resolve(projectRoot, "src/recovery-section.html"), "utf8").trim())
            .replace("<!-- AXICHAT_STORAGE -->", () => readFileSync(resolve(projectRoot, "src/storage-section.html"), "utf8").trim());
          return fingerprintPublicAssets(renderSiteHtml(renderAccountFields(sections).replace(downloadGridPlaceholder, downloadGridTemplate.trim()), typeface));
        },
      },
    },
  ],
  build: {
    rollupOptions: {
      input: Object.fromEntries(pages.map(page => [page.id, resolve(projectRoot, page.file)])),
    },
  },
  };
});
