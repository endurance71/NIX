import { readFile } from 'node:fs/promises';

const appStoreUrl = 'https://apps.apple.com/app/id6791332379';
const expectedAppId = '9Q39P5MUT9.com.damianmotylinski.nixapp';
const baseUrl = process.argv[2]?.replace(/\/+$/, '');
const failures = [];

// The invite host is nix.shipapp.pl (web/site, served by Caddy; see docs/website.md). web/invite is
// the old SEOHOST copy, kept until the links shared from nix.damianmotylinski.pl have expired.
const [html, authConfirmHtml, association, legalSource] = await Promise.all([
  readFile('web/site/invite/index.html', 'utf8'),
  readFile('web/site/auth/confirm/index.html', 'utf8'),
  readFile('web/site/.well-known/apple-app-site-association', 'utf8'),
  readFile('src/lib/legalDocuments.ts', 'utf8'),
]);
const legalVersion = legalSource.match(/version: '([^']+)'/)?.[1];
if (!legalVersion) throw new Error('Legal document version is missing');
const publicPages = [
  ['privacy/', legalVersion], ['privacy/en/', legalVersion],
  ['terms/', legalVersion], ['terms/en/', legalVersion],
  ['support/', 'Usunięcie konta'], ['support/en/', 'Deleting your account'],
];

function validatePublicPage(path, text, marker, location) {
  if (!text.includes(marker)) failures.push(`${location} /${path} is missing its version or support content`);
  if (!text.includes('nix@shipapp.pl')) failures.push(`${location} /${path} is missing the contact`);
  if (!text.includes('Azure')) failures.push(`${location} /${path} must disclose Azure screening`);
  if (path.startsWith('privacy') && !/OVH(cloud| SAS)/.test(text)) failures.push(`${location} /${path} must disclose the video worker hosting`);
  const language = path.includes('/en/') ? 'en' : 'pl';
  if (!text.includes(`<html lang="${language}">`)) failures.push(`${location} /${path} has the wrong language`);
}

function validateRemoteHeaders(response, path) {
  if (response.headers.get('x-content-type-options') !== 'nosniff') failures.push(`remote /${path} must disable MIME sniffing`);
  if (response.headers.get('referrer-policy') !== 'no-referrer') failures.push(`remote /${path} must prevent referrer disclosure`);
  if (!response.headers.get('content-security-policy')?.includes("frame-ancestors 'none'")) failures.push(`remote /${path} must prevent framing`);
  if (!response.headers.get('permissions-policy')?.includes('camera=()')) failures.push(`remote /${path} must disable camera access`);
}

let aasa;
try {
  aasa = JSON.parse(association);
} catch {
  failures.push('AASA must contain valid JSON');
}

if (!html.includes(appStoreUrl)) failures.push('landing is missing the final App Store URL');
if (html.includes('__NIX_APP_STORE_URL__')) failures.push('landing still contains the App Store placeholder');
if (!html.includes('noindex,nofollow')) failures.push('invite token pages must stay out of search indexes');
if (!association.includes(expectedAppId)) failures.push('AASA contains the wrong application identifier');
if (JSON.stringify(aasa?.applinks?.details ?? []).includes('/invite/*') === false) {
  failures.push('AASA must be limited to /invite/*');
}
if (!JSON.stringify(aasa?.applinks?.details ?? []).includes('/auth/confirm*')) {
  failures.push('AASA must open /auth/confirm links in the app');
}
if (!/<meta name="robots" content="noindex/.test(authConfirmHtml)) failures.push('auth confirm page must stay out of search indexes');
if (!authConfirmHtml.includes('history.replaceState')) {
  failures.push('auth confirm page must drop the token from the address bar');
}
if (!html.includes('<meta name="referrer" content="no-referrer"')) failures.push('invite page must not leak the token as a referrer');
if (!html.includes('og:image')) failures.push('invite page must carry a link preview image');
if (!html.includes("'nix://friend-invite?token='")) failures.push('invite page must offer to open the invite in NiX');
for (const [path, marker] of publicPages) {
  const content = await readFile(`web/site/${path}index.html`, 'utf8');
  validatePublicPage(path, content, marker, 'local');
}

if (baseUrl) {
  const aasaResponse = await fetch(`${baseUrl}/.well-known/apple-app-site-association`, {
    redirect: 'manual',
  }).catch(() => null);
  if (!aasaResponse) {
    failures.push(`could not connect to ${baseUrl}`);
  } else {
    validateRemoteHeaders(aasaResponse, '.well-known/apple-app-site-association');
    if (aasaResponse.status !== 200) failures.push(`remote AASA returned HTTP ${aasaResponse.status}`);
    if (aasaResponse.status >= 300 && aasaResponse.status < 400) failures.push('remote AASA must not redirect');
    if (!aasaResponse.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      failures.push('remote AASA must use application/json');
    }
    const remoteBody = await aasaResponse.text();
    if (!remoteBody.includes(expectedAppId)) failures.push('remote AASA contains the wrong application identifier');
  }

  const inviteResponse = await fetch(`${baseUrl}/invite/nix-healthcheck-token`, {
    redirect: 'manual',
  }).catch(() => null);
  if (!inviteResponse || inviteResponse.status !== 200) {
    failures.push('remote /invite/* route does not return the landing page');
  } else {
    validateRemoteHeaders(inviteResponse, 'invite/*');
    if (!(await inviteResponse.text()).includes('Private NiX invitation')) failures.push('remote /invite/* route returned unexpected content');
  }

  for (const [path, marker] of publicPages) {
    const response = await fetch(`${baseUrl}/${path}`, { redirect: 'manual' }).catch(() => null);
    if (!response || response.status !== 200) {
      failures.push(`remote /${path} does not return HTTP 200`);
    } else {
      validateRemoteHeaders(response, path);
      validatePublicPage(path, await response.text(), marker, 'remote');
      if (!response.headers.get('content-type')?.includes('text/html')) failures.push(`remote /${path} must use text/html`);
    }
  }
}

if (failures.length) {
  console.error(failures.map((failure) => `- ${failure}`).join('\n'));
  process.exit(1);
}

console.log(baseUrl ? 'Remote NiX invite hosting checks passed.' : 'Local NiX invite hosting checks passed.');
