import { DatabaseSync } from 'node:sqlite'

type Migration = (database: DatabaseSync) => void

export function openVersionedStore(path: string, migrations: readonly Migration[], readOnly = false) {
  const database = new DatabaseSync(path, { readOnly })
  try {
    database.exec('PRAGMA busy_timeout = 5000')
    // Read the schema version while holding the write lock so concurrent startups cannot repeat a migration.
    if (!readOnly) database.exec('BEGIN IMMEDIATE')
    const version = Number(database.prepare('PRAGMA user_version').get()?.user_version)
    if (!Number.isSafeInteger(version) || version < 0 || version > migrations.length) {
      throw new Error('Das Datenbankschema wird von dieser DevPilot-Version nicht unterstützt.')
    }
    if (!readOnly) {
      for (let index = version; index < migrations.length; index++) {
        migrations[index]!(database)
        database.exec(`PRAGMA user_version = ${index + 1}`)
      }
      database.exec('COMMIT')
    }
    return database
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    database.close()
    throw error
  }
}
