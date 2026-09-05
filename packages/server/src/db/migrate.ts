// `pnpm db:migrate`: apply pending migrations without starting the server.
import { createDb, databaseUrl, describeDbError, runMigrations } from './index.ts'

const { url } = databaseUrl()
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
