/**
 * A new, empty database for one test site: SQLite in memory, or a real server when
 * `POSTGRES_URL` or `MONGODB_URL` is set (`pnpm test:postgres` and `pnpm test:mongodb`, which start their own).
 */

import { randomUUID } from 'node:crypto'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import type { Config } from 'payload'

// Payload creates tables once per process. Several sites here share one, each with its own database.
process.env.PAYLOAD_FORCE_DRIZZLE_PUSH = 'true'

/** SQLite runs without transactions here, and so does MongoDB when it is not a replica set. */
export const hasTransactions = Boolean(process.env.POSTGRES_URL || process.env.MONGODB_URL?.includes('replicaSet='))
export const databaseName = process.env.POSTGRES_URL ? 'Postgres' : process.env.MONGODB_URL ? 'MongoDB' : 'SQLite'

export const newName = () => `test_${randomUUID().replaceAll('-', '')}`

/** `name` and `hasTables`: for a second server on the same database. `connections`: how many Postgres may have at once. */
export async function testDatabase({ name = newName(), hasTables = false, connections }: { name?: string; hasTables?: boolean; connections?: number } = {}): Promise<Config['db']> {
  const mongo = process.env.MONGODB_URL
  if (mongo) {
    const { mongooseAdapter } = await import('@payloadcms/db-mongodb')
    const url = new URL(mongo)
    url.pathname = `/${name}`
    // Without `ensureIndexes` the collections are still being made when a test starts, which a transaction does not wait for.
    const adapter = mongooseAdapter({ url: url.toString(), ensureIndexes: true })
    return {
      ...adapter,
      init: (args) => {
        const db = adapter.init(args)
        const { connect } = db
        db.connect = async function (...options) {
          await connect?.apply(this, options)
          // The oldest Payload this plugin takes only waits for the collections themselves
          await Promise.all(Object.values(db.versions).map((versions) => versions.ensureIndexes()))
        }
        return db
      },
    }
  }
  const server = process.env.POSTGRES_URL
  if (!server) return sqliteAdapter({ client: { url: ':memory:' } })
  const { postgresAdapter } = await import('@payloadcms/db-postgres')
  // The adapter creates the database. Comparing the tables with those that are there fails on Postgres 18 with the oldest Payload.
  return postgresAdapter({ ...(hasTables ? { push: false } : {}), pool: { connectionString: `${server}/${name}`, ...(connections ? { max: connections } : {}) } })
}
