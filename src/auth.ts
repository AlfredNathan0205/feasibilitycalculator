/**
 * NextAuth (Auth.js) v5 configuration.
 *
 * Two providers:
 *
 *  1. Microsoft Entra ID — the ONLY provider allowed in production (§2:
 *     "Microsoft Entra ID SSO only. No local accounts, no password
 *     storage."). Only registered when the three Entra env vars are
 *     present, so an incomplete/misconfigured deployment fails loudly
 *     (no provider registered => sign-in is unavailable) rather than
 *     silently falling back to something weaker.
 *
 *  2. A dev-only Credentials provider, for local testing before an Entra
 *     tenant exists. Registered ONLY when `ALLOW_DEV_LOGIN=true` is
 *     explicitly set — deliberately a separate flag from NODE_ENV, so a
 *     misconfigured production deployment that happens to run with
 *     NODE_ENV=development (e.g. a bad script) doesn't silently expose
 *     password-less login. There is no password: it's a list of the
 *     seeded test users to pick from, because local testing needs no
 *     stronger a barrier than "don't expose port 3000 to the internet."
 *
 * The jwt callback is the ONLY place role information enters the session —
 * it resolves roles from role_holders server-side via resolveSessionRoles()
 * and bakes them into the token. The client never supplies its own role
 * claim, and nothing in authz.ts trusts anything from the request body.
 */

import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import { eq } from "drizzle-orm";
import * as schema from "./db/schema.js";
import { resolveSessionRoles } from "./auth/resolve-session-roles.js";
import { getDb } from "./lib/db.js";
import { provisionEntraUser } from "./auth/provision-entra-user.js";
import { devLoginPasscodeOk } from "./auth/dev-login.js";
import {
  refreshSessionRoles,
  rolesAreStale,
  SESSION_MAX_AGE_SECONDS,
} from "./auth/session-refresh.js";

const devLoginEnabled = process.env.ALLOW_DEV_LOGIN === "true";

const providers = [];

if (
  process.env.AUTH_MICROSOFT_ENTRA_ID_ID &&
  process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET &&
  process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER
) {
  providers.push(
    MicrosoftEntraID({
      clientId: process.env.AUTH_MICROSOFT_ENTRA_ID_ID,
      clientSecret: process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET,
      issuer: process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER,
    }),
  );
}

if (devLoginEnabled) {
  providers.push(
    Credentials({
      id: "dev-login",
      name: "Dev Login (local testing only — never enabled without ALLOW_DEV_LOGIN=true)",
      credentials: {
        upn: { label: "Test user UPN", type: "text" },
        passcode: { label: "Passcode", type: "password" },
      },
      async authorize(credentials) {
        const upn = credentials?.upn;
        if (typeof upn !== "string" || upn.length === 0) return null;
        // When DEV_LOGIN_PASSCODE is set, the test login needs it. Set it on
        // any shared test site so the site is not open to anyone who knows a name.
        if (!devLoginPasscodeOk(credentials?.passcode, process.env.DEV_LOGIN_PASSCODE)) {
          return null;
        }

        const db = getDb();
        const [user] = await db
          .select()
          .from(schema.users)
          .where(eq(schema.users.upn, upn));

        if (!user || !user.active) return null;

        return {
          id: user.id,
          name: user.displayName,
          email: user.email,
        };
      },
    }),
  );
}

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers,
  // A sign-in lasts at most 12 hours; roles are re-checked every few minutes (see jwt below).
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
  callbacks: {
    async jwt({ token, user, account, profile }) {
      // Entra sign-in: the provider's user.id is the Entra identity, not our
      // users.id, so link (or create) the users row first. Without this a
      // real Entra login would resolve no roles at all.
      if (account?.provider === "microsoft-entra-id" && profile) {
        const p = profile as Record<string, unknown>;
        const objectId = String(p.oid ?? p.sub ?? "");
        const upn = String(p.preferred_username ?? p.email ?? "");
        if (!objectId || !upn) throw new Error("Entra profile is missing oid/upn");
        const row = await provisionEntraUser(getDb(), {
          objectId,
          upn,
          displayName: String(p.name ?? upn),
          email: typeof p.email === "string" ? p.email : null,
        });
        if (!row)
          throw new Error(
            "Sign-in refused: account is inactive or UPN is bound to another identity",
          );
        user = { ...user, id: row.id };
      }
      // Only re-resolve roles on sign-in (when `user` is populated), not on
      // every subsequent request — avoids a DB round trip per request while
      // still never trusting a client-supplied claim (the resolution
      // itself only ever happens server-side, here).
      if (user?.id) {
        const db = getDb();
        const { accessRoles, approvalAuthorityRoles } = await resolveSessionRoles(
          db,
          user.id,
        );
        token.userId = user.id;
        token.accessRoles = accessRoles;
        token.approvalAuthorityRoles = approvalAuthorityRoles;
        token.rolesCheckedAt = Date.now();
      } else if (typeof token.userId === "string" && rolesAreStale(token.rolesCheckedAt)) {
        // Existing session: pick up role changes and deactivation without
        // waiting for the person to sign in again.
        const fresh = await refreshSessionRoles(getDb(), token.userId);
        token.accessRoles = fresh.accessRoles;
        token.approvalAuthorityRoles = fresh.approvalAuthorityRoles;
        token.rolesCheckedAt = Date.now();
      }
      return token;
    },
    async session({ session, token }) {
      session.userId = token.userId as string;
      session.accessRoles = (token.accessRoles as string[]) ?? [];
      session.approvalAuthorityRoles = (token.approvalAuthorityRoles as string[]) ?? [];
      return session;
    },
  },
});
