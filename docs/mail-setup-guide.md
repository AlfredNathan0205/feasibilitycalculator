# Email set-up guide for CPL IT: Project Feasibility Calculator

**Audience:** CPL IT (Microsoft 365 / Exchange Online and Azure administrators).
**Version:** 1.0, 4 December 2026.
**Purpose:** set up the outgoing email the Feasibility Calculator needs, prove it works
**before** the application is installed, and then turn it on for a small group of testers.

> **What has and has not been tested.** The application's Microsoft Graph sender is
> unit-tested against Microsoft's documented request format, and the check script in
> this kit was run against a local stand-in, but **nothing here has been run against a
> real Microsoft 365 tenant.** Your first run of the check script (step 5) is the first
> real test. If something fails, treat it as set-up friction and tell the builder
> (Alfred Muthunathan); the troubleshooting table at the end lists the likely causes. Where
> this guide says "I believe" or "check", Microsoft's own documentation is the authority and
> may have changed since this was written.

## 1. What the application sends, and to whom

The application emails people inside CPL only (approvers and the account managers who
submit briefs). It never emails customers.

| Email                                     | Sent to                                            |
| ----------------------------------------- | -------------------------------------------------- |
| Sign-off needed                           | Holders of each approval role when a brief is submitted |
| Brief approved / Sign-off rejected        | The person who submitted the brief                 |
| Amendments required                       | The person who submitted the brief                 |
| Pre-approval declared / revoked           | Relevant approvers and submitter                   |
| Brief vetoed / Veto reversed              | Submitter and approvers                            |
| Niche assessment expiring, and (if switched on) sign-off reminders | Approvers and Admins        |

Volume is low: tens of emails a day at most, sent from one shared mailbox.

## 2. How it works (so you know what you are approving)

```
Logic App (every 5 minutes) --GET /api/notifications/dispatch + secret--> web app
web app --app-only token--> login.microsoftonline.com
web app --POST /users/<sender>/sendMail--> Microsoft Graph --> Exchange Online
```

- The app signs in as an **application** (no user), using a client secret, and sends
  as one **shared mailbox**.
- It needs exactly one Microsoft Graph permission: **Mail.Send (Application)**.
- That permission, left alone, lets the app send as **any** mailbox in the tenant. Step 4
  restricts it to the one shared mailbox. Please do not skip step 4.

## 3. What we need from you (copy into your ticket)

> **Request: outgoing email for the Project Feasibility Calculator**
>
> 1. A **shared mailbox**, e.g. `feasibility@cplaromas.com`, display name "CPL Feasibility Calculator".
> 2. An Entra **app registration** "CPL Feasibility Mail" (single tenant, no redirect URI) with a client secret.
> 3. The Microsoft Graph **application** permission `Mail.Send`, with admin consent.
> 4. A restriction so the app can send **only as that mailbox** (Application Access Policy or RBAC for Applications).
> 5. Run the check script (`scripts/test-graph-mail.mjs`) and send the output back.
> 6. Hand over, securely: tenant id, app (client) id, client secret value, sender address, and the secret's **expiry date**.
>
> Needed by: ______ (target: week of 7 December 2026 for a first test with three people).

## 4. Step-by-step

### Step 1: Shared mailbox

Create a shared mailbox, for example `feasibility@cplaromas.com`. Use the display name
**CPL Feasibility Calculator**. Nobody needs to read it, but give a small team access so
replies and bounces can be seen. (I believe a shared mailbox used only for sending through
Graph does not need a licence; please confirm against your own licensing rules.)

> The sender address appears to recipients as the "From" address. Choose a name the
> approvers will recognise and not mark as junk.

### Step 2: App registration

1. Entra admin centre > **App registrations > New registration**.
2. Name `CPL Feasibility Mail`. **Single tenant.** No redirect URI.
3. Note the **Application (client) ID** and **Directory (tenant) ID**.
4. **Certificates & secrets > New client secret.** Choose the longest expiry your policy
   allows and **diary the expiry date** (see "Secret expiry" below). Copy the secret
   **Value** immediately; the portal shows it only once. (Use the Value, not the Secret ID.)

### Step 3: Permission and admin consent

1. **API permissions > Add a permission > Microsoft Graph > Application permissions**.
2. Add `Mail.Send`. (Do not add `Mail.ReadWrite`, `Mail.Read` or anything else.)
3. Click **Grant admin consent** for CPL. The status column must show a green tick.
4. The default `User.Read` (delegated) permission can be removed from this registration;
   the mail app does not sign anyone in.

### Step 4: Restrict the app to the one mailbox

Do this in Exchange Online PowerShell. It is the single most important security step.

```powershell
Connect-ExchangeOnline
New-DistributionGroup -Name "Feasibility Mail Senders" -Type Security `
  -Members feasibility@cplaromas.com
New-ApplicationAccessPolicy -AppId <mail-app-client-id> `
  -PolicyScopeGroupId "Feasibility Mail Senders" -AccessRight RestrictAccess `
  -Description "Feasibility Calculator may only send as feasibility@"
Test-ApplicationAccessPolicy -AppId <mail-app-client-id> -Identity feasibility@cplaromas.com
# expected: AccessCheckResult : Granted
Test-ApplicationAccessPolicy -AppId <mail-app-client-id> -Identity <some other mailbox>
# expected: AccessCheckResult : Denied
```

Notes:

- The group must be a **mail-enabled security group**; the command above creates one.
- Policies can take **up to about an hour** to take effect.
- Microsoft's current guidance may prefer **RBAC for Applications in Exchange Online**
  instead of Application Access Policies. Use whichever method your team standardises on,
  as long as the result is the same: the app can send as this mailbox and no other.
  Check Microsoft's current documentation, as this changes over time.

### Step 5: Prove it works (before the app exists)

On any machine with **Node 22** and outbound HTTPS to `login.microsoftonline.com` and
`graph.microsoft.com` (no install, no database needed), from the unzipped kit:

```bash
export GRAPH_TENANT_ID='<tenant id>'
export GRAPH_CLIENT_ID='<mail app client id>'
export GRAPH_CLIENT_SECRET='<secret value>'
export GRAPH_SENDER='feasibility@cplaromas.com'

node scripts/test-graph-mail.mjs --to <your own address> --other-mailbox <any other mailbox>
```

PowerShell equivalent: `$env:GRAPH_TENANT_ID='...'` and so on, then the same `node` line.

What it checks:

| Check | Passing means                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------ |
| 1     | Tenant id, client id and secret are correct                                                      |
| 2     | The token carries the `Mail.Send` role (admin consent was granted)                               |
| 3     | A test email is accepted from the shared mailbox to you. **Check it arrives** (and the junk folder) |
| 4     | Sending as a different mailbox is **refused (403)**: the restriction works                       |

All four must pass. A pass at check 3 together with a **fail at check 4** means the app can
send as anyone: fix step 4 before going further. Please send the output (not the secret) to
the builder.

### Step 6: Give the values to the application

The Azure template (`infra/main.bicep`) takes these and stores the secret in Key Vault:

| Template parameter  | Value                              |
| ------------------- | ---------------------------------- |
| `graphClientId`     | Application (client) ID from step 2 |
| `GRAPH_CLIENT_SECRET` (environment variable used by `main.bicepparam`) | secret Value from step 2 |
| `graphSender`       | `feasibility@cplaromas.com`        |
| `entraTenantId`     | Directory (tenant) ID              |

The application settings the template creates are `EMAIL_PROVIDER=graph`,
`GRAPH_TENANT_ID`, `GRAPH_CLIENT_ID`, `GRAPH_CLIENT_SECRET` (a Key Vault reference) and
`GRAPH_SENDER`. If CPL deploys by another route, set these five.

### Step 7: The scheduled sender

The template also creates a **Logic App** that calls `/api/notifications/dispatch` every
5 minutes with the `CRON_SECRET`. **Emails are only sent when this runs.** After deployment,
open the Logic App's run history: every run should be green (HTTP 200). A `401` means the
`CRON_SECRET` in the Logic App and the web app differ.

## 5. Switching email on for a small group (the test rollout)

The application has a safety net: **`EMAIL_ALLOWED_RECIPIENTS`**. While it is set, mail to
anyone not listed is **not sent** (it is recorded as `suppressed`). Use it for the whole
test phase.

| Phase | Who may receive email |
| ----- | --------------------- |
| A. First real test | The builder only |
| B. Approver testing | Builder, Jo Lambert, Selena Wagstaff, Claire Holland, plus any account manager testers who submit briefs (they receive "approved" emails) |
| C. Wider test group | Everyone at CPL |
| D. Go-live | Everyone, no filter |

The value of `EMAIL_ALLOWED_RECIPIENTS` for each phase (comma-separated, no spaces; an entry
starting with `@` allows a whole domain):

```text
A:  alfred.muthunathan@cplaromas.com
B:  alfred.muthunathan@cplaromas.com,jo.lambert@cplaromas.com,selena.wagstaff@cplaromas.com,claire.holland@cplaromas.com,<tester addresses>
C:  @cplaromas.com
D:  remove the setting altogether
```

Set it without redeploying:

```bash
az webapp config appsettings set -g <resource-group> -n <webAppName> \
  --settings EMAIL_ALLOWED_RECIPIENTS="alfred.muthunathan@cplaromas.com,jo.lambert@cplaromas.com"
```

(This restarts the web app, which takes a minute.) **Note:** the setting is not in
`main.bicep`. If you later re-run the template, re-apply the setting afterwards, or it
will be lost and email will go to everyone. Check it with:

```bash
az webapp config appsettings list -g <resource-group> -n <webAppName> \
  --query "[?name=='EMAIL_ALLOWED_RECIPIENTS']"
```

**Reminder emails stay off** (`APPROVAL_REMINDERS_ENABLED` is not set) during phases A to C.
When enabled, the first run emails every approver about every stale sign-off, including test
data.

**Phase A walk-through.** As an Account Manager (or an Admin who has temporarily given
themselves that role) submit a brief with a short deadline and the reference `TEST-GOLIVE`.
Within about 5 minutes the Development Director's "Sign-off needed" email should appear; with
the allow-list set to one address, everyone else's is recorded as `suppressed`. Confirm in
the database:

```sql
SELECT recipient_id, template, delivery_status, created_at
FROM notifications ORDER BY created_at DESC LIMIT 20;
```

`delivery_status` is `queued`, `sent`, `failed` or `suppressed`.

## 6. Operating it

- **Secret expiry.** Client secrets expire (the maximum is set by your tenant policy; I
  believe up to 24 months). When it expires, **every send fails** (rows go to `failed`, nothing reaches inboxes). Put the expiry date in the IT calendar, create the new secret before the old one
  expires, update Key Vault secret `graph-client-secret`, restart the web app, and re-run
  the check script.
- **Failed emails are not retried automatically.** After fixing the cause:
  `UPDATE notifications SET delivery_status='queued' WHERE delivery_status='failed';`
  and the next 5-minute run resends them.
- **Mailbox full or deleted**, or the sender's licence/hosting changed: the Logic App run
  returns 200 but its output lists `failures` with the Graph error.
- **Stopping all email quickly:** set `EMAIL_ALLOWED_RECIPIENTS` to a single address, or
  disable the Logic App. Nothing is lost; queued emails wait.

## 7. Troubleshooting

| Symptom (check script or Logic App output)                  | Likely cause and fix                                                                                         |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Check 1: `AADSTS7000215` invalid client secret              | The secret **ID** was used instead of the **Value**, or it is wrong/expired. Create a new secret.            |
| Check 1: `AADSTS700016` application not found               | Wrong client id, or wrong tenant id.                                                                         |
| Check 1: could not reach login.microsoftonline.com          | Outbound HTTPS blocked from that machine or by a proxy.                                                      |
| Check 2: no `Mail.Send` role                                | Permission not added as **Application** type, or admin consent not granted. Grant consent; re-run.           |
| Check 3: 403 `ErrorAccessDenied`                            | Application Access Policy has not taken effect yet (up to an hour), the mailbox is not in the policy's group, or `GRAPH_SENDER` is mistyped. |
| Check 3: 404 / `MailboxNotEnabledForRESTAPI`                | The mailbox does not exist, is not in Exchange Online, or is not fully provisioned yet.                      |
| Check 3 passes but nothing arrives                          | Check junk and quarantine; check the mail-flow trace for the shared mailbox; add the sender to an allow-list if CPL filters internal bulk mail. |
| Check 4: the other mailbox send **succeeded**               | The restriction is not in place. Fix step 4 before continuing.                                               |
| Logic App run `401`                                         | `CRON_SECRET` differs between the Logic App and the web app.                                                 |
| Rows stay `queued`                                          | The Logic App is not running, is disabled, or is failing.                                                    |
| Rows go to `suppressed`                                     | `EMAIL_ALLOWED_RECIPIENTS` does not include that person (by design). Add them.                               |

## 8. Order of work, at a glance

1. IT: steps 1 to 4 (mailbox, app registration, permission, restriction).
2. IT: step 5, the check script. Send output to the builder. **No app needed yet.**
3. IT: deploy the application using `docs/deployment-guide.md` (this kit).
4. Builder + IT: phase A walk-through.
5. Builder: tell Tia and the three approvers; phase B.
6. Later: phase C, then phase D at go-live.

## 9. Contacts

Builder / product owner: Alfred Muthunathan (CIO). Business rules and test coordination:
Simon Roper and Tia O'Neil (Admins).
