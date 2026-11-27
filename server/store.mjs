import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(directory) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(path.join(directory, 'lab.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, created TEXT NOT NULL, data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL);');
  }
  calls() { return this.db.prepare('SELECT data FROM calls ORDER BY created DESC LIMIT 200').all().map(row => JSON.parse(row.data)); }
  save(call) { this.db.prepare('INSERT INTO calls VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(call.id, call.createdAt, JSON.stringify(call)); }
  log(log) {
    const result = this.db.prepare('INSERT INTO logs(data) VALUES (?)').run(JSON.stringify(log));
    const id = Number(result.lastInsertRowid);
    if (id % 100 === 0) this.db.prepare('DELETE FROM logs WHERE id < ?').run(id - 5000);
    return { id, ...log };
  }
  logs() { return this.db.prepare('SELECT id, data FROM logs ORDER BY id DESC LIMIT 500').all().reverse().map(row => ({ id: row.id, ...JSON.parse(row.data) })); }
  close() { this.db.close(); }
}
