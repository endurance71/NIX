// Generates the files AI agents read (https://llmstxt.org) from the site's own pages in web/site:
// - web/site/llms.txt: what NiX is and its pages, linked to their Markdown copies;
// - web/site/llms-full.txt: all those pages in one Markdown text;
// - <page>index.html.md next to each page: the page's <main> as clean Markdown;
// - web/site/sitemap.xml and web/site/robots.txt, so search engines and agents find them.
// Run after generate:site and generate:legal-pages; --check verifies web/site matches (deploy-site.sh).
// The converter (scripts/llms/html-to-markdown.mts) is the one ShipApp's own sites use.
import { readFile, writeFile } from 'node:fs/promises';
import { htmlToMarkdown } from './llms/html-to-markdown.mts';

const checkOnly = process.argv.includes('--check');
const ROOT = 'web/site';
const HOST = 'nix.shipapp.pl';

const SITE = {
  name: 'NiX',
  summary:
    'NiX to prywatny komunikator na iPhone’a: zdjęcia, filmy, wiadomości i głosówki, które znikają, tylko dla Twoich ludzi. Bez obcych, bez reklam, bez śledzenia. NiX is a private iPhone messenger for disappearing photos, videos, messages and voice notes, shared only with your people.',
  details:
    'NiX to marka ShipApp (https://shipapp.pl). Kontakt: nix@shipapp.pl. Każda strona ma wersję Markdown pod adresem strony z dopiskiem index.html.md. Every page has a Markdown copy at its address + index.html.md.',
};

// Section, then the page's path on the site (a folder with index.html).
const PAGES = [
  { section: 'Polski', path: '/' },
  { section: 'Polski', path: '/support/' },
  { section: 'Polski', path: '/privacy/', optional: true },
  { section: 'Polski', path: '/terms/', optional: true },
  { section: 'English', path: '/en/' },
  { section: 'English', path: '/support/en/' },
  { section: 'English', path: '/privacy/en/', optional: true },
  { section: 'English', path: '/terms/en/', optional: true },
];

const OTHER_SITES = [
  { url: 'https://shipapp.pl/llms.txt', label: 'ShipApp, the studio behind NiX' },
  { url: 'https://alvuna.shipapp.pl/llms.txt', label: 'Alvuna: Home Assistant on the TV' },
];

const pages = [];
for (const page of PAGES) {
  const html = await readFile(`${ROOT}${page.path}index.html`, 'utf8');
  const url = `https://${HOST}${page.path}`;
  const md = htmlToMarkdown(html, url);
  pages.push({
    ...page,
    url,
    mdFile: `${ROOT}${page.path}index.html.md`,
    mdUrl: `${url}index.html.md`,
    title: md.title,
    description: md.description,
    markdown: md.markdown,
  });
}

const outputs = new Map();
for (const p of pages) {
  outputs.set(
    p.mdFile,
    ['---', `title: ${JSON.stringify(p.title)}`, ...(p.description ? [`description: ${JSON.stringify(p.description)}`] : []), `url: ${p.url}`, '---', '', p.markdown, ''].join('\n'),
  );
}

const link = (p) => `- [${p.title}](${p.mdUrl})${p.description ? `: ${p.description}` : ''}`;
const llms = [`# ${SITE.name}`, '', `> ${SITE.summary}`, '', SITE.details];
for (const section of [...new Set(pages.map((p) => p.section))]) {
  llms.push('', `## ${section}`, '', ...pages.filter((p) => p.section === section && !p.optional).map(link));
}
llms.push('', '## Inne serwisy ShipApp', '', ...OTHER_SITES.map((s) => `- [${s.label}](${s.url})`));
llms.push('', '## Optional', '', ...pages.filter((p) => p.optional).map(link));
outputs.set(`${ROOT}/llms.txt`, `${llms.join('\n')}\n`);

outputs.set(
  `${ROOT}/llms-full.txt`,
  [`# ${SITE.name}\n\n> ${SITE.summary}\n`, ...pages.map((p) => ['---', '', `Adres: ${p.url}`, '', p.markdown, ''].join('\n'))].join('\n'),
);

outputs.set(
  `${ROOT}/sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages
    .map((p) => `  <url><loc>${p.url}</loc></url>`)
    .join('\n')}\n</urlset>\n`,
);
// Invite and sign-in links stay open to link previews; Caddy marks them noindex.
outputs.set(`${ROOT}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: https://${HOST}/sitemap.xml\n`);

let stale = 0;
for (const [file, body] of outputs) {
  if (checkOnly) {
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current !== body) {
      console.error(`${file} is out of date: run npm run generate:llms`);
      stale++;
    }
  } else {
    await writeFile(file, body);
  }
}
if (stale) process.exit(1);
console.log(checkOnly ? `llms files up to date (${outputs.size})` : `Wrote ${outputs.size} files to ${ROOT}`);
