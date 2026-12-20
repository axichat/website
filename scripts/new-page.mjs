import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { title: { type: 'string' }, description: { type: 'string' }, layout: { type: 'string', default: 'content' } },
});
const route = positionals[0];
const reserved = new Set(['src', 'public', 'design', 'docs', 'test', 'scripts', 'node_modules', 'dist', 'marketing', 'incoming', 'poll-worker', 'plans', 'pricing', 'billing']);
if (positionals.length !== 1 || !route || !/^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/.test(route)
  || reserved.has(route.split('/')[0]) || !values.title?.trim() || !values.description?.trim() || !['content', 'form'].includes(values.layout)) {
  console.error('Usage: npm run page:new -- route --title "Page title" --description "Page description" [--layout content|form]');
  process.exit(1);
}
const registryPath = resolve(root, 'src/pages.json');
const pages = JSON.parse(await readFile(registryPath, 'utf8'));
const file = `${route}/index.html`;
const target = resolve(root, file);
const exists = await access(target).then(() => true, () => false);
if (exists || pages.some(page => page.route === `/${route}/` || page.file === file || page.id === route.replaceAll('/', '__'))) {
  throw new Error(`The page ${route} already exists.`);
}
const escape = value => value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const content = values.layout === 'form'
  ? '<form class="form-stack page-form" method="post" data-page-content></form>'
  : '<section class="form-stack" data-page-content></section>';
const replacements = { TITLE: escape(values.title.trim()), DESCRIPTION: escape(values.description.trim()), ROUTE: `/${route}/`, CONTENT: content };
const template = await readFile(resolve(root, 'design/page-template.html'), 'utf8');
const html = template.replace(/\{\{(TITLE|DESCRIPTION|ROUTE|CONTENT)\}\}/g, (_match, key) => replacements[key]);
const sitemapPath = resolve(root, 'public/sitemap.xml');
const redirectsPath = resolve(root, 'public/_redirects');
const sitemap = (await readFile(sitemapPath, 'utf8')).replace('</urlset>', `  <url><loc>https://axi.chat/${route}/</loc></url>\n</urlset>`);
const redirects = (await readFile(redirectsPath, 'utf8')).replace(/^\/\*/m, `/${route} /${file} 200\n/${route}/ /${file} 200\n/*`);
pages.push({ id: route.replaceAll('/', '__'), file, route: `/${route}/`, layout: values.layout });
await mkdir(dirname(target), { recursive: true });
await writeFile(target, html, { flag: 'wx' });
await writeFile(registryPath, JSON.stringify(pages, null, 2) + '\n');
await writeFile(sitemapPath, sitemap);
await writeFile(redirectsPath, redirects);
console.log(`Created ${file} and registered its build input, clean route, site checks, and sitemap entry.`);
console.log('Use the working patterns at /__design/components/ when filling data-page-content. Run npm run check:design before building.');
