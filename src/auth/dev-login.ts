import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Compares two secrets without leaking, through timing, how much of the
 * guess was right. Both sides are hashed first so the lengths always match.
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Test-login gate. With no DEV_LOGIN_PASSCODE configured the test login is
 * open (local development only). Once a passcode is configured, a correct
 * passcode is required for every test login.
 */
export function devLoginPasscodeOk(
  provided: unknown,
  expected: string | undefined,
): boolean {
  if (!expected) return true;
  return typeof provided === "string" && safeEqual(provided, expected);
}
