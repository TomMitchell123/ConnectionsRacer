// Runs after `react-scripts build`.
//
// GitHub Pages only knows about files. A deep link like /daily has no file, so Pages serves
// 404.html with an HTTP 404 status and the SPA redirect inside it bounces the browser to /?/daily.
// People never notice, but Google sees a 404 and will not index the page.
//
// Fix: write build/<route>.html for each public page. Pages serves /daily from daily.html with a
// 200 status and no redirect, and each copy gets its own title, description and canonical URL.
// It also writes build/sitemap.xml from the same list.
const fs = require('fs');
const path = require('path');

const SITE = 'https://connectionsracer.com';
const BUILD = path.join(__dirname, '../build');

const ROUTES = [
  { path: '/', title: 'Connections Racer', priority: '1.0', changefreq: 'weekly' },
  { path: '/daily', title: 'Daily Challenge | Connections Racer', priority: '0.9', changefreq: 'daily' },
  { path: '/leaderboard', title: 'Leaderboard | Connections Racer', priority: '0.6', changefreq: 'daily' },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const template = fs.readFileSync(path.join(BUILD, 'index.html'), 'utf8');
const swap = (html, re, value, label) => {
  if (!re.test(html)) throw new Error(`static-routes: ${label} not found in build/index.html`);
  return html.replace(re, value);
};

for (const route of ROUTES) {
  const url = SITE + (route.path === '/' ? '/' : route.path);
  let html = template;
  html = swap(html, /<title>[^<]*<\/title>/, `<title>${esc(route.title)}</title>`, 'title');
  html = swap(html, /<link rel="canonical" href="[^"]*"\s*\/?>/, `<link rel="canonical" href="${url}"/>`, 'canonical');
  html = swap(html, /<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${url}"/>`, 'og:url');
  html = swap(html, /<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${esc(route.title)}"/>`, 'og:title');
  const file = route.path === '/' ? 'index.html' : `${route.path.slice(1)}.html`;
  fs.writeFileSync(path.join(BUILD, file), html);
  console.log(`static-routes: ${route.path} -> build/${file}`);
}

const today = new Date().toISOString().slice(0, 10);
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${ROUTES.map((r) => `  <url><loc>${SITE}${r.path === '/' ? '/' : r.path}</loc><lastmod>${today}</lastmod><changefreq>${r.changefreq}</changefreq><priority>${r.priority}</priority></url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(BUILD, 'sitemap.xml'), sitemap);
console.log(`static-routes: wrote build/sitemap.xml (${ROUTES.length} urls)`);
