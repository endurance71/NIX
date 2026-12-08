import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import ts from 'typescript';

const legalSource = await readFile(new URL('../src/lib/legalDocuments.ts', import.meta.url), 'utf8');
const legalModule = Buffer.from(ts.transpileModule(legalSource, {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
}).outputText).toString('base64');
const { legalDocuments } = await import(`data:text/javascript;base64,${legalModule}`);

const checkOnly = process.argv.includes('--check');
const contact = 'nix@shipapp.pl';
const labels = {
  pl: { privacy: 'Polityka prywatności', terms: 'Regulamin', support: 'Pomoc', version: 'Wersja', effective: 'obowiązuje od', language: 'English' },
  en: { privacy: 'Privacy policy', terms: 'Terms of service', support: 'Support', version: 'Version', effective: 'effective', language: 'Polski' },
};

function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function pathFor(kind, locale) {
  return `/${kind}/${locale === 'en' ? 'en/' : ''}`;
}

function page(locale, kind, sections, meta = '') {
  const text = labels[locale];
  const links = ['privacy', 'terms', 'support'].map((key) => `<a href="${pathFor(key, locale)}">${text[key]}</a>`).join('');
  const otherLocale = locale === 'pl' ? 'en' : 'pl';
  const content = sections
    .map(({ title, body }) => {
      const html = escape(body).replaceAll(contact, `<a href="mailto:${contact}">${contact}</a>`).replaceAll('\n', '<br />');
      return `<section><h2>${escape(title)}</h2><p>${html}</p></section>`;
    })
    .join('\n      ');
  return `<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="robots" content="index,follow" />
    <title>${text[kind]} · NiX Now Chat</title>
    <link rel="canonical" href="https://nix.shipapp.pl${pathFor(kind, locale)}" />
    <link rel="alternate" type="text/markdown" href="https://nix.shipapp.pl${pathFor(kind, locale)}index.html.md" />
    <link rel="stylesheet" href="/legal.css?v=__LEGAL_CSS__" />
  </head>
  <body>
    <header><nav aria-label="${locale === 'pl' ? 'Nawigacja' : 'Navigation'}"><a class="brand" href="/">NiX</a><div class="links">${links}<a href="${pathFor(kind, otherLocale)}" lang="${otherLocale}" hreflang="${otherLocale}">${text.language}</a></div></nav></header>
    <main>
      <h1>${text[kind]}</h1>
      ${meta}
      ${content}
    </main>
    <footer>NiX Now Chat · <a href="mailto:${contact}">${contact}</a></footer>
  </body>
</html>
`;
}

const support = {
  pl: [
    { title: 'Kontakt i pomoc', body: `Napisz na ${contact}. Opisz problem, model urządzenia, wersję iOS i wersję aplikacji. Nie przesyłaj hasła, kodów logowania ani prywatnych wiadomości. NiX Now Chat jest bezpłatną aplikacją do rozmów z zaakceptowanymi znajomymi dla osób od 16. roku życia.` },
    { title: 'Logowanie', body: 'Loguj się adresem e-mail, a nie nazwą użytkownika. Jeśli nie pamiętasz hasła, użyj opcji jego odzyskania na ekranie logowania i sprawdź skrzynkę oraz spam. Jeżeli konto utworzono przez Zaloguj się przez Apple, użyj tej samej metody. Konto e-mail i konto Apple mogą być odrębne.' },
    { title: 'Wysyłanie i odbieranie', body: 'Do rozmowy wymagane jest zaakceptowane zaproszenie znajomego i połączenie z Internetem. Tekst, zdjęcia i wybrane klatki filmu przechodzą automatyczną kontrolę Azure przed doręczeniem. Treść odrzucona nie jest doręczana. Kamera i mikrofon wymagają zgody iOS; można ją zmienić w Ustawieniach urządzenia.' },
    { title: 'Zgłoszenie nadużycia i blokowanie', body: `W rozmowie przytrzymaj wiadomość, aby otworzyć opcję zgłoszenia. Zgłoś konkretną treść i wybierz powód. Blokowanie użytkownika jest dostępne w menu nagłówka rozmowy. Blokada ogranicza kontakt między kontami. W sprawach bezpieczeństwa, decyzji moderacji lub odwołania napisz na ${contact}; nie wysyłaj nielegalnych treści jako załączników.` },
    { title: 'Usunięcie konta', body: `W aplikacji otwórz Profil, sekcję Konto i Usuń konto. Potwierdź nazwę użytkownika i ponownie się uwierzytelnij. Usunięcie jest nieodwracalne; wylogowanie lub usunięcie aplikacji nie usuwa konta. Jeśli nie możesz wejść do aplikacji, napisz na ${contact} ze skrzynki powiązanej z kontem. Przed realizacją potwierdzimy tożsamość.` },
    { title: 'Prywatność i powiadomienia', body: 'Powiadomienia push są opcjonalne i można je wyłączyć w Profilu lub Ustawieniach iOS. Treści mają ograniczony czas dostępności; nie traktuj aplikacji jako archiwum. Polityka prywatności i regulamin są dostępne w nawigacji tej strony i w Profilu aplikacji.' },
  ],
  en: [
    { title: 'Contact and help', body: `Email ${contact}. Describe the issue, device model, iOS version and app version. Do not send passwords, login codes or private messages. NiX Now Chat is a free app for conversations with accepted friends, for people aged 16 and older.` },
    { title: 'Signing in', body: 'Sign in with your email address, not your username. If you forgot your password, use password recovery on the login screen and check your inbox and spam folder. If you created the account with Sign in with Apple, use the same method. Email and Apple accounts can be separate.' },
    { title: 'Sending and receiving', body: 'Conversations require an accepted friend invitation and an Internet connection. Text, images and selected video frames undergo automated Azure checks before delivery. Rejected content is not delivered. The camera and microphone require iOS permission, which can be changed in device Settings.' },
    { title: 'Reporting abuse and blocking', body: `In a conversation, touch and hold a message to open its reporting option. Report the specific content and select a reason. User blocking is available in the conversation header menu. Blocking restricts contact between accounts. For safety concerns, moderation decisions or appeals, email ${contact}; do not attach illegal content.` },
    { title: 'Deleting your account', body: `In the app, open Profile, the Account section and Delete account. Confirm your username and reauthenticate. Deletion is irreversible; signing out or uninstalling the app does not delete your account. If you cannot access the app, email ${contact} from the address associated with your account. We will verify your identity before processing the request.` },
    { title: 'Privacy and notifications', body: 'Push notifications are optional and can be disabled in Profile or iOS Settings. Content has limited availability; do not use the app as an archive. The privacy policy and terms are available in this page’s navigation and in the app’s Profile.' },
  ],
};

// The same pages go to the invite host (nix.damianmotylinski.pl) and the website (nix.shipapp.pl).
const ROOTS = ['web/invite', 'web/site'];

// Each host has its own legal.css; it is linked with a hash of its contents so a change is not held
// back by browser or Cloudflare caches.
const legalCssHash = {};
for (const root of ROOTS) {
  legalCssHash[root] = createHash('sha256').update(await readFile(`${root}/legal.css`)).digest('hex').slice(0, 10);
}

async function save(path, page) {
  for (const root of ROOTS) {
    const content = page.replace('__LEGAL_CSS__', legalCssHash[root]);
    const target = `${root}${path}index.html`;
    if (checkOnly) {
      const existing = await readFile(target, 'utf8');
      if (existing !== content) throw new Error(`${target} differs from the app's legal documents; run npm run generate:legal-pages`);
      continue;
    }
    await mkdir(`${root}${path}`, { recursive: true });
    await writeFile(target, content);
  }
}

// docs/legal/*.md are generated from the same source, so the repo copy never drifts from the app.
const markdownTitles = {
  pl: { privacy: 'Polityka prywatności NiX', terms: 'Regulamin NiX', version: 'Wersja', effective: 'Data wejścia w życie' },
  en: { privacy: 'NiX Privacy Policy', terms: 'NiX Terms of Service', version: 'Version', effective: 'Effective date' },
};
const markdownFiles = { privacy: 'privacy-policy', terms: 'terms' };

function markdown(locale, kind, document) {
  const t = markdownTitles[locale];
  const sections = document.sections
    .map(({ title, body }) => `## ${title}\n\n${body.replaceAll(/^• /gm, '- ').replaceAll('\n', '  \n')}\n`)
    .join('\n');
  return `<!-- Generated from src/lib/legalDocuments.ts by npm run generate:legal-pages. Do not edit. -->\n\n# ${t[kind]}\n\n**${t.version}:** ${document.version}  \n**${t.effective}:** ${document.effectiveDate}\n\n${sections}`;
}

async function saveMarkdown(locale, kind, content) {
  const target = `docs/legal/${markdownFiles[kind]}.${locale}.md`;
  if (checkOnly) {
    if ((await readFile(target, 'utf8')) !== content) throw new Error(`${target} differs from the app's legal documents; run npm run generate:legal-pages`);
    return;
  }
  await writeFile(target, content);
}

for (const locale of ['pl', 'en']) {
  for (const kind of ['privacy', 'terms']) {
    const document = legalDocuments[locale][kind];
    const text = labels[locale];
    const meta = `<p class="meta">${text.version} ${document.version} · ${text.effective} ${document.effectiveDate}</p>`;
    await save(pathFor(kind, locale), page(locale, kind, document.sections, meta));
    await saveMarkdown(locale, kind, markdown(locale, kind, document));
  }
  await save(pathFor('support', locale), page(locale, 'support', support[locale]));
}
console.log(checkOnly ? 'Legal and support pages match their source.' : 'Generated legal and support pages (PL/EN).');
