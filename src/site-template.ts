export const siteIconLinks = `<link rel="icon" type="image/x-icon" sizes="16x16 32x32" href="%BASE_URL%favicon-tab.ico?v=asset" />
    <link rel="icon" type="image/png" sizes="16x16" href="%BASE_URL%favicon-tab-16.png?v=asset" />
    <link rel="icon" type="image/png" sizes="32x32" href="%BASE_URL%favicon-tab-32.png?v=asset" />`;

const brandHead = `<meta name="theme-color" content="#ffffff" media="all" data-theme-color="light" />
    <meta name="theme-color" content="#090909" media="not all" data-theme-color="dark" />
    <meta property="og:image" content="https://axi.chat/images/brand/axichat_banner.png?v=asset" />
    <meta property="og:image:alt" content="Axichat banner" />
    <meta name="twitter:image" content="https://axi.chat/images/brand/axichat_banner.png?v=asset" />
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "Organization",
        "@id": "https://axi.chat/#organization",
        "name": "Axichat LLC",
        "alternateName": "Axichat",
        "url": "https://axi.chat/",
        "logo": "https://axi.chat/images/brand/app_icon_source.png?v=asset",
        "email": "support@axi.chat",
        "sameAs": [
          "https://github.com/axichat",
          "https://gitlab.com/axichat",
          "https://mastodon.social/@axichat"
        ]
      }
    </script>
    <script src="%BASE_URL%config.js"></script>
    ${siteIconLinks}
    <link rel="apple-touch-icon" sizes="180x180" href="%BASE_URL%apple-icon-180x180.png?v=asset" />
    <link rel="manifest" href="%BASE_URL%manifest.json?v=asset" />
    <meta name="msapplication-TileColor" content="#ffffff" />
    <meta name="msapplication-TileImage" content="%BASE_URL%ms-icon-144x144.png?v=asset" />
    <link rel="stylesheet" href="%BASE_URL%components.css?v=asset" />
    <link rel="stylesheet" href="/src/index.css" />
    <link rel="stylesheet" href="%BASE_URL%site.css?v=asset" />
    <link rel="stylesheet" href="%BASE_URL%landing-type.css?v=asset" />
    <!-- AXICHAT_DOWNLOAD_STYLES -->
    <link rel="stylesheet" href="%BASE_URL%dark.css?v=asset" media="not all" data-dark-styles />
    <script src="%BASE_URL%theme.js?v=asset"></script>
    <script src="%BASE_URL%site.js?v=asset" defer></script>`;
const brandLink = `<a href="%BASE_URL%" aria-label="Axichat home" class="axi-title">
              <span class="axi-title__logo-frame" aria-hidden="true">
                <img src="%BASE_URL%images/brand/app_icon_foreground.svg?v=asset" alt="" class="axi-title__logo brand-logo" />
              </span>
              <span class="axi-title__text">Axichat</span>
            </a>`;
const themeToggle = `<button type="button" class="theme-toggle hidden sm:inline-flex" data-theme-toggle role="switch" aria-checked="false" aria-label="Dark mode" hidden>
                <span class="theme-toggle__track" aria-hidden="true"></span>
                <span class="theme-toggle__thumb" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" class="theme-toggle__icon theme-toggle__sun">
                    <circle cx="12" cy="12" r="3.5" stroke="currentColor" stroke-width="1.8" />
                    <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                  <svg viewBox="0 0 24 24" fill="none" class="theme-toggle__icon theme-toggle__moon">
                    <path d="M20 15.2A8.5 8.5 0 0 1 8.8 4a8.5 8.5 0 1 0 11.2 11.2Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
                  </svg>
                </span>
              </button>`;
const signupHeader = `<header class="site-header site-header--signup"><div class="site-shell"><div class="site-header-row flex items-center justify-between gap-3">${brandLink}<div class="site-header-actions">${themeToggle}</div></div></div></header>`;
const siteHeader = `<header class="site-header sticky top-0 z-50 border-b border-black/10 bg-white/90 backdrop-blur">
        <div class="site-shell">
          <div class="site-header-row relative flex h-16 items-center justify-between gap-3">
            ${brandLink}

            <nav aria-label="Main navigation" class="hidden items-center gap-5 xl:absolute xl:left-1/2 xl:flex xl:-translate-x-1/2">
              <a href="%BASE_URL%plans/" class="text-sm text-black/70 transition hover:text-black">Pricing</a>
              <a href="%BASE_URL%downloads/" class="text-sm text-black/70 transition hover:text-black">Downloads</a>
              <a href="%BASE_URL%#features" class="text-sm text-black/70 transition hover:text-black">Features</a>
              <a href="%BASE_URL%#faq" class="text-sm text-black/70 transition hover:text-black">FAQ</a>
              <a href="%BASE_URL%#about" class="text-sm text-black/70 transition hover:text-black">Roadmap</a>
              <a href="%BASE_URL%#contact" class="text-sm text-black/70 transition hover:text-black">Contact</a>
            </nav>

            <div class="site-header-actions flex items-center gap-2">
              ${themeToggle}

              <a
                id="github-link"
                href="https://github.com/axichat/axichat"
                target="_blank"
                rel="noreferrer"
                aria-label="Open Axichat on GitHub"
                class="github-link inline-flex h-10 min-w-10 items-center justify-center gap-1.5 squircle-control px-1.5 text-black transition hover:bg-black/[0.04] focus:outline-none focus:ring-2 focus:ring-black/25"
              >
                <svg viewBox="0 0 24 24" fill="none" class="github-mark h-5 w-5 shrink-0" aria-hidden="true">
                  <path
                    d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.438 9.8 8.207 11.387.6.113.793-.262.793-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.757-1.333-1.757-1.089-.745.083-.73.083-.73 1.205.085 1.84 1.236 1.84 1.236 1.07 1.835 2.807 1.305 3.492.998.108-.775.418-1.305.762-1.605-2.665-.303-5.466-1.332-5.466-5.93 0-1.31.468-2.38 1.235-3.22-.123-.303-.535-1.523.117-3.176 0 0 1.008-.322 3.3 1.23a11.5 11.5 0 0 1 3.004-.404c1.02.005 2.047.138 3.004.404 2.29-1.552 3.296-1.23 3.296-1.23.653 1.653.241 2.873.118 3.176.77.84 1.234 1.91 1.234 3.22 0 4.61-2.807 5.625-5.479 5.922.43.37.823 1.096.823 2.21 0 1.594-.015 2.88-.015 3.273 0 .318.19.694.8.576C20.565 21.796 24 17.298 24 12 24 5.37 18.63 0 12 0z"
                    fill="currentColor"
                  />
                </svg>
                <span id="github-star-count" class="github-star-count items-center gap-0.5 text-xs font-semibold tabular-nums">
                  <svg viewBox="0 0 24 24" class="h-3 w-3 shrink-0" aria-hidden="true">
                    <path d="m12 2.6 2.86 5.8 6.4.93-4.63 4.51 1.09 6.37L12 17.2l-5.72 3.01 1.09-6.37-4.63-4.51 6.4-.93L12 2.6Z" fill="currentColor" />
                  </svg>
                  <span id="github-star-count-value"></span>
                </span>
              </a>

              <a
                href="%BASE_URL%register/"
                aria-label="Register an axi.im account"
                class="account-cta primary-action axi-button-bounce hidden shrink-0 text-[10px] xl:inline-flex xl:text-xs flex-wrap items-center justify-center gap-x-1 px-4 py-2"
              >
                <span>Register</span>
                <span class="username-shimmer">@axi.im</span>
              </a>

              <details id="mobile-navigation" class="relative xl:hidden">
                <summary
                  aria-label="Navigation menu"
                  class="mobile-menu-summary inline-flex h-10 w-10 cursor-pointer items-center justify-center squircle-control text-black transition hover:bg-black/[0.04] focus:outline-none focus:ring-2 focus:ring-black/25"
                >
                  <svg viewBox="0 0 24 24" fill="none" class="h-6 w-6" aria-hidden="true">
                    <path d="M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                    <path d="M4 12h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                    <path d="M4 17h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                  </svg>
                </summary>

                <nav aria-label="Mobile navigation" class="passive-card absolute right-0 top-full mt-2 flex w-56 flex-col gap-1 p-3 shadow-xl">
                  <a href="%BASE_URL%plans/" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Pricing</a>
                  <a href="%BASE_URL%downloads/" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Downloads</a>
                  <a href="%BASE_URL%#features" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Features</a>
                  <a href="%BASE_URL%#faq" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">FAQ</a>
                  <a href="%BASE_URL%#about" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Roadmap</a>
                  <a href="%BASE_URL%#contact" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Contact</a>
                  <a href="%BASE_URL%billing/" class="mobile-account-link squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Billing</a>
                  <a href="%BASE_URL%recovery/" class="squircle-control px-3 py-2 text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black">Recovery settings</a>
                  <button
                    type="button"
                    class="theme-toggle-menu inline-flex w-full items-center gap-3 squircle-control px-3 py-2 text-left text-sm text-black/75 transition hover:bg-black/[0.03] hover:text-black sm:hidden"
                    data-theme-toggle
                    role="switch"
                    aria-checked="false"
                    aria-label="Dark mode"
                    hidden
                  >
                    <span class="theme-toggle-visual" aria-hidden="true">
                      <span class="theme-toggle__thumb">
                        <svg viewBox="0 0 24 24" fill="none" class="theme-toggle__icon theme-toggle__sun">
                          <circle cx="12" cy="12" r="3.5" stroke="currentColor" stroke-width="1.8" />
                          <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                        </svg>
                        <svg viewBox="0 0 24 24" fill="none" class="theme-toggle__icon theme-toggle__moon">
                          <path d="M20 15.2A8.5 8.5 0 0 1 8.8 4a8.5 8.5 0 1 0 11.2 11.2Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
                        </svg>
                      </span>
                    </span>
                    <span data-theme-toggle-label>Dark mode</span>
                  </button>
                  <a
                    href="%BASE_URL%register/"
                    aria-label="Register an axi.im account"
                    class="account-cta primary-action axi-button-bounce mt-2 w-fit text-xs inline-flex flex-wrap items-center justify-center gap-x-1 px-4 py-2"
                  >
                    <span>Register</span>
                    <span class="username-shimmer">@axi.im</span>
                  </a>
                </nav>
              </details>
            </div>
          </div>
        </div>
      </header>`;
function siteFooter() {
  return `<footer class="site-footer border-t border-black/10 py-12">
        <div class="site-shell">
          <div class="footer-layout">
            <div class="flex max-w-sm flex-col gap-2">
              <a class="axi-title footer-brand" href="%BASE_URL%"><span class="axi-title__logo-frame" aria-hidden="true"><img class="axi-title__logo" src="%BASE_URL%images/brand/app_icon_foreground.svg?v=asset" alt="" /></span><span class="axi-title__text">Axichat</span></a>
              <div class="text-sm leading-relaxed text-black/65">Open-source chat, email, and calendar software from Axichat LLC.</div>
              <div class="mt-2 text-xs text-black/60">© <span id="footer-year">2026</span> Axichat LLC</div>
              <a href="%BASE_URL%LICENSE.txt" class="text-xs text-black/60 transition hover:text-black">AGPL-3.0</a>
            </div>

            <nav class="footer-navigation" aria-label="Footer">
            <div>
              <h2 class="footer-heading">Product</h2>
              <div class="footer-links">
                <a href="%BASE_URL%plans/" class="text-sm text-black/70 transition hover:text-black">Pricing</a>
                <a href="%BASE_URL%downloads/" class="text-sm text-black/70 transition hover:text-black">Downloads</a>
              </div>
            </div>

            <div>
              <h2 class="footer-heading">Account</h2>
              <div class="footer-links">
                <a href="%BASE_URL%register/" aria-label="Register an axi.im account" class="account-cta primary-action axi-button-bounce w-fit px-4 py-2 text-[11px] sm:text-xs inline-flex flex-wrap items-center justify-center gap-x-1"><span>Register</span><span class="username-shimmer">@axi.im</span></a>
                <a href="%BASE_URL%billing/" class="text-sm text-black/70 transition hover:text-black">Billing</a>
                <a href="%BASE_URL%recovery/" class="text-sm text-black/70 transition hover:text-black">Recovery settings</a>
              </div>
            </div>

            <div>
              <h2 class="footer-heading">Project</h2>
              <div class="footer-links">
                <a href="%BASE_URL%donate/" class="text-sm text-black/70 transition hover:text-black">Donate</a>
                <a href="https://github.com/axichat/axichat" target="_blank" rel="noreferrer" class="inline-flex items-center gap-2 text-sm text-black/70 transition hover:text-black">
                    <svg viewBox="0 0 24 24" fill="none" class="h-4 w-4" aria-hidden="true">
                      <path
                        d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.438 9.8 8.207 11.387.6.113.793-.262.793-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.757-1.333-1.757-1.089-.745.083-.73.083-.73 1.205.085 1.84 1.236 1.84 1.236 1.07 1.835 2.807 1.305 3.492.998.108-.775.418-1.305.762-1.605-2.665-.303-5.466-1.332-5.466-5.93 0-1.31.468-2.38 1.235-3.22-.123-.303-.535-1.523.117-3.176 0 0 1.008-.322 3.3 1.23a11.5 11.5 0 0 1 3.004-.404c1.02.005 2.047.138 3.004.404 2.29-1.552 3.296-1.23 3.296-1.23.653 1.653.241 2.873.118 3.176.77.84 1.234 1.91 1.234 3.22 0 4.61-2.807 5.625-5.479 5.922.43.37.823 1.096.823 2.21 0 1.594-.015 2.88-.015 3.273 0 .318.19.694.8.576C20.565 21.796 24 17.298 24 12 24 5.37 18.63 0 12 0z"
                        fill="currentColor"
                      />
                    </svg>
                    GitHub
                </a>
                <a href="https://gitlab.com/axichat/axichat" target="_blank" rel="noreferrer" class="inline-flex items-center gap-2 text-sm text-black/70 transition hover:text-black">
                    <svg viewBox="0 0 24 24" fill="none" class="h-4 w-4" aria-hidden="true">
                      <path
                        d="M23.955 13.257 20.732 2.66a.6.6 0 0 0-1.145 0l-2.81 8.64H7.223l-2.81-8.64a.6.6 0 0 0-1.145 0L.045 13.257a.6.6 0 0 0 .223.678L12 22.485l11.732-8.55a.6.6 0 0 0 .223-.678Z"
                        fill="currentColor"
                      />
                    </svg>
                    GitLab
                </a>
                <a href="https://mastodon.social/@axichat" target="_blank" rel="noreferrer" class="inline-flex items-center gap-2 text-sm text-black/70 transition hover:text-black">
                  <img src="%BASE_URL%images/brand/mastodon_logo_purple.svg" alt="" class="h-4 w-4" aria-hidden="true" />
                  Mastodon
                </a>
              </div>
            </div>

            <div>
              <h2 class="footer-heading">Legal</h2>
              <div class="footer-links">
                <a href="%BASE_URL%terms/" class="text-sm text-black/70 transition hover:text-black">Terms</a>
                <a href="%BASE_URL%privacy/" class="text-sm text-black/70 transition hover:text-black">Privacy</a>
                <a href="%BASE_URL%LICENSE.txt" class="text-sm text-black/70 transition hover:text-black">License</a>
              </div>
            </div>
            </nav>
          </div>

          <div class="status-embed">
            <iframe data-status-badge="https://status.axi.chat/badge" src="https://status.axi.chat/badge?theme=light" title="Axichat service status" width="250" height="30" frameborder="0" scrolling="no" style="color-scheme: normal" loading="lazy"></iframe>
          </div>
        </div>
      </footer>`;
}
export const landingTypefaces = {
  inter: { name: "Inter", description: "Neutral, compact letterforms" },
  plex: { name: "IBM Plex Sans", description: "More distinctive, open letterforms" },
  source: { name: "Source Sans 3", description: "Softer, narrower letterforms" },
} as const;
export const defaultLandingTypeface = "inter";

export function renderSiteHtml(html: string, requestedTypeface: string = defaultLandingTypeface) {
  const home = /<body\b[^>]*class="[^"]*\bhome-page\b/.test(html);
  const account = /<body\b[^>]*class="[^"]*\b(?:account-page|content-page)\b/.test(html);
  if (home || account) {
    const typeface = Object.prototype.hasOwnProperty.call(landingTypefaces, requestedTypeface) ? requestedTypeface : defaultLandingTypeface;
    html = html.replace(/<html\b/, `<html data-landing-typeface="${typeface}"`);
  }
  const registration = /<body\b[^>]*class="[^"]*\bregister-page\b/.test(html);
  const downloads = /<body\b[^>]*class="[^"]*\bdownloads-page\b/.test(html);
  const brand = brandHead.replace('<!-- AXICHAT_DOWNLOAD_STYLES -->', downloads
    ? '<link rel="stylesheet" href="%BASE_URL%download-grid.css?v=asset" />' : '');
  const mainId = html.match(/<main\b[^>]*\bid="([^"]+)"/)?.[1] || 'main-content';
  const skipLink = `<a class="skip-link" href="#${mainId}">Skip to content</a>`;
  const page = html.replace(/<main\b([^>]*)>/, (tag, attributes: string) =>
    /\bid=/.test(attributes) ? tag : `<main id="${mainId}"${attributes}>`);
  return page.replace('<!-- AXICHAT_BRAND_HEAD -->', brand)
    .replace('<!-- AXICHAT_HEADER -->', `${skipLink}\n${registration ? signupHeader : siteHeader}`)
    .replace('<!-- AXICHAT_FOOTER -->', siteFooter());
}
