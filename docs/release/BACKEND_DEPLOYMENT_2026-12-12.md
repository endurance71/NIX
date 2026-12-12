# NiX backend deployment — streak reminders, 2026-12-12

Status: **DEPLOYED** (migration, Edge Functions, OTA for runtime 1.1.2, website). Worker unchanged. The first reminders
go out at 20:00 Europe/Warsaw on 2026-12-12; delivery and the push tap on a device are not yet confirmed.

## Inputs

| Input | Value |
| --- | --- |
| Source | `9387ef7` (branch `claude/app-features-analysis-cc706f`, merged as `2e90c68`, PR #88; same tree as `main`) |
| Supabase project | `xjdjlxfulpqpundkcdul` |
| Migration | `20261212120000_streak_reminders` (the dry run listed only this file, with no seeds or roles; history now ends at it, local = remote) |
| Edge Functions | `push-dispatch` v17 → v18, `process-data-exports` v7 → v8, deployed with `--use-api` |
| Worker | unchanged |
| Encrypted backup SHA256 | `c6e6f87c8157400c39fae70612ac02c480b5900538d824bb4cad6542f6979722` (schema, data, roles, all 17 Edge bundles) |
| Deployed at | 2026-12-12 ~17:34 UTC (migration and functions) |

Receipt, logs and the encrypted backup are outside Git in `~/.nix-ops/streak-reminders-2026-12-12/`. Supabase CLI 3.6.0
(`--remote=<ref>`; hosted mutations from an agent run need `--yes`).

## Checks before the push

- The production `push_notification_jobs_event_type_check` listed exactly the six types that the migration re-adds,
  plus `streak_at_risk`.
- Production had only the three-argument `set_notification_preferences`; the migration adds the four-argument overload
  and leaves the old one for shipped builds.
- pgTAP on a fresh local stack (Colima): 37/37 files, `streak_reminders_test` 22/22. CI on PR #88 and on `main` passed
  (the first `migrations` run hit an ECR pull rate limit and passed on rerun).

## Verified on production after the push

- cron job `enqueue-streak-reminders` (`0 * * * *`) is active;
- `notification_preferences.streaks_enabled` exists (default `true`);
- `private.pair_streak_days`, `private.enqueue_streak_reminders` and `public.get_streak_reminder_status` exist;
  `authenticated` cannot execute the status function;
- two `set_notification_preferences` overloads exist.

There was no push traffic in the two hours after the deploy, so the new `push-dispatch` was not yet seen handling a
real job.

## Behaviour

- At 20:00 Europe/Warsaw, each side of a streak of 3+ days who has not sent a NiX today gets one push per friend, at most
  for the 3 longest streaks. Blocked pairs, pending friendships and restricted accounts are skipped; a muted
  conversation suppresses the reminder; the job is re-checked before sending and expires after 4 h.
- Builds 19/20 without the OTA receive the push too; a tap only opens the app. The toggle (Profile → Notifications) and
  the tap into the camera with the friend preselected come with the OTA below.
- Privacy policy §9 point 4 describes the reminder; published on `nix.shipapp.pl/privacy/` and `/privacy/en/`
  (`npm run deploy:site`, policy version unchanged).

## OTA

First OTA for runtime 1.1.2: update group `06cd5d84-f73d-42b4-8655-bd972a9ced2c` (iOS update
`01a26b57-8206-7592-8cb1-6c5bf811678b`), channel `production`, environment `production`, iOS only, source `9387ef7`
(= `main` at `2e90c68`).
`check:ios-config` and `check:release-env` passed. It reaches App Store 1.1.2 and TestFlight build 20; build 19 (1.1.1)
does not get it.

## Rollback

Migration: forward-only (disable with a new migration, e.g. `cron.unschedule('enqueue-streak-reminders')`). Edge
Functions: redeploy the bundles from the encrypted backup. OTA: this is the first update for runtime 1.1.2, so rolling
it back means a roll back to the embedded bundle of build 20 (`eas update:rollback`).
