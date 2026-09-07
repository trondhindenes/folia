// `pnpm db:migrate`: apply pending migrations without starting the server.
import { createDb, describeDbError, runMigrations } from './index.ts'
import { loadConfig } from '../config.ts'

const { databaseUrl: url } = loadConfig()
const { db, client } = createDb(url)
try {
  await runMigrations(db)
  console.log('migrations applied')
} catch (err) {
  console.error(describeDbError(err, url))
  process.exitCode = 1
} finally {
  await client.end()
}
