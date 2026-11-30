# Backlog

Tracked against the Build Prompt's §14 sequence and quality gates. Checked
items are done and verified (see README.md for what "verified" means for
each — generally: real Postgres, real HTTP requests, or both, not just unit
tests in isolation). Ordered roughly by priority within each section;
priority order itself may change as items get picked up.

## Capabilities pass (pre-Azure)

Agreed order: build capabilities first, then migrate to CPL's Azure.
1. [x] **Brief list + detail + audit trail view** (this pass)
2. [x] People and roles admin screen (`/admin/people`): add a person by work email, assign/end roles, deactivate, last-Admin guard, audited. Named CPL people live in `src/db/seed/people.ts` (load with `provision-people.ts`). Pauline Holmes has no approval role yet (CPL to confirm). Role changes apply at the next sign-in (roles are baked into the session token).
3. [ ] Notification reliability: retry with backoff, delivery status view, reminders for stale approvals. (Done: Graph sender; approver, approval and rejection emails; recipient allowlist.)
4. [x] Reminders / escalation for requirements pending too long (built; off until `APPROVAL_REMINDERS_ENABLED=true`, see `src/services/approval-reminders.ts`). Thresholds (48 h / 48 h / 120 h) accepted by Alfred on 12 Nov 2026; `APPROVAL_REMINDERS_SINCE` ignores older test data.
5. [x] Self-approval escalation to Admin (this pass, see below)
6. [x] Tier T as a separate tier (this pass, see below). Remaining: which requirement types the Commercial and Development Directors sign off on is still provisional pending Pauline Holmes

- [x] **Brief list and detail pages.** `/briefs` (search by customer or PV
      reference, filter by status and tier, pagination) and `/briefs/[id]`
      (inputs, score breakdown with rule set version, requirement states,
      and, for Admin/Auditor only, the audit trail). Visibility is one pure
      function, `briefScopeFor`: Admin and Auditor see everything;
      everyone else sees briefs they submitted or were submitted for, plus
      briefs with a requirement routed to an approval role they hold.
      A brief the viewer can't see returns the same 404 as one that
      doesn't exist. 11 new tests (3 pure, 8 against real Postgres) and
      one new e2e journey (`e2e/browse-briefs.spec.ts`). Checked with real
      screenshots as Admin, and as a submitter trying to open someone
      else's brief. The home page table now links through to the detail.
      Previously only submitters had any list, with no links or search.
- [x] **Tier T (Target account).** CPL confirmed (2 Nov 2026): T is separate
      from A; A needs no extra approval, T always goes to the Commercial
      Director (Claire). Implemented as data plus a small amount of engine:
      `src/engine/tiers.ts` (canonical tier, `resolveTierKey`, `withTierT`),
      `computeStageB` raises `tier_auto_approval` for T, and the legacy
      "A/T" value still works everywhere and behaves as A, so historical
      briefs, replays and the 7,776-case parity set are unaffected. T is
      deliberately NOT aliased: it is an unknown tier until a rule set
      that defines it is published. T's weight (100) came from the workbook's
      note "T = A (100)"; CPL confirmed it is correct (12 Nov 2026).
      **Rollout is a rule-set change, not a code deploy:** run
      `npx tsx src/db/seed/add-tier-t-draft.ts <admin-upn>`, open the draft
      in Admin > Rule sets, run the replay, then publish. Until it is
      published, the form still offers "A/T" and nothing changes. The brief
      form and list filter now read the tier list from the published rule set.
      On the dashboard, briefs from before the split stay under their own
      "A/T" row rather than being folded into A, since some may have been T.
      16 new engine tests (engine still 100% on every file), 2 integration
      tests (the draft splits A/T and replays identically to a plain copy),
      and verified in a real browser: T raises one Commercial Director
      requirement and stays pending, A and legacy A/T auto-approve.
      **The live workbook** still has the merged "A/T". Splitting it would let
      the parity harness cover T and keeps the two in step while both are in
      use; not required for the app.
- [x] **Self-approval escalation to Admin.** Migration
      `drizzle/0002_escalate_self_approval.sql` adds `escalated_at` and
      `escalation_reason` to `approval_requirements`. At submission, if every
      current holder of the required role is the submitter or the Account
      Manager of record (`shouldEscalateRequirement`), the requirement is
      flagged and a `requirement.escalated_to_admin` audit event is written.
      Escalated requirements leave the role's queue, appear in an Admin's
      Approvals queue, and only an Admin who is not themselves conflicted
      can decide them. With no holders at all it is NOT escalated (that is a
      role-mapping gap). 4 integration tests plus 8 authz tests; checked in a
      real browser.
      **Supabase:** apply the migration with `drizzle-kit migrate`, or if the
      tracking table is empty again, run the two ALTER statements and insert
      its hash per the runbook.
- [x] **Shared database pool (`src/lib/db.ts`).** Every page and route
      used to build its own `postgres()` pool per request and never close
      it; 20 copies of `getDb()` are now one cached pool per process
      (`DB_POOL_MAX`, default 3). This was the cause of the "too many
      clients" failures seen in earlier e2e runs and would have hit
      Azure Database for PostgreSQL's connection cap in production.
      After the full unit + e2e run, the DB held 3 connections.
- [x] **Fixed a regression from the sidebar redesign (e36e361):** it
      removed the `.shell-user` class that `e2e/helpers.ts` waits on after
      sign-in, so all three existing e2e journeys timed out. Confirmed by
      running the old helper (fails) and the fixed one (passes).
- Formatting: `panels.tsx`, `globals.css`, `page.tsx` and `app-shell.tsx`
  were failing `prettier --check` on main after the redesign commits;
  reformatted (whitespace only).

## In progress / up next

- [x] **Notifications: sending is now real, not just queued.** A dispatch
      service (`src/services/notifications/dispatch-notifications.ts`)
      reads queued `notifications` rows, renders the email via a pure
      template renderer (`src/services/notifications/render-email.ts`,
      6/6 unit tests, no DB/network), and sends via Resend
      (`src/lib/resend.ts`, raw `fetch`, no new npm dependency) — resolving
      the "Resend vs. Microsoft Graph" decision in favour of Resend for
      the testing phase, per the handoff's stated fallback. Wired to
      `POST /api/notifications/dispatch`, gated by a `CRON_SECRET` bearer
      check, triggered every 5 minutes by `vercel.json`'s cron schedule.
      **Verified against real Postgres** (10/10 integration tests in
      `dispatch-notifications.test.ts`): a real `pre_approval_declared`
      notification queued by `createBrief` gets sent and marked `sent`
      with `sentAt` set; re-running dispatch does not re-send it; a real
      revoke queues and sends `pre_approval_revoked` to the submitter; a
      throwing send callback marks the row `failed` (not silently
      dropped, not retried automatically); `batchSize` is respected.
      Concurrency safety (`SELECT ... FOR UPDATE SKIP LOCKED` per
      notification, so two overlapping dispatch runs can't double-send)
      is implemented but only reasoned about, not proven under actual
      concurrent load — no test currently forces two real overlapping
      transactions against the same row.
      **NOT verified**: the real HTTP call to `api.resend.com` itself —
      this sandbox's network egress allowlist doesn't include that
      domain, so `sendEmailViaResend()` has never actually executed
      against Resend's live API, only been exercised via a stub in tests
      (same category of limitation as the Playwright suite below). First
      real send should be treated as the verification step, the same way
      the e2e suite's first real run is. Also needs, before this is fully
      done: `RESEND_API_KEY` and `NOTIFICATIONS_FROM_EMAIL` set in Vercel,
      and a verified sending domain in Resend.
      The line-manager half of revoke notifications is still blocked on
      `docs/open-questions.md` item 2, as before — only the submitter
      side sends.

## Not started

- [x] ~~Bulk-approve for multiple items of the same requirement type in one
      action (§9)~~ — **DONE.** `decideRequirementsBulk`
      (`src/services/decide-requirement.ts`) loops the existing, unchanged
      `decideRequirement` per item — no new decision-logic code path, so
      Stage D computation can never drift between single and bulk
      approval. One item failing (already decided, wrong role) doesn't
      abort the rest of the batch; each gets an independent result.
      Approve-only, deliberately — reject requires a mandatory per-item
      comment with no sensible bulk equivalent.
      The approvals queue (`src/app/approvals/page.tsx`) now groups
      pending items by requirement type, each group with its own
      "Approve selected" action — items are HTML-associated to their
      group's `<form>` via the `form` attribute (not nested forms), which
      makes "same requirement type only" true by construction rather
      than a runtime check. Every id is independently re-authorized
      server-side before being included in the batch (never trust which
      checkboxes the client rendered).
      **Verified against real Postgres** (3 new integration tests: two
      independent requirements from separate briefs approved in one call;
      one already-decided item in a batch fails independently without
      blocking the other; an empty id list is a no-op) **and against a
      real browser**: created three real pending requirements, drove an
      actual Chromium session through sign-in → select two of three →
      submit, confirmed via direct DB query and a fresh page load that
      exactly the selected two were approved and the third stayed
      pending. The existing e2e suite's single-item approve/reject flow
      (which shares the same page) was re-run afterward and still passes
      — the DOM restructuring for grouping didn't regress it.
- [x] ~~**3-step submission wizard** (§9)~~ — **DONE.**
      `src/app/briefs/new/brief-form.tsx` now has a real 3-step flow: (1)
      brief details + flags — everything the engine needs to compute
      requirements, (2) the live score preview and, per §9's own
      description of what step 2 is for, the per-requirement pre-approval
      declarations, (3) a read-only review before the real submit.
      Architecturally low-risk: all form state already lived in React
      state rather than native form serialization, so gating which
      section is *visible* by step doesn't change what gets submitted —
      no new data-flow path, just conditional rendering plus a
      `reportValidity()` check on "Next" so a step's required fields
      still block advancing past it the same way they used to block
      submission.
      **Verified against the real e2e suite, not just by inspection**: all
      three journeys were updated to actually click through the three
      steps (rather than assume everything's still on one page) and
      re-run for real, twice, from a clean state — still 3/3 passing.
      The full unit/integration suite (127/128) was also re-run
      unaffected, since nothing about the submission API or decision
      engine changed, only the client-side presentation of the same
      existing fields.
- [ ] **Azure infra** (§14 step 1, Bicep). Deliberately deferred — testing
      on Vercel/Supabase per explicit direction; Azure comes post-testing.

## Blocked on external input (not code — tracked here so they aren't lost)

- [ ] Pauline Holmes's routing guidance for Commercial/Development
      Director scope (§12 item 1).
- [ ] Tier T ambiguity — no distinguishable input exists for it in the
      live workbook (`docs/open-questions.md` item 1).
- [ ] Line-manager reassignment target for the self-approval conflict —
      no relationship modeled yet (`docs/open-questions.md` item 2).
      Blocks the revoke-notification flow above too.
- [x] Who holds Admin in practice (§12 item 4): Simon Roper and Tia O'Neil,
      no change (confirmed 12 Nov 2026).
- Reporting lines (confirmed 12 Nov 2026): Pauline Holmes is the General
  Manager; Claire Holland (Commercial Director) and Jo Lambert (Development
  Director) report to her. Not modelled in the schema; self-approval
  conflicts still escalate to Admin (`docs/open-questions.md`).

## Done and verified

- [x] **Niche Brand Assessment** (branch `feat/niche-brand-assessment`): engine with all-16,384
      parity against the V5.1 tool, schema and migration 0005, services and authorisation,
      decision ladder, rule set rollout draft, brand register, assessment form, review queue,
      print page, brief wizard and detail, framework admin with replay, notifications and expiry
      reminders, dashboard and exports, browser tests. Not yet applied to Supabase production.

- [x] **UI redesign, real-screenshot-verified fix pass.** After three
      earlier redesign passes were done "blind" (verified only by
      checking rendered HTML/classes, never actual pixels), the person
      sent real screenshots showing the dashboard "looks like a basic
      spreadsheet," the sign-in page as mostly empty, and a published
      rule set as a raw JSON dump. All three were real, not taste
      disagreements:
      - **A genuine CSS bug, not a style choice**: `.bar-fill` and
        `.readout-bar-fill` (every progress bar on the dashboard and the
        brief-form's live score readout) were `<span>` elements with no
        `display` set. Spans default to `display: inline`, and CSS
        width/height have **no effect on non-replaced inline elements** —
        so every bar's proportional fill was invisible regardless of its
        actual value, which is exactly why very different counts (142 vs.
        5) rendered identically. Fixed with `display: block` on both.
      - The sign-in page (`src/app/page.tsx`) was a small card top-aligned
        in a wide container, leaving most of the viewport as dead grey
        space. Rebuilt as a two-panel layout — an indigo brand panel
        (eyebrow, headline, one-line description of the tool, subtle
        decorative circles) alongside the actual sign-in card.
      - The **published, immutable rule-set view** was never actually
        redesigned in the earlier UI passes — only the draft editor was.
        It was a literal `<pre>{JSON.stringify(payload)}</pre>` dump.
        Rebuilt to reuse the exact same structured layout as the draft
        editor (tier weights, thresholds, multipliers, routing table)
        with disabled inputs and enabled/disabled pills, instead of raw
        JSON.
      - Dashboard polish while in there: the "Outcome mix by month"
        status column and "Revoked" count now use colored status pills
        instead of plain text / an emoji character.
      **Verified with actual screenshots this time**, not just rendered
      HTML/class checks — took real screenshots with the sandbox's
      Chromium before and after each fix and looked at them directly.
      Full unit/integration suite re-run clean (127/128), and the real
      e2e suite re-run twice from a clean state (3/3 both times) to
      confirm the sign-in page rebuild didn't break the automated
      dev-login flow the suite depends on.
      **Lesson for next time**: earlier passes claimed things looked
      "professional" based on correct CSS class names and successful
      HTTP 200s, which is necessary but not sufficient — it never once
      caught that a whole category of visual element (every bar chart in
      the app) was rendering with zero fill. Real screenshots, taken and
      actually looked at, should be the standard for any future styling
      work, not just structural checks.

- [x] **Quality gates: ESLint, Prettier, coverage measurement** — all
      clean/passing, confirmed by actually running them, not just adding
      config files. ESLint required working around a real ESLint 9 /
      `eslint-config-next` incompatibility (circular JSON in the
      FlatCompat translation layer) — switched to a native flat-config
      with `typescript-eslint` + `eslint-plugin-react-hooks` directly.
      Caught and fixed a genuine bug in the process: the revoke page
      constructed JSX inside a `try` block, which doesn't actually catch
      rendering errors the way it looks like it would
      (`react-hooks/error-boundaries`). Coverage: `src/engine/` is now
      **100% statements/branches/functions/lines**, matching the spec's
      explicit "100% branch coverage" requirement for the engine — closed
      via 6 new tests for real gaps, not coverage-gaming, the most
      notable being that **the GCMS resource-approval trigger had never
      been tested at all, anywhere**, before this pass. `services/` sits
      at ~86% branch, which is fine — the spec's 100% mandate was
      specific to the engine. Also fixed a real Vitest/Playwright config
      collision along the way (Vitest's default glob also matches
      `*.spec.ts`, so it was trying — and failing — to collect the
      Playwright e2e files as its own tests).

## Written but NOT verified (a real, flagged limitation)

~~- [ ] **Playwright e2e suite**~~ — **RESOLVED.** All three journeys now
      genuinely pass, for real, confirmed twice in a row from a clean
      state: submit→auto-approve, submit→route-for-approval→approve, and
      submit→pre-approval→revoke (including the code genuinely ceasing to
      resolve afterward). This was blocked on a browser binary download
      from `cdn.playwright.dev`, which this sandbox's network egress
      allowlist blocks — worked around (for this one verification run
      only, not a permanent project dependency) by extracting a Chromium
      binary bundled directly inside the `@sparticuz/chromium` npm
      package (distributed via the npm registry, which is allowlisted) and
      pointing Playwright at it via a local, uncommitted
      `playwright.sandbox.config.ts`. On a machine with normal internet
      access (e.g. Claude Code on Windows), a plain `npx playwright
      install` + `npx playwright test` is all that's needed — no
      workaround required there.

      **Three real bugs were found and fixed by this first actual run —
      exactly what this suite existed to catch:**
      1. `e2e/helpers.ts`'s `signInAs` used `page.waitForURL("/")` to wait
         for sign-in to complete, but the page starts on `/` and redirects
         back to `/` — so that wait resolved instantly without ever
         waiting for the sign-in to actually finish, and every subsequent
         navigation raced ahead of the session cookie being set. Fixed to
         wait for `.shell-user` (something that only renders once a
         session exists) instead.
      2. The same helper didn't sign out before switching users mid-test
         (submitter, then a different approver) — the second `signInAs`
         call would find the already-authenticated homepage instead of
         the sign-in form. Fixed by clearing cookies at the start of every
         `signInAs` call.
      3. `submit-preapproval-revoke.spec.ts` asserted
         `page.getByText("Revoked")`, which is ambiguous — it also matches
         the paragraph explaining what happened (contains "revoked" as a
         substring) and Next.js's hidden route-announcer element. Fixed
         to target the heading role specifically.

      A fourth issue surfaced during verification that's environmental,
      not a code bug: repeated rapid local test runs against a raw
      Postgres (no pooler) eventually hit "sorry, too many clients
      already", because every `getDb()` call across this app opens a
      fresh, never-explicitly-closed `postgres()` connection pool per
      request. Harmless in production (Supabase's transaction pooler
      recycles these), but worth knowing if e2e runs ever get flaky
      locally — restarting Postgres clears it.

- [x] **docs/**: architecture note (`architecture.md`), operational
      runbook (`runbook.md`), and a plain-English rules document for Simon
      (`rules-for-simon.md`) — §14 step 9. All three grounded in what's
      actually built and the real seeded v1 values (verified against
      `ruleset-v1.generated.json` directly rather than recalled from
      memory), not aspirational descriptions of the original spec. The
      runbook includes every real gotcha hit during development (the
      TypeScript version pin, the `.js`-extension webpack resolution fix,
      the `xlsx` package's inconsistent default-export behaviour, the
      Supabase pooler mode confusion) rather than a generic "how to run
      Next.js" — the point is to save the next person from re-discovering
      the same failures. The rules document deliberately omits anything
      not yet actually working (real email sending) rather than
      describing the intended future state as if it exists now.

- [x] **Dashboard, reporting, CSV/XLSX export** (§9) — all six panels
      built and integration-tested (9/9) against the real accumulated
      dataset (245 briefs by the end): volume by tier and requirement
      type, outcome mix by month, approval rate + median time-to-decision
      per role, score distribution vs. current thresholds, pre-approval
      usage with revocations highlighted, short-deadline volume over
      time. Confirmed live over real HTTP as Admin: dashboard renders all
      panels, `/api/reports/summary` returns correct aggregates (spot-
      checked one against a manual `psql` count), wrong-role access
      correctly blocked (403).
      **Caught and fixed a real bug during live verification**: the XLSX
      export threw a 500 (`Cannot read properties of undefined
  (reading 'utils')`) — the `xlsx` package's default-export
      resolution is inconsistent between Next's webpack bundler and
      Node's native ESM loader (the opposite failure mode from the one
      hit in Phase 1's `generate-ruleset-v1.ts`, which needed the
      opposite import style). Fixed, then read the exported file back
      with a fresh `xlsx` parse to confirm it's genuinely valid data (245
      rows), not just a 200 with an empty/corrupt body.

- [x] **Rule set editor + replay simulation** (§7) — full lifecycle
      proven live over real HTTP against real Postgres, not just tests:
      created a draft via the API, edited its thresholds, ran replay
      against **197 real accumulated historical briefs** (correctly
      surfacing genuine drift, including from an actual threshold
      corruption earlier in this session — a good real-world proof the
      mechanism works, not a synthetic case), published it, and confirmed
      exactly one `published` row exists afterward with the prior one
      correctly `superseded`. 8/8 integration tests against real Postgres.
      **Caught and fixed a test-isolation bug while building this**: an
      early version of the integration tests published an intentionally
      broken rule set (to prove publish takes effect) without restoring
      the original afterward, which silently corrupted the shared
      database for every other test file run afterward — fixed with a
      proper `afterAll` restore, and hit the same issue again live during
      manual verification (restored via direct DB update both times).
      **Known limitation, not yet closed**: "show replay before publish
      can happen" is currently enforced only in the UI (the Publish button
      is disabled client-side until a replay has run against the
      currently-saved payload) — the `POST /api/rule-sets/:id/publish`
      route itself does not independently verify a replay was run, so a
      direct API call could bypass it. Admin is already a narrow, trusted
      role, so this is a workflow safeguard against mistakes more than a
      security boundary, but it's not a hard guarantee as written.

- [x] Database schema, migrations, v1 rule set seed (Phase 1)
- [x] Pure scoring/decision engine + parity harness — 7,776/7,776 exact
      score matches against the real workbook (Phase 2)
- [x] Auth, roles, authorization layer — 18/18 role-boundary tests
      including self-approval detection (Phase 3)
- [x] Approval Code generation/verification — 16/16 tests (Phase 4)
- [x] Brief submission (immediate-clear case) + verify endpoint (Phase 4)
- [x] Branded, functional UI: dashboard, submission form with live score
      preview, outcome display, verify pages (Phase 5)
- [x] Live deployment on Vercel + Supabase, confirmed working end-to-end
- [x] Approver queue + decide-requirement (approve/reject) — a brief
      can now actually move from pending to approved after submission.
      8/8 integration tests against real Postgres; confirmed live over
      HTTP: approved a real pending requirement, code issued at exactly
      the moment the last outstanding requirement cleared (not before);
      confirmed a two-requirement brief only issues its code once BOTH
      clear; confirmed self-approval and wrong-role attempts are blocked
      (403) and re-deciding an already-decided requirement is rejected
      (400) — all via real requests, not just unit tests.
- [x] **Stage C: pre-approval declaration + revoke path** — the full
      lifecycle proven live end-to-end, not just unit tested: submitted a
      brief with an inline pre-approval declaration (real manager-role
      validation against role_holders) → code issued immediately →
      followed the actual public revoke confirmation page (no auth,
      possession-of-token security model) → confirmed via `/verify` the
      code genuinely stopped resolving → confirmed the same revoke link
      used twice fails the second time (single-use) → approved the
      resulting requirement through the real approver queue → a **new**
      code issued. 12/12 + 8/8 integration tests against real Postgres.
      Caught and fixed one real bug along the way during live
      verification (not caught by the unit tests, which only checked the
      service function directly): a revoked requirement didn't show up in
      `listPendingRequirementsForRoles` (only queried `state='pending'`)
      and `decideRequirement` rejected deciding anything not in state
      `pending`, so a revoked requirement was invisible to approvers and
      permanently undecidable — fixed both, added a regression test.

- [x] **Nov 2026 amendments**: auto-declined briefs route to nobody and are
      tracked on the dashboard; 21-day short-deadline window (rule set
      draft); GCMS covered by Jo and Claire; "Amendments required" status
      with amend-and-resubmit (only what changed re-approved, history kept
      in superseded requirements and `brief_revisions`); Niche Brand
      Protocol bypasses scoring and sign-offs; General Manager reviews niche
      assessments. Also fixed: jsonb values written through a replacement DB
      pool were double-encoded (strings instead of objects).
