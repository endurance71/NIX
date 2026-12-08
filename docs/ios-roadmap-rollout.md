# Rollout roadmapy iOS

Dokument **flag produktowych** (analityka, share-invites, kontrola komunikacji, narzędzia konta). Nie jest ścieżką do publicznego App Review — kanon wydania: [release/ios-current.md](release/ios-current.md).

Wszystkie migracje są addytywne. Klienta wdrażaj dopiero po bazie i Edge Functions.

## Kolejność backendu

1. Zastosuj migracje `20260729120000`–`20260729123000`.
2. Wdróż `push-dispatch`, `data-export-download` i `process-data-exports`.
3. Potwierdź działanie cronów `process-data-exports`,
   `nix-product-analytics-cleanup` i `nix-data-export-cleanup`.
4. Zaproszenia i AASA są na `nix.shipapp.pl` (`web/site`, `npm run deploy:site`; patrz `docs/website.md`):
   - AASA bez redirectu i z `Content-Type: application/json`,
   - `/invite/*` kieruje do landing page,
   - Caddy nie loguje tej domeny, więc pełne ścieżki `/invite/<token>` nie trafiają do logów.
5. Opublikuj zaktualizowaną politykę prywatności w wersji `2026-07-29`.

Universal Links wymagają nowego binarnego wydania z entitlementem Associated
Domains; nie mogą być uruchomione wyłącznie przez OTA.

## Flagi klienta

Wewnętrzny TestFlight może włączyć wszystkie nowe powierzchnie:

```text
EXPO_PUBLIC_INTERNAL_TESTFLIGHT_ROADMAP_ENABLED=true
```

Każdą powierzchnię można jawnie wyłączyć wartością `false`, także w buildzie
wewnętrznym. Od buildu `1.0.5 (8)` udostępniane linki zaproszeń były wyłączone
(`EXPO_PUBLIC_SHARE_INVITES_ENABLED=false`). Od 2026-12-08 `.env.production` trzyma
je włączone, bo nix.shipapp.pl serwuje już `/invite/<token>` i AASA
(`docs/website.md`), a `check:internal-testflight-config` pilnuje tej wartości:

```text
EXPO_PUBLIC_SHARE_INVITES_ENABLED=true
```

Rollback: wartość `false` chowa „Udostępnij zaproszenie” i sprawia, że aplikacja
ignoruje linki `/invite/<token>` (`src/lib/deepLink.ts`); QR i dodawanie po
username działają dalej.

W produkcji powierzchnie są domyślnie wyłączone i można je włączać niezależnie.
Publiczny kandydat (2026-09-05) trzyma jawnie:

```text
EXPO_PUBLIC_PRODUCT_ANALYTICS_ENABLED=false
EXPO_PUBLIC_SENTRY_ENABLED=false
```

Pozostałe powierzchnie włączać dopiero po gate:

```text
EXPO_PUBLIC_SHARE_INVITES_ENABLED=true
EXPO_PUBLIC_COMMUNICATION_CONTROLS_ENABLED=true
EXPO_PUBLIC_ACCOUNT_DATA_TOOLS_ENABLED=true
```

Przed `EXPO_PUBLIC_PRODUCT_ANALYTICS_ENABLED=true` zamknij audit P1-2 (App Privacy
Product Interaction) i zaktualizuj ASC. Sentry runtime włączaj tylko osobną decyzją
release (nie jednocześnie z publicznym hard-off).

Rollback klienta polega na wyłączeniu odpowiedniej flagi. Nie cofaj migracji
addytywnych.

## Gate wydania

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run deno:check`
- `npm run deno:test`
- `npm run test:supabase-db`
- `npm run check:supabase-migrations`
- `npm run check:supabase-db-lint`
- `npm run check:invite-hosting`
- `npm run check:text-outbox-security`
- `npm run check:ios-config`
- `npm run export:production`
- test dwóch kont na dwóch fizycznych iPhone’ach zgodnie z roadmapą
