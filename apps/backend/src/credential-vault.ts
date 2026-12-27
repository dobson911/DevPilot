import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const providers = ['openai', 'anthropic'] as const
export type Provider = typeof providers[number]
type Credential = Provider | 'chatgpt-plan' | 'chatgpt-host'

export function openCredentialVault(directory: string, keyFile: string, readOnly = false) {
  const encoded = readFileSync(keyFile, 'utf8').trim()
  if (!/^[A-Za-z0-9+/]{43}=$/u.test(encoded)) throw new Error('Der Schlüsselspeicher benötigt 32 Base64-kodierte Bytes.')
  const key = Buffer.from(encoded, 'base64')
  if (!readOnly) mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'credentials.sqlite'), { readOnly })
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    if (!readOnly) db.exec(`
      CREATE TABLE IF NOT EXISTS credentials (
        provider TEXT PRIMARY KEY NOT NULL,
        iv BLOB NOT NULL,
        tag BLOB NOT NULL,
        ciphertext BLOB NOT NULL
      ) STRICT;
    `)
  } catch (error) {
    db.close()
    throw error
  }

  return {
    configured(provider: Credential) {
      return Boolean(db.prepare('SELECT 1 FROM credentials WHERE provider = ?').get(provider))
    },
    get(provider: Credential) {
      const row = db.prepare('SELECT iv, tag, ciphertext FROM credentials WHERE provider = ?').get(provider)
      if (!row) return undefined
      const decrypt = createDecipheriv('aes-256-gcm', key, row.iv as Uint8Array)
      decrypt.setAAD(Buffer.from(provider))
      decrypt.setAuthTag(row.tag as Uint8Array)
      return Buffer.concat([decrypt.update(row.ciphertext as Uint8Array), decrypt.final()]).toString('utf8')
    },
    set(provider: Credential, secret: string) {
      const iv = randomBytes(12)
      const encrypt = createCipheriv('aes-256-gcm', key, iv)
      encrypt.setAAD(Buffer.from(provider))
      const ciphertext = Buffer.concat([encrypt.update(secret, 'utf8'), encrypt.final()])
      db.prepare(`
        INSERT INTO credentials (provider, iv, tag, ciphertext) VALUES (?, ?, ?, ?)
        ON CONFLICT(provider) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext
      `).run(provider, iv, encrypt.getAuthTag(), ciphertext)
    },
    remove(provider: Credential) {
      db.prepare('DELETE FROM credentials WHERE provider = ?').run(provider)
    },
    close: () => db.close(),
  }
}
