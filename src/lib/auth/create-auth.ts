import { betterAuth, type BetterAuthOptions } from "better-auth"
import { APIError, createAuthMiddleware, getOAuthState } from "better-auth/api"
import { beginInvitation, invitedUser, registrationLookups } from "./beta-invite"
import { betaClosed, betaMember, memberLookups } from "./beta"
import { expireCookie, setSessionCookie } from "better-auth/cookies"
import type { Pool } from "pg"
import type { SendAuthEmail } from "./email"
import { registered } from "../measurement-receipts"
import { passwordEmail, verificationEmail, welcomeEmail, RESET_SECONDS, VERIFICATION_SECONDS } from "./email-messages"
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, REMEMBERED_SESSION_SECONDS, TEMPORARY_SESSION_SECONDS } from "./policy"

type AuthConfiguration = {
  pool: Pool
  origin: string
  secret: string
  providers: BetterAuthOptions["socialProviders"]
  sendEmail: SendAuthEmail
}

export function createAuth({ pool, origin, secret, providers, sendEmail }: AuthConfiguration) {
  if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters")
  return betterAuth({
    appName: "UNDA",
    baseURL: origin,
    secret,
    database: pool,
    trustedOrigins: [origin],
    user: { modelName: "auth_user" },
    session: {
      modelName: "auth_session",
      expiresIn: REMEMBERED_SESSION_SECONDS,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 10,
      cookieCache: { enabled: false },
    },
    account: {
      modelName: "auth_account",
      encryptOAuthTokens: true,
      accountLinking: { enabled: true, requireLocalEmailVerified: true, allowDifferentEmails: false, trustedProviders: [] },
    },
    verification: { modelName: "auth_verification" },
    socialProviders: providers ?? {},
    emailAndPassword: {
      enabled: true,
      disableSignUp: betaClosed(),
      requireEmailVerification: true,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: RESET_SECONDS,
      sendResetPassword: async ({ user, url }) => sendEmail(passwordEmail(user.email, url)),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: VERIFICATION_SECONDS,
      sendVerificationEmail: async ({ user, url }) => sendEmail(verificationEmail(user.email, url)),
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limit",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/request-password-reset": { window: 60, max: 3 },
        "/send-verification-email": { window: 60, max: 3 },
      },
    },
    // Tests and deployed handlers must enforce the same trusted-origin policy.
    advanced: { disableOriginCheck: false, cookiePrefix: "unda", useSecureCookies: origin.startsWith("https://") },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!betaClosed()) return
        if (["/sign-up/email", "/verify-email", "/send-verification-email"].includes(ctx.path)) {
          throw new APIError("FORBIDDEN", { code: "BETA_CLOSED", message: "Registration is closed." })
        }
        if (ctx.path === "/sign-in/social" && ctx.body?.additionalData?.betaRegistration === true) {
          if (ctx.body?.provider !== "google" || ctx.body?.requestSignUp !== true || ctx.body?.idToken != null)
            throw new APIError("FORBIDDEN", { code: "signup_disabled", message: "Registration is closed." })
          await beginInvitation(pool)
        }
        const raw = ctx.context.internalAdapter
        const members = memberLookups(raw)
        const internalAdapter = ctx.path.startsWith("/callback/") || ctx.path === "/sign-in/social"
          ? registrationLookups(raw, members) : members
        return { context: { context: { internalAdapter } } }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (!ctx.context.newSession) return
        if (ctx.path === "/sign-in/email" && ctx.body?.rememberMe === true) {
          expireCookie(ctx, ctx.context.authCookies.dontRememberToken)
          return
        }
        if (ctx.path !== "/sign-in/social" && !ctx.path.startsWith("/callback/")) return
        // Read the preference from validated OAuth state, so simultaneous login
        // flows cannot overwrite each other's choice in a browser-wide cookie.
        const state = await getOAuthState<{ rememberMe?: boolean }>()
        const rememberMe = ctx.path === "/sign-in/social" ? ctx.body?.additionalData?.rememberMe === true : state?.rememberMe === true
        const headers = ctx.context.responseHeaders
        const name = ctx.context.authCookies.sessionToken.name
        if (headers) {
          const remaining = headers.getSetCookie().filter((cookie) => !cookie.startsWith(`${name}=`))
          headers.delete("set-cookie")
          for (const cookie of remaining) headers.append("set-cookie", cookie)
        }
        if (rememberMe) expireCookie(ctx, ctx.context.authCookies.dontRememberToken)
        await setSessionCookie(ctx, ctx.context.newSession, !rememberMe)
      }),
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            if (betaClosed()) return invitedUser(pool, user, ctx?.path, ctx?.params?.id)
          },
          after: async (user, ctx) => {
            if (user.emailVerified) {
              if (ctx?.path.startsWith("/callback/") || ctx?.path === "/sign-in/social") registered(ctx, "social")
              await sendEmail(welcomeEmail(user, origin, "social", ctx?.params?.id))
                .catch(() => console.error("Welcome email delivery failed"))
            }
          },
        },
        update: {
          after: async (user, ctx) => {
            if (ctx?.path === "/verify-email" && user.emailVerified) {
              // Only the first verification writes the user. An anonymous
              // sign-up response also looks successful for an existing email.
              registered(ctx, "email")
              await sendEmail(welcomeEmail(user, origin, "email"))
                .catch(() => console.error("Welcome email delivery failed"))
            }
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            if (betaClosed()) {
              if (!betaMember(session.userId)) return false
              const verified = await pool.query('SELECT 1 FROM auth_user WHERE id=$1 AND "emailVerified" IS TRUE', [session.userId])
              if (verified.rowCount !== 1) return false
            }
            if (!ctx || (ctx.path !== "/sign-in/social" && !ctx.path.startsWith("/callback/"))) return
            const state = await getOAuthState<{ rememberMe?: boolean }>()
            const rememberMe = ctx.path === "/sign-in/social" ? ctx.body?.additionalData?.rememberMe === true : state?.rememberMe === true
            if (!rememberMe) {
              return { data: { ...session, expiresAt: new Date(Date.now() + TEMPORARY_SESSION_SECONDS * 1_000) } }
            }
          },
        },
      },
    },
  })
}
