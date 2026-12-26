import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  jsonb,
  integer,
  time,
  date,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  /**
   * S-10.17 — personal preference, app-owned column on Better Auth's `user`
   * table (same pattern as `member.isActive`/`deactivatedAt` below: Better
   * Auth has no concept of this, so it's a minimal addition rather than a
   * separate one-row-per-user table). "system"/"light"/"dark", not enforced
   * by a DB check — validated at the app/Zod layer, matching this schema's
   * general preference for keeping small enum-ish fields as plain text.
   */
  themePreference: text("theme_preference").default("system").notNull(),
  /**
   * S-09.13 (dashboard v2) — per-user dashboard widget order/visibility,
   * the first dashboard-LAYOUT preference in the app (distinct from
   * `themePreference` above, which is a single flat value, not a list).
   * Nullable — absent means "every widget the viewer's role/capabilities
   * make visible, in DASHBOARD_WIDGETS' registry order, none hidden."
   * Shape: Array<{ widgetKey: string; position: number; hidden: boolean }>
   * (`packages/shared/src/schemas/dashboard-widgets.ts` is the source of
   * truth for valid widgetKey values). A saved widgetKey not present in
   * that registry (a removed/renamed widget) is skipped at read/merge
   * time in `DashboardShell`, never rejected at write time — a stale key
   * must stay storable so a user is never blocked from saving a layout
   * change just because a widget was removed from the registry since they
   * last saved. One JSON column rather than a dedicated table — the whole
   * layout is always read/written as one atomic unit (never "just this
   * user's position for widget X" as an isolated query), the same
   * flexible-shape role `settings.value` already plays for org-level
   * preferences one table over.
   */
  dashboardLayout: jsonb("dashboard_layout"),
  /** US-DASH-26 (D-138, D-179) — "accrual" or "cash" for the dashboard's profit figures; null means accrual. Kept with the layout, on every device. */
  dashboardBasis: text("dashboard_basis"),
  /** US-RPT-23 — the reports this member starred, by slug, shown as Favourites on every device. */
  favouriteReports: jsonb("favourite_reports"),
  /** US-BANK-03 (D-140) — the money account this person last used on each kind of form: `{ payment, vendor_payment, expense, refund, tax_payment, money_in_out }`. */
  lastMoneyAccounts: jsonb("last_money_accounts"),
  /** US-OPS-39 (D-238) — records this person opened, newest first (`[{ type, id, openedAt }]`, up to 10); titles and access are read again each time. */
  recentItems: jsonb("recent_items").$type<{ type: string; id: string; openedAt: string }[]>(),
  /** US-OPS-39 — searches this person opened a result from, newest first (up to 5). */
  recentSearches: jsonb("recent_searches").$type<string[]>(),
  /** US-TEAM-24 (D-233) — an Owner set this password; they choose their own before anything else works. */
  mustChangePassword: boolean("must_change_password").default(false).notNull(),
  /** US-AUTH-20 (D-291) — sign-in needs a code after the password. Never without a `two_factor` row. */
  twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
  /**
   * PRD S-10.22 — per-user override of the org's default meeting-reminder
   * lead time (minutes before a meeting starts to send the S-10.21
   * "starting soon" notification). Nullable, same "absent = fall back"
   * convention as `dashboardLayout`: null means "use the org default"
   * (`settings` key `meeting_reminder_lead_minutes`), which itself falls
   * back to a hardcoded default if the org has never set one — see
   * MeetingReminderWorker for the full three-tier resolution order.
   */
  meetingReminderLeadMinutes: integer("meeting_reminder_lead_minutes"),
  /**
   * US-NTF-13/14 (D-093) — the daily digest email. `digestEnabled` null
   * means "the role's default": on for Owners, off for everyone else.
   * `digestTime` is organisation time; `digestDays` is "weekdays" or
   * "daily". `digestLastSentOn` (organisation date) makes sure a member
   * gets at most one digest a day, whatever the worker's timing.
   */
  digestEnabled: boolean("digest_enabled"),
  digestTime: time("digest_time").default("07:00").notNull(),
  digestDays: text("digest_days").default("weekdays").notNull(),
  digestLastSentOn: date("digest_last_sent_on", { mode: "string" }),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("active_organization_id"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

/**
 * US-AUTH-20 (D-291) — a person's authenticator key and recovery codes, both
 * encrypted with AUTH_SECRET. The columns down to `lockedUntil` are Better
 * Auth's two-factor plugin's; a row exists only while two-factor is on.
 */
export const twoFactor = pgTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    verified: boolean("verified").default(true).notNull(),
    failedVerificationCount: integer("failed_verification_count").default(0).notNull(),
    lockedUntil: timestamp("locked_until"),
    /** The 30-second step of the last code accepted: that code and any before it are refused from then on. */
    lastUsedStep: integer("last_used_step"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("two_factor_user_id_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const organization = pgTable(
  "organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    logo: text("logo"),
    createdAt: timestamp("created_at").notNull(),
    metadata: text("metadata"),
  },
  (table) => [uniqueIndex("organization_slug_uidx").on(table.slug)],
);

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").default("member").notNull(),
    createdAt: timestamp("created_at").notNull(),
    /**
     * S-10.3 — "deactivate a user without deleting their history". This is
     * deliberately an app-owned column on Better Auth's `member` table, not
     * Better Auth's own admin-plugin `user.banned` field: that field is
     * global/instance-wide (bans the person everywhere), whereas
     * deactivation here must be per-organisation membership — it only
     * revokes this org's access and must never touch journal lines, audit
     * entries, or anything else keyed by `user_id`. Better Auth has no
     * built-in per-membership disable, so this is the minimal addition.
     * A deactivated member's session is rejected by an org-role check
     * (deactivated members carry no usable role), not by deleting the row.
     */
    isActive: boolean("is_active").default(true).notNull(),
    deactivatedAt: timestamp("deactivated_at"),
    /**
     * PRD §2.1/§7 — the instance's super-admin. Exactly one member row per
     * organisation may have this set; enforced below by a partial unique
     * index rather than relying on application logic alone. Set once, on
     * the very first signup (see auth.ts's user.create.after hook), and
     * moved only via an explicit transfer action — never a side effect of
     * promote/demote or deactivation.
     */
    isPrimaryOwner: boolean("is_primary_owner").default(false).notNull(),
    /**
     * Demo-data marker, same convention as contacts.isDemo/quotes.isDemo —
     * but deliberately scoped to the MEMBERSHIP row, not the underlying
     * `user`/`account` login row. `DemoDataService.deleteAll` removes a
     * demo member's org access (this row) on cleanup, never the person's
     * actual account/session/credential history — deleting a login account
     * is a materially bigger, harder-to-reverse action than removing a
     * business record, and Primary-Owner-only orgs must never accidentally
     * lose their only Owner if a demo membership happened to be marked
     * incorrectly (see the primary-owner uniqueness index above — demo
     * members are never seeded as Primary Owner, only staff/field).
     */
    isDemo: boolean("is_demo").default(false).notNull(),
  },
  (table) => [
    index("member_organizationId_idx").on(table.organizationId),
    index("member_userId_idx").on(table.userId),
    // At most one primary owner per org. "At least one exists" is an
    // application invariant (signup hook + promote/demote/transfer
    // endpoints never allow the last one to be removed), not something a
    // DB constraint alone can express.
    uniqueIndex("member_org_primary_owner_uidx")
      .on(table.organizationId)
      .where(sql`${table.isPrimaryOwner} = true`),
  ],
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").default("pending").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** US-ONB-35 — the demo's two invites: never usable, removed with the demo. */
    isDemo: boolean("is_demo").default(false).notNull(),
  },
  (table) => [
    index("invitation_organizationId_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);

export const jwks = pgTable("jwks", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  privateKey: text("private_key").notNull(),
  createdAt: timestamp("created_at").notNull(),
  expiresAt: timestamp("expires_at"),
  // US-MCP-01 (D-257): Better Auth 1.7 records each key's algorithm and curve.
  alg: text("alg"),
  crv: text("crv"),
});

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  members: many(member),
  invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  invitations: many(invitation),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));

/**
 * US-MCP-03 (D-257, D-258) — Better Auth 1.7's OAuth provider (clients,
 * by CIMD or registration), the MCP resource, consents and tokens. Generated by
 * `auth generate`; Spine reads them for connections (agent_connections).
 */
export const oauthClient = pgTable(
  "oauth_client",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id").notNull().unique(),
    clientSecret: text("client_secret"),
    clientDiscoveryId: text("client_discovery_id"),
    disabled: boolean("disabled").default(false),
    skipConsent: boolean("skip_consent"),
    enableEndSession: boolean("enable_end_session"),
    subjectType: text("subject_type"),
    scopes: text("scopes").array(),
    clientCredentialsScopes: text("client_credentials_scopes")
      .array()
      .default([]),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at"),
    updatedAt: timestamp("updated_at"),
    name: text("name"),
    uri: text("uri"),
    icon: text("icon"),
    contacts: text("contacts").array(),
    tos: text("tos"),
    policy: text("policy"),
    softwareId: text("software_id"),
    softwareVersion: text("software_version"),
    softwareStatement: text("software_statement"),
    redirectUris: text("redirect_uris").array().notNull(),
    postLogoutRedirectUris: text("post_logout_redirect_uris").array(),
    backchannelLogoutUri: text("backchannel_logout_uri"),
    backchannelLogoutSessionRequired: boolean(
      "backchannel_logout_session_required",
    ),
    tokenEndpointAuthMethod: text("token_endpoint_auth_method"),
    applicationType: text("application_type"),
    jwks: text("jwks"),
    jwksUri: text("jwks_uri"),
    grantTypes: text("grant_types").array(),
    responseTypes: text("response_types").array(),
    requirePKCE: boolean("require_pkce"),
    dpopBoundAccessTokens: boolean("dpop_bound_access_tokens").default(false),
    referenceId: text("reference_id"),
    metadata: jsonb("metadata"),
  },
  (table) => [index("oauthClient_userId_idx").on(table.userId)],
);

export const oauthResource = pgTable("oauth_resource", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull().unique(),
  name: text("name").notNull(),
  accessTokenTtl: integer("access_token_ttl"),
  refreshTokenTtl: integer("refresh_token_ttl"),
  signingAlgorithm: text("signing_algorithm"),
  signingKeyId: text("signing_key_id"),
  allowedScopes: text("allowed_scopes").array(),
  customClaims: jsonb("custom_claims"),
  dpopBoundAccessTokensRequired: boolean(
    "dpop_bound_access_tokens_required",
  ).default(false),
  disabled: boolean("disabled").default(false),
  createdAt: timestamp("created_at"),
  updatedAt: timestamp("updated_at"),
  policyVersion: integer("policy_version").default(1),
  metadata: jsonb("metadata"),
});

export const oauthClientResource = pgTable(
  "oauth_client_resource",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    resourceId: text("resource_id")
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: "cascade" }),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at"),
  },
  (table) => [
    uniqueIndex("oauthClientResource_clientId_resourceId_uidx").on(
      table.clientId,
      table.resourceId,
    ),
    index("oauthClientResource_clientId_idx").on(table.clientId),
    index("oauthClientResource_resourceId_idx").on(table.resourceId),
  ],
);

export const oauthRefreshToken = pgTable(
  "oauth_refresh_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    revoked: timestamp("revoked"),
    rotatedAt: timestamp("rotated_at"),
    rotationReplayResponse: text("rotation_replay_response"),
    rotationReplayExpiresAt: timestamp("rotation_replay_expires_at"),
    authTime: timestamp("auth_time"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauthRefreshToken_clientId_idx").on(table.clientId),
    index("oauthRefreshToken_sessionId_idx").on(table.sessionId),
    index("oauthRefreshToken_userId_idx").on(table.userId),
    index("oauthRefreshToken_authorizationCodeId_idx").on(
      table.authorizationCodeId,
    ),
  ],
);

export const oauthAccessToken = pgTable(
  "oauth_access_token",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, {
      onDelete: "set null",
    }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    authorizationCodeId: text("authorization_code_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    refreshId: text("refresh_id").references(() => oauthRefreshToken.id, {
      onDelete: "cascade",
    }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    revoked: timestamp("revoked"),
    confirmation: jsonb("confirmation"),
    scopes: text("scopes").array().notNull(),
  },
  (table) => [
    index("oauthAccessToken_clientId_idx").on(table.clientId),
    index("oauthAccessToken_sessionId_idx").on(table.sessionId),
    index("oauthAccessToken_userId_idx").on(table.userId),
    index("oauthAccessToken_authorizationCodeId_idx").on(
      table.authorizationCodeId,
    ),
    index("oauthAccessToken_refreshId_idx").on(table.refreshId),
  ],
);

export const oauthConsent = pgTable(
  "oauth_consent",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    referenceId: text("reference_id"),
    resources: text("resources").array(),
    requestedUserInfoClaims: text("requested_user_info_claims").array(),
    scopes: text("scopes").array().notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (table) => [
    index("oauthConsent_clientId_idx").on(table.clientId),
    index("oauthConsent_userId_idx").on(table.userId),
  ],
);

export const oauthClientAssertion = pgTable("oauth_client_assertion", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at").notNull(),
});

export const oauthClientRelations = relations(oauthClient, ({ one, many }) => ({
  user: one(user, {
    fields: [oauthClient.userId],
    references: [user.id],
  }),
  oauthClientResources: many(oauthClientResource),
  oauthRefreshTokens: many(oauthRefreshToken),
  oauthAccessTokens: many(oauthAccessToken),
  oauthConsents: many(oauthConsent),
}));

export const oauthResourceRelations = relations(oauthResource, ({ many }) => ({
  oauthClientResources: many(oauthClientResource),
}));

export const oauthClientResourceRelations = relations(
  oauthClientResource,
  ({ one }) => ({
    oauthClient: one(oauthClient, {
      fields: [oauthClientResource.clientId],
      references: [oauthClient.clientId],
    }),
    oauthResource: one(oauthResource, {
      fields: [oauthClientResource.resourceId],
      references: [oauthResource.identifier],
    }),
  }),
);

export const oauthRefreshTokenRelations = relations(
  oauthRefreshToken,
  ({ one, many }) => ({
    oauthClient: one(oauthClient, {
      fields: [oauthRefreshToken.clientId],
      references: [oauthClient.clientId],
    }),
    session: one(session, {
      fields: [oauthRefreshToken.sessionId],
      references: [session.id],
    }),
    user: one(user, {
      fields: [oauthRefreshToken.userId],
      references: [user.id],
    }),
    oauthAccessTokens: many(oauthAccessToken),
  }),
);

export const oauthAccessTokenRelations = relations(
  oauthAccessToken,
  ({ one }) => ({
    oauthClient: one(oauthClient, {
      fields: [oauthAccessToken.clientId],
      references: [oauthClient.clientId],
    }),
    session: one(session, {
      fields: [oauthAccessToken.sessionId],
      references: [session.id],
    }),
    user: one(user, {
      fields: [oauthAccessToken.userId],
      references: [user.id],
    }),
    oauthRefreshToken: one(oauthRefreshToken, {
      fields: [oauthAccessToken.refreshId],
      references: [oauthRefreshToken.id],
    }),
  }),
);

export const oauthConsentRelations = relations(oauthConsent, ({ one }) => ({
  oauthClient: one(oauthClient, {
    fields: [oauthConsent.clientId],
    references: [oauthClient.clientId],
  }),
  user: one(user, {
    fields: [oauthConsent.userId],
    references: [user.id],
  }),
}));
