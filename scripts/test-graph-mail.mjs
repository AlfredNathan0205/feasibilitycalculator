#!/usr/bin/env node
/**
 * Stand-alone check of the Microsoft Graph mail set-up, for CPL IT.
 * Needs only Node 22 (no npm install, no database, no app).
 *
 *   export GRAPH_TENANT_ID=...  GRAPH_CLIENT_ID=...  GRAPH_CLIENT_SECRET=...
 *   export GRAPH_SENDER=feasibility@cplaromas.com
 *   node scripts/test-graph-mail.mjs --to you@cplaromas.com [--other-mailbox someone@cplaromas.com]
 *
 * It does, in order:
 *   1. Gets an app-only token (proves tenant id, client id and secret are right).
 *   2. Reports whether the token carries the Mail.Send application role
 *      (proves admin consent was granted).
 *   3. Sends one clearly labelled test email from GRAPH_SENDER to --to
 *      (proves the mailbox exists and the app may send as it).
 *   4. Optional: tries to send as --other-mailbox and EXPECTS it to be refused
 *      (proves the Application Access Policy / RBAC restriction is working).
 *
 * Exit code 0 = every step that ran passed. The secret is never printed.
 * GRAPH_LOGIN_BASE / GRAPH_API_BASE exist only so the builder can test this
 * script against a local stand-in; leave them unset.
 */
const LOGIN = process.env.GRAPH_LOGIN_BASE ?? "https://login.microsoftonline.com";
const API = process.env.GRAPH_API_BASE ?? "https://graph.microsoft.com/v1.0";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const { GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, GRAPH_SENDER } = process.env;
const to = arg("to");
const other = arg("other-mailbox");

const missing = ["GRAPH_TENANT_ID", "GRAPH_CLIENT_ID", "GRAPH_CLIENT_SECRET", "GRAPH_SENDER"].filter(
  (k) => !process.env[k],
);
if (missing.length || !to) {
  console.error(
    `Missing: ${[...missing, ...(to ? [] : ["--to <address>"])].join(", ")}\n` +
      "Usage: node scripts/test-graph-mail.mjs --to <address> [--other-mailbox <address>]",
  );
  process.exit(2);
}

let failed = false;
const ok = (m) => console.log(`PASS  ${m}`);
const bad = (m, hint) => {
  failed = true;
  console.log(`FAIL  ${m}${hint ? `\n      ${hint}` : ""}`);
};

async function text(r) {
  try {
    return (await r.text()).slice(0, 400);
  } catch {
    return "";
  }
}

async function send(sender, subject, body) {
  return fetch(`${API}/users/${encodeURIComponent(sender)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject,
        body: { contentType: "HTML", content: body },
        toRecipients: [{ emailAddress: { address: to } }],
      },
      saveToSentItems: false,
    }),
  });
}

// 1. Token
let token;
try {
  const r = await fetch(`${LOGIN}/${encodeURIComponent(GRAPH_TENANT_ID)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: GRAPH_CLIENT_ID,
      client_secret: GRAPH_CLIENT_SECRET,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  if (!r.ok) {
    bad(
      `1. Token request refused (HTTP ${r.status})`,
      `${await text(r)}\n      Check tenant id, client id, and that the client secret VALUE (not its id) is used and has not expired.`,
    );
    process.exit(1);
  }
  token = (await r.json()).access_token;
  ok("1. Token obtained: tenant, client id and secret are correct");
} catch (e) {
  bad(`1. Could not reach ${LOGIN}`, `${e.message}. Is outbound HTTPS to login.microsoftonline.com allowed from here?`);
  process.exit(1);
}

// 2. Role check (decoded locally, signature not verified: informational only)
try {
  const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
  const roles = claims.roles ?? [];
  if (roles.includes("Mail.Send")) ok(`2. Token carries the Mail.Send application role (roles: ${roles.join(", ")})`);
  else
    bad(
      `2. Token has no Mail.Send role (roles: ${roles.join(", ") || "none"})`,
      "Add Microsoft Graph > Application permissions > Mail.Send to the mail app registration and click Grant admin consent.",
    );
} catch {
  console.log("INFO  2. Could not decode the token to check roles; continuing");
}

// 3. Send as the shared mailbox
const stamp = new Date().toISOString();
try {
  const r = await send(
    GRAPH_SENDER,
    "CPL Feasibility Calculator: mail set-up test",
    `<p>This is a test message from the CPL Project Feasibility Calculator mail set-up check.</p><p>Sent as ${GRAPH_SENDER} at ${stamp}. No action is needed.</p>`,
  );
  if (r.status === 202) ok(`3. Graph accepted the test email from ${GRAPH_SENDER} to ${to}. Check that it arrives (also junk folder)`);
  else
    bad(
      `3. Send as ${GRAPH_SENDER} refused (HTTP ${r.status})`,
      `${await text(r)}\n      403 ErrorAccessDenied: policy not yet effective (can take up to an hour) or sender wrong. 404/MailboxNotEnabledForRESTAPI: the mailbox does not exist or is not licensed/hosted in Exchange Online.`,
    );
} catch (e) {
  bad(`3. Could not reach ${API}`, e.message);
}

// 4. Restriction check
if (other) {
  try {
    const r = await send(other, "SHOULD NOT BE SENT: restriction test", "<p>If you receive this, the app is NOT restricted to the shared mailbox.</p>");
    if (r.status === 403) ok(`4. Sending as ${other} was refused (HTTP 403): the mailbox restriction is working`);
    else if (r.ok)
      bad(
        `4. Sending as ${other} SUCCEEDED (HTTP ${r.status}): the app is not restricted`,
        "Apply the Application Access Policy (or RBAC for Applications) so the app can send only as the shared mailbox.",
      );
    else console.log(`INFO  4. Sending as ${other} failed with HTTP ${r.status} (not a clear 403): ${await text(r)}`);
  } catch (e) {
    bad("4. Restriction test could not run", e.message);
  }
} else {
  console.log("SKIP  4. Restriction test (add --other-mailbox <address> to run it)");
}

console.log(failed ? "\nRESULT: one or more checks FAILED" : "\nRESULT: all checks that ran PASSED");
process.exit(failed ? 1 : 0);
