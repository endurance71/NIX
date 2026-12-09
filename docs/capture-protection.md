# Ochrona przed screenshotem i nagrywaniem ekranu (viewer)

> **Wyznacznik platformowy:** Blokada capture używa **`expo-screen-capture`** (API natywne per platforma). Zachowanie i skuteczność różnią się między iOS a Android — testuj na obu. Zasada ogólna: [native-platform-guidelines.md](./native-platform-guidelines.md).

## Semantyka produktowa

- **Nadawca** decyduje, czy dany znajomy (odbiorca) może robić zrzuty ekranu, nagrywać i zapisywać **jego** NiX-y — przełącznik „Zrzut ekranu i zapis” w szczegółach znajomego („Zrzuty ekranu i zapis Twoich wiadomości przez tę osobę”).
- **Domyślnie:** `deny` — brak wpisu w `nix_capture_prefs` traktowany jako blokada screenshotów/nagrywania **oraz** brak przycisku zapisu do Zdjęć w viewerze.
- **Allow:** jawny wiersz z `capture_policy = 'allow'` dla pary `(owner_user_id = sender, friend_user_id = receiver)` — w viewerze odbiorcy SS/nagrywanie dozwolone **oraz** przycisk „Zapisz w galerii” (pobranie signed URL → `expo-media-library`).
- Odbiorca nie może sam sobie zezwolić na capture cudzych NiX-ów (do 2026-10-15 RPC czytało wiersz odbiorcy — poprawione migracją `20261015110000_capture_policy_sender_grant.sql`).
- **Nadawca** może zawsze zapisać własne media na ekranie preview przed wysyłką (niezależnie od preferencji znajomego).

### Jak wygląda blokada na iOS

`preventScreenCaptureAsync` (`expo-screen-capture`) robi dwie rzeczy: zrzut ekranu dostaje pustą treść (secure canvas), a gdy iOS **nagrywa ekran** (`UIScreen.isCaptured`), moduł nakłada na okno **czarny widok — widoczny także na urządzeniu**, nie tylko w nagraniu. Czarny viewer podczas nagrywania = polityka `deny` dla tej pary. Viewer pyta o politykę przy każdym otwarciu (bez cache) i do odpowiedzi pokazuje stan ładowania.

## Baza danych

- Tabela `nix_capture_prefs` — patrz [supabase_setup.sql](supabase_setup.sql).
- RPC **`get_capture_policy_for_sender(sender_id uuid)`** — zwraca politykę, którą **nadawca** ustawił dla zalogowanego użytkownika (odbiorcy); `COALESCE(..., 'deny')`. `SECURITY DEFINER`, bo RLS pozwala czytać tylko własne wiersze.

## Warstwa aplikacji

| Moduł | Rola |
| :--- | :--- |
| [`src/services/capturePolicyService.ts`](../src/services/capturePolicyService.ts) | CRUD preferencji, wywołanie RPC |
| [`src/lib/capturePolicy.ts`](../src/lib/capturePolicy.ts) | `resolveCapturePolicyForFriend`, `shouldBlockCapture` |
| [`src/lib/saveToMediaLibrary.ts`](../src/lib/saveToMediaLibrary.ts) / [`saveMediaToGalleryAction.ts`](../src/lib/saveMediaToGalleryAction.ts) | Zapis do Zdjęć (preview lokalnie; viewer z signed URL gdy `allow`) |
| `src/app/viewer.tsx` / `ViewerScreenSurface` | `expo-screen-capture` gdy blokada; przycisk zapisu gdy `allow` |
| `src/app/(tabs)/profile/friends.tsx` | Przełączniki per znajomy („Zrzut ekranu i zapis”; React Query: `friendCapturePolicies`, `capturePolicyForSender`) |

## Telemetria (przykłady)

- `viewer_capture_policy_allow` — nadawca jawnie zezwolił odbiorcy.
- `viewer_capture_block_enabled` — aktywowano blokadę w viewerze.
- `viewer_capture_attempt` — wykryta próba screenshotu/nagrywania (platforma zależna).

## Testy manualne

- **iOS:** checklista [capture_protection_ios_checklist.md](capture_protection_ios_checklist.md) (urządzenie fizyczne zalecane).
- **Android:** ten sam flow viewer + przełącznik capture w profilu; weryfikacja `expo-screen-capture` na docelowej wersji API.

**Ograniczenie:** pełna skuteczność capture API zależy od wersji systemu i polityki platformy (Apple / Google); dokumentacja opisuje zachowanie zaimplementowane w aplikacji, nie „kryptograficzną niemożność” zrzutu ekranu na każdym urządzeniu.
