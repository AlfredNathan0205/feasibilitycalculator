import { NextResponse } from "next/server";
import {
  dispatchQueuedNotifications,
  parseAllowedRecipients,
} from "../../../../services/notifications/dispatch-notifications.js";
import { getEmailSender } from "../../../../lib/mail.js";
import { safeEqual } from "../../../../auth/dev-login.js";
import { getDb } from "../../../../lib/db.js";
import { enqueueExpiringReminders } from "../../../../services/niche-notifications.js";
import { enqueueApprovalReminders } from "../../../../services/approval-reminders.js";

/**
 * Not session-gated — there's no human sitting at a browser for a
 * scheduled job. Gated instead by CRON_SECRET, matching Vercel Cron
 * Jobs' documented convention of sending `Authorization: Bearer
 * $CRON_SECRET` on its own scheduled invocations when that env var is
 * set (see vercel.json's schedule for this route).
 *
 * IMPORTANT: Vercel Cron Jobs invoke the configured path with a GET
 * request, not POST — confirmed against Vercel's own documentation
 * (every "Secure Cron Job Route Handler" example Vercel publishes for
 * Next.js exports `GET`, not `POST`). The route originally only exported
 * POST, which would have made the cron schedule in vercel.json silently
 * 405 forever without ever actually dispatching anything. GET is the one
 * that matters for the cron to work; POST is kept too so a manual trigger
 * (curl, Claude Code, a future Admin "send now" button) can still use the
 * more conventional method for a state-changing action.
 */
async function handleDispatch(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured on this deployment" },
      { status: 500 },
    );
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader || !safeEqual(authHeader, `Bearer ${cronSecret}`)) {
    return NextResponse.json({ error: "Not authorized" }, { status: 401 });
  }

  const appBaseUrl = process.env.NEXTAUTH_URL;
  if (!appBaseUrl) {
    return NextResponse.json(
      { error: "NEXTAUTH_URL is not configured on this deployment" },
      { status: 500 },
    );
  }

  const db = getDb();

  try {
    // Idempotent: each expiring assessment is queued at most once.
    await enqueueExpiringReminders(db);
    // Digests for sign-offs waiting too long. Off until APPROVAL_REMINDERS_ENABLED=true,
    // so real approvers are not emailed about test data on first deploy.
    if (process.env.APPROVAL_REMINDERS_ENABLED === "true") {
      await enqueueApprovalReminders(db);
    }
    const result = await dispatchQueuedNotifications(db, getEmailSender(), {
      appBaseUrl,
      allowedRecipients: parseAllowedRecipients(process.env.EMAIL_ALLOWED_RECIPIENTS),
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error("Notification dispatch failed", err);
    return NextResponse.json(
      { error: "Internal error dispatching notifications" },
      { status: 500 },
    );
  }
}

export async function GET(request: Request) {
  return handleDispatch(request);
}

export async function POST(request: Request) {
  return handleDispatch(request);
}
