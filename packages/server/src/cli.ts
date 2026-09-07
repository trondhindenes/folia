// Admin CLI, run next to the server with the same DATABASE_URL and CONFIG:
//
//   pnpm --filter @ai-chat-tool/server admin users list
//   pnpm --filter @ai-chat-tool/server admin users add alice@example.com --name Alice [--admin] [--password ...]
//   pnpm --filter @ai-chat-tool/server admin users promote|demote|disable|enable alice@example.com
//   pnpm --filter @ai-chat-tool/server admin users password alice@example.com
//   pnpm --filter @ai-chat-tool/server admin invites create alice@example.com
//   pnpm --filter @ai-chat-tool/server admin groups create|delete|members <name>
//   pnpm --filter @ai-chat-tool/server admin groups add|remove <name> <email>
//   pnpm --filter @ai-chat-tool/server admin config        # effective configuration, secrets masked
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { stringify } from 'yaml'
import { describeConfig, loadConfig, type ServerConfig } from './config.ts'
import { createDb, describeDbError, runMigrations } from './db/index.ts'
import { MIN_PASSWORD_LENGTH } from './auth/password.ts'
import { AuthError, AuthService } from './auth/service.ts'

const USAGE = `usage:
  admin users list
  admin users add <email> [--name <name>] [--admin] [--password <password>]
  admin users promote|demote|disable|enable <email>
  admin users password <email> [--password <password>]
  admin invites create <email>
  admin groups list
  admin groups create <name>
  admin groups delete <name>
  admin groups members <name>
  admin groups add <name> <email>
  admin groups remove <name> <email>
  admin config`

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | true> } {
  const positional: string[] = []
  const flags: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[a.slice(2)] = next
        i++
      } else flags[a.slice(2)] = true
    } else positional.push(a)
  }
  return { positional, flags }
}

async function askPassword(): Promise<string> {
  const rl = createInterface({ input: stdin, output: stdout })
  try {
    const p1 = await rl.question('Password: ')
    const p2 = await rl.question('Repeat: ')
    if (p1 !== p2) throw new Error('Passwords do not match')
    if (p1.length < MIN_PASSWORD_LENGTH) throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
    return p1
  } finally {
    rl.close()
  }
}

const { positional, flags } = parseArgs(process.argv.slice(2))
const [area, command, arg, arg2] = positional

let config: ServerConfig
try {
  config = loadConfig()
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}

if (area === 'config' && !command) {
  console.log(`# Effective configuration, secrets masked. File: ${config.file ?? '(none)'}. Base: ${config.base} defaults.`)
  const described = describeConfig(config)
  for (const [key, value] of Object.entries(described)) {
    console.log(`# ${key}: from ${config.sources[key]}`)
    process.stdout.write(stringify({ [key]: value }))
  }
  process.exit(0)
}
if (!area || !command) {
  console.log(USAGE)
  process.exit(1)
}

const url = config.databaseUrl
const { db, client } = createDb(url)
const auth = new AuthService(db, config)

try {
  await runMigrations(db)
  await auth.ensureEveryoneGroup()

  if (area === 'users' && command === 'list') {
    const list = await auth.listUsers()
    if (!list.length) console.log('no users yet; the first person to sign in becomes admin')
    for (const u of list) {
      console.log(`${u.role.padEnd(5)} ${u.disabled ? 'disabled ' : ''}${u.email}  "${u.displayName}"  last login ${u.lastLoginAt?.toISOString().slice(0, 16) ?? 'never'}`)
    }
  } else if (area === 'users' && command === 'add') {
    if (!arg) throw new Error(USAGE)
    const password = typeof flags.password === 'string' ? flags.password : await askPassword()
    const u = await auth.createUser({ email: arg, name: typeof flags.name === 'string' ? flags.name : '', role: flags.admin ? 'admin' : undefined, password })
    console.log(`created ${u.role} ${u.email} "${u.displayName}"`)
  } else if (area === 'users' && ['promote', 'demote', 'disable', 'enable'].includes(command)) {
    if (!arg) throw new Error(USAGE)
    const u = await auth.findUserByEmail(arg)
    if (!u) throw new Error(`no user ${arg}`)
    const patch = command === 'promote' ? { role: 'admin' as const } : command === 'demote' ? { role: 'user' as const } : { disabled: command === 'disable' }
    const updated = await auth.updateUser(u.id, patch)
    console.log(`${updated.email}: role=${updated.role} disabled=${updated.disabled}`)
  } else if (area === 'users' && command === 'password') {
    if (!arg) throw new Error(USAGE)
    const u = await auth.findUserByEmail(arg)
    if (!u) throw new Error(`no user ${arg}`)
    await auth.setPassword(u.id, typeof flags.password === 'string' ? flags.password : await askPassword())
    console.log(`password updated for ${u.email}`)
  } else if (area === 'groups' && command === 'list') {
    for (const g of await auth.listGroups()) console.log(`${g.name}${g.builtin ? ' (built-in)' : ''}  ${g.memberCount} member(s)`)
  } else if (area === 'groups' && command === 'create') {
    if (!arg) throw new Error(USAGE)
    const g = await auth.createGroup(arg)
    console.log(`created group "${g.name}"`)
  } else if (area === 'groups' && ['delete', 'members', 'add', 'remove'].includes(command)) {
    if (!arg) throw new Error(USAGE)
    const g = await auth.findGroupByName(arg)
    if (!g) throw new Error(`no group "${arg}"`)
    if (command === 'delete') {
      await auth.deleteGroup(g.id)
      console.log(`deleted group "${g.name}"`)
    } else if (command === 'members') {
      for (const u of await auth.groupMembers(g.id)) console.log(`${u.email}  "${u.name}"`)
    } else {
      if (!arg2) throw new Error(USAGE)
      const u = await auth.findUserByEmail(arg2)
      if (!u) throw new Error(`no user ${arg2}`)
      if (command === 'add') await auth.addGroupMember(g.id, u.id)
      else await auth.removeGroupMember(g.id, u.id)
      console.log(`${command === 'add' ? 'added' : 'removed'} ${u.email} ${command === 'add' ? 'to' : 'from'} "${g.name}"`)
    }
  } else if (area === 'invites' && command === 'create') {
    if (!arg) throw new Error(USAGE)
    const inv = await auth.createInvite(arg, null)
    console.log(`invite for ${arg} (valid 7 days):\n${inv.url}`)
  } else {
    throw new Error(USAGE)
  }
} catch (err) {
  const e = err as NodeJS.ErrnoException
  console.error(e instanceof AuthError ? e.message : e.code ? describeDbError(err, url) : e.message)
  process.exitCode = 1
} finally {
  await client.end()
}
