import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] || dirname(fileURLToPath(import.meta.url)) + '/..');
const pages = JSON.parse(await readFile(resolve(root, 'src/pages.json'), 'utf8'));
const files = new Set();
const routes = new Set();
const ids = new Set();
const layouts = new Set(['landing', 'centered', 'registration', 'downloads', 'article', 'pricing', 'form', 'content']);
const sitemap = await readFile(resolve(root, 'public/sitemap.xml'), 'utf8');
const excluded = new Set(['node_modules', 'dist', 'public', 'test', 'scripts', 'src', 'design', 'docs', 'incoming', 'marketing', 'poll-worker']);
const specializedPages = new Set(['index.html', '404.html', 'register/index.html', 'downloads/index.html', 'donate/index.html', 'privacy/index.html', 'terms/index.html']);
async function discover(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || (!prefix && excluded.has(entry.name))) continue;
    const relative = prefix + entry.name;
    if (entry.isDirectory()) await discover(resolve(directory, entry.name), relative + '/');
    else if (entry.name.endsWith('.html')) assert(files.has(relative), `${relative}: register this page in src/pages.json`);
  }
}
for (const page of pages) {
  assert(!files.has(page.file) && !routes.has(page.route) && !ids.has(page.id), `Duplicate page: ${page.file}`);
  assert(layouts.has(page.layout), `${page.file}: unknown layout recipe`);
  assert(!page.file.startsWith('/') && !page.file.split('/').includes('..'), 'Page paths must remain inside the repository');
  assert(!excluded.has(page.file.split('/')[0]), `${page.file}: development tools and assets are not production pages`);
  const expectedRoute = page.file === 'index.html' ? '/' : page.file === '404.html' ? '/404.html' : '/' + page.file.replace(/index\.html$/, '');
  assert.equal(page.route, expectedRoute, `${page.file}: route must match its source file`);
  files.add(page.file); routes.add(page.route); ids.add(page.id);
  const source = await readFile(resolve(root, page.file), 'utf8');
  if (['plans/index.html', 'register/index.html'].includes(page.file)) assert(source.includes('<!-- AXICHAT_PRICING -->'), `${page.file}: reuse the shared pricing section`);
  if (['recovery/index.html', 'register/index.html'].includes(page.file)) assert(source.includes('<!-- AXICHAT_RECOVERY -->'), `${page.file}: reuse the shared recovery section`);
  const sections = source
    .replace(/<!-- AXICHAT_PRICING -->/g, await readFile(resolve(root, 'src/pricing-section.html'), 'utf8'))
    .replace(/<!-- AXICHAT_RECOVERY -->/g, await readFile(resolve(root, 'src/recovery-section.html'), 'utf8'));
  if (['plans/index.html', 'register/index.html'].includes(page.file)) assert(sections.includes('<!-- AXICHAT_FREE_ACCOUNT_FEATURES -->'), `${page.file}: reuse the shared free-account feature list`);
  const html = sections.replace(/<!-- AXICHAT_FREE_ACCOUNT_FEATURES -->/g, await readFile(resolve(root, 'src/free-account-features.html'), 'utf8'));
  assert(!/<input\b[^>]*(?:type="password"|name="(?:username|password)"|autocomplete="(?:username|current-password|new-password)")/.test(html), `${page.file}: reuse AXICHAT_USERNAME and AXICHAT_PASSWORD fields`);
  assert(!/class="[^"]*\bpage-links\b/.test(html), `${page.file}: use the shared footer instead of a duplicate navigation row`);
  for (const partial of ['AXICHAT_BRAND_HEAD', 'AXICHAT_HEADER', 'AXICHAT_FOOTER']) {
    assert.equal(html.split(`<!-- ${partial} -->`).length, 2, `${page.file}: exactly one shared ${partial}`);
  }
  assert(!/<style\b/i.test(html), `${page.file}: put styles in shared components.css or site.css`);
  assert(!/<link\b[^>]*rel="stylesheet"/i.test(html), `${page.file}: inherit the shared styles through AXICHAT_BRAND_HEAD`);
  assert(!/<(?:header|footer)\b/i.test(html), `${page.file}: inherit shared navigation and footer`);
  if (page.route !== '/404.html') assert(sitemap.includes(`https://axi.chat${page.route}</loc>`), `${page.file}: missing sitemap entry`);
  if (!specializedPages.has(page.file)) {
    assert(/<body\b[^>]*class="[^"]*\b(?:content-page|account-page)\b/.test(html), `${page.file}: inherit the shared content typography`);
    assert(/<main\b[^>]*class="[^"]*\bpage-layout\b/.test(html), `${page.file}: use the page-layout recipe`);
    assert(/class="[^"]*\bpage-heading\b/.test(html), `${page.file}: use the shared page heading`);
    const markup = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
    assert(!/\bstyle\s*=/.test(markup), `${page.file}: use shared tokens and components instead of inline styles`);
    assert(!/\b(?:text|bg|border|rounded|p[trblxy]?|m[trblxy]?|gap)-\[/.test(markup), `${page.file}: use shared type and spacing roles instead of arbitrary utility values`);
    for (const match of markup.matchAll(/<(input|select|textarea|button)\b[^>]*>/g)) {
      const tag = match[0];
      if (match[1] === 'button') assert(/class="[^"]*\b(primary-action|secondary-action|text-action)\b/.test(tag), `${page.file}: button must use a shared action role`);
      else if (!/type="(?:checkbox|radio|hidden)"/.test(tag)) assert(/class="[^"]*\bfield-control\b/.test(tag), `${page.file}: field must use the shared field-control`);
    }
    if (/<form\b/.test(markup)) assert(/\bform-stack\b/.test(markup), `${page.file}: use the shared form-stack recipe`);
  }
}
await discover(root);
for (const path of ['design/components.html', 'design/page-template.html']) await access(resolve(root, path));
console.log(`Verified ${pages.length} registered pages: shared shell, layout recipes, forms, controls, and sitemap coverage.`);
