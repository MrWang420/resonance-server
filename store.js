'use strict';
/* One small key-value table. PostgreSQL when DATABASE_URL is set, otherwise a local SQLite file.
   Documents are cached in memory and written shortly after they change. */
const DELAY = 700, MAX_CACHE = 5000;
class Store {
  constructor() { this.cache = new Map(); this.dirty = new Map(); this.timer = null; this.busy = Promise.resolve(); }
  async open() {
    if (process.env.DATABASE_URL) {
      const { Pool } = require('pg');
      const url = process.env.DATABASE_URL, local = /@(localhost|127\.0\.0\.1|\[::1\]|dpg-[a-z0-9-]+)(:|\/)/.test(url) || process.env.PGSSL === '0';
      this.pool = new Pool({ connectionString: url, max: 5, ssl: local ? false : { rejectUnauthorized: process.env.PGSSL_STRICT === '1' } });
      this.pool.on('error', e => console.error('database', e.message));
      await this.pool.query('CREATE TABLE IF NOT EXISTS kv (k text PRIMARY KEY, v jsonb NOT NULL, t timestamptz NOT NULL DEFAULT now())');
      this.kind = 'postgres';
    } else {
      const { DatabaseSync } = require('node:sqlite');
      this.db = new DatabaseSync(process.env.SQLITE_FILE || 'resonance.db');
      this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL, t INTEGER NOT NULL)');
      this.kind = 'sqlite';
    }
    return this;
  }
  async get(k) {
    if (this.cache.has(k)) { const v = this.cache.get(k); this.cache.delete(k); this.cache.set(k, v); return v; }
    let v = null;
    if (this.pool) { const r = await this.pool.query('SELECT v FROM kv WHERE k=$1', [k]); v = r.rows[0] ? r.rows[0].v : null; }
    else { const r = this.db.prepare('SELECT v FROM kv WHERE k=?').get(k); v = r ? JSON.parse(r.v) : null; }
    if (this.cache.has(k)) return this.cache.get(k);           // another caller loaded or changed it meanwhile
    if (v !== null) { this.cache.set(k, v); this.trim(); }
    return v;
  }
  trim() {
    if (this.cache.size <= MAX_CACHE) return;
    for (const k of this.cache.keys()) { if (this.cache.size <= MAX_CACHE * .9) break; if (!this.dirty.has(k) && !(this.pinned && this.pinned(k))) this.cache.delete(k); }
  }
  put(k, v) { this.cache.set(k, v); this.dirty.set(k, true); this.later(); this.trim(); }
  del(k) { this.cache.set(k, null); this.dirty.set(k, false); this.later(); }
  later() { if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush().catch(e => console.error('save failed', e.message)); }, DELAY); }
  flush() { return this.busy = this.busy.catch(() => {}).then(() => this.write()); }
  async write() {
    const job = [...this.dirty]; this.dirty.clear();
    const rows = job.map(([k, keep]) => [k, keep ? JSON.stringify(this.cache.get(k)) : null]);
    if (!rows.length) return;
    try {
      if (this.pool) {
        const c = await this.pool.connect();
        try {
          await c.query('BEGIN');
          for (const [k, v] of rows) v === null ? await c.query('DELETE FROM kv WHERE k=$1', [k]) : await c.query('INSERT INTO kv(k,v,t) VALUES($1,$2,now()) ON CONFLICT(k) DO UPDATE SET v=$2,t=now()', [k, v]);
          await c.query('COMMIT');
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      } else {
        this.db.exec('BEGIN');
        try {
          for (const [k, v] of rows) v === null ? this.db.prepare('DELETE FROM kv WHERE k=?').run(k) : this.db.prepare('INSERT INTO kv(k,v,t) VALUES(?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v,t=excluded.t').run(k, v, Date.now());
          this.db.exec('COMMIT');
        } catch (e) { this.db.exec('ROLLBACK'); throw e; }
      }
    } catch (e) { for (const [k, keep] of job) if (!this.dirty.has(k)) this.dirty.set(k, keep); this.later(); throw e; }
  }
  async close() { clearTimeout(this.timer); await this.flush(); if (this.pool) await this.pool.end(); else this.db.close(); }
}
module.exports = { Store };
