import { DatabaseSync } from 'node:sqlite'

// Only the student actions are exposed. Their repository interface uses
// document reads, writes and deletes inside a single transaction.
export function openTimetableStore(filename) {
  const sqlite = new DatabaseSync(filename)
  try {
    sqlite.exec(`
      PRAGMA busy_timeout = 1500;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS documents (
        collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (collection, id)
      ) WITHOUT ROWID;
    `)
    const read = sqlite.prepare('SELECT value FROM documents WHERE collection = ? AND id = ?')
    const any = sqlite.prepare('SELECT 1 AS present FROM documents WHERE collection = ? LIMIT 1')
    const put = sqlite.prepare('INSERT INTO documents VALUES (?, ?, ?) ON CONFLICT(collection, id) DO UPDATE SET value = excluded.value')
    const del = sqlite.prepare('DELETE FROM documents WHERE collection = ? AND id = ?')
    const tx = {
      get(collection, id) {
        const row = read.get(collection, id)
        return row && { ...JSON.parse(row.value), _id: id }
      },
      hasAny(collection) {
        return Boolean(any.get(collection))
      },
      set(collection, id, value) {
        const { _id, ...body } = value
        put.run(collection, id, JSON.stringify(body))
      },
      remove(collection, id) {
        del.run(collection, id)
      },
    }
    let pending = Promise.resolve()
    // Keep each async callback on a single SQLite transaction and serialize
    // callbacks that share this connection.
    function run(begin, repository, callback) {
      const operation = pending.then(async () => {
        sqlite.exec(begin)
        try {
          const result = await callback(repository)
          sqlite.exec('COMMIT')
          return result
        }
        catch (error) {
          sqlite.exec('ROLLBACK')
          throw error
        }
      })
      pending = operation.catch(() => {})
      return operation
    }
    const reader = { get: tx.get }
    return {
      transaction: callback => run('BEGIN IMMEDIATE', tx, callback),
      // A read snapshot can proceed while another connection reserves a write.
      readTransaction: callback => run('BEGIN', reader, callback),
      async close() {
        await pending
        sqlite.close()
      },
    }
  }
  catch (error) {
    sqlite.close()
    throw error
  }
}
