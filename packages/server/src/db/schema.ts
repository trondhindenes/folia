// Server schema. Edit here, then `pnpm db:generate` to produce a migration under
// drizzle/. Never edit a generated migration; add a new one instead.
import { boolean, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import type { SyncEvent } from '@ai-chat-tool/protocol'

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const chats = pgTable('chats', {
  chatId: uuid('chat_id').primaryKey(),
  title: text('title').notNull(),
  seq: integer('seq').notNull().default(0),
  updatedAt: ts('updated_at').notNull(),
  /** Whoever first published the chat; null for chats from before ownership existed. */
  ownerId: uuid('owner_id'),
  /** Set while the owner has stopped sharing. */
  closedAt: ts('closed_at')
})

export const events = pgTable(
  'events',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.chatId),
    seq: integer('seq').notNull(),
    ts: ts('ts').notNull(),
    clientId: text('client_id').notNull(),
    /** Authenticated writer; null for events recorded before auth existed. */
    userId: uuid('user_id'),
    event: jsonb('event').$type<SyncEvent>().notNull()
  },
  (t) => [primaryKey({ columns: [t.chatId, t.seq] })]
)

export const blobs = pgTable('blobs', {
  hash: text('hash').primaryKey(),
  mediaType: text('media_type').notNull(),
  size: integer('size').notNull(),
  createdAt: ts('created_at').notNull()
})

// ---- identity ------------------------------------------------------------

export type ServerRole = 'admin' | 'user'

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<ServerRole>().notNull().default('user'),
  disabled: boolean('disabled').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastLoginAt: ts('last_login_at')
})

/** External logins linked to a user; one person may sign in through several providers. */
export const identities = pgTable(
  'identities',
  {
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.provider, t.subject] })]
)

export const credentials = pgTable('credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  passwordHash: text('password_hash').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow()
})

export const sessions = pgTable('sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  revokedAt: ts('revoked_at')
})

export type LoginStatus = 'pending' | 'complete' | 'claimed'

/** Browser hand-off for an app sign-in; short lived, deleted on claim. */
export const loginAttempts = pgTable('login_attempts', {
  id: uuid('id').primaryKey(),
  verifierHash: text('verifier_hash').notNull(),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  provider: text('provider'),
  status: text('status').$type<LoginStatus>().notNull().default('pending'),
  sessionId: uuid('session_id').references(() => sessions.id, { onDelete: 'cascade' }),
  /** Plain session token, held only between completion in the browser and the app's claim. */
  pendingToken: text('pending_token'),
  oidcState: text('oidc_state'),
  oidcVerifier: text('oidc_verifier'),
  /** Magic-link sign-in: hashed token from the emailed link and the address it was sent to. */
  magicTokenHash: text('magic_token_hash'),
  magicEmail: text('magic_email'),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull()
})

export const invites = pgTable('invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull(),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at')
})

export const groups = pgTable('groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  builtin: boolean('builtin').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow()
})

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
  },
  (t) => [primaryKey({ columns: [t.groupId, t.userId] })]
)

/** Materialised from share.grant / share.revoke events; the server enforces on this table. */
export const chatAccess = pgTable(
  'chat_access',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.chatId, { onDelete: 'cascade' }),
    principalType: text('principal_type').$type<'user' | 'group'>().notNull(),
    principalId: uuid('principal_id').notNull(),
    role: text('role').$type<'member' | 'viewer'>().notNull(),
    grantedBy: uuid('granted_by'),
    grantedAt: ts('granted_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.chatId, t.principalType, t.principalId] })]
)

/** Grants to people who have no account yet; converted to chat_access rows when they sign up. */
export const pendingGrants = pgTable(
  'pending_grants',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => chats.chatId, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').$type<'member' | 'viewer'>().notNull(),
    grantedBy: uuid('granted_by'),
    grantedAt: ts('granted_at').notNull().defaultNow()
  },
  (t) => [primaryKey({ columns: [t.chatId, t.email] })]
)

/** Server-side key/value state, e.g. the instance id that identifies this database to clients. */
export const serverMeta = pgTable('server_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull()
})
