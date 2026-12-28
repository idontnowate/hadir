/*
 * حساب القسم في المتصفح: الانضمام والأعضاء، ونسخة من حضور مواد الأساتذة (لرئيس القسم)، والقوائم الرسمية.
 * آخر نسخة تبقى على الجهاز فتُعرض بدون إنترنت.
 */
import { openDb, getAll, putMany, delMany, deleteDb } from './idb.js';
import { DeptData } from './core/dept.js';
import { isOffline } from './remote.js';

const dbName = (accountId) => `hadir-dept-${accountId}`;

export class Department {
  constructor({ accountId, clock, onChange, onAuthError }) {
    this.accountId = accountId;
    this.onChange = onChange || (() => {});
    this.onAuthError = onAuthError || (() => {});
    this.data = new DeptData({ clock });
    this.me = null; // the department as the server tells this account (hadir__dept_json)
    this.lists = new Map(); // key -> {key, data, rev, deleted}
    this.docs = new Map(); // `${account}|${key}` -> document of a teacher
    this.pulledAt = 0;
    this.checkedAt = 0;
    this.error = null;
    this.view = null;
  }

  static wipe(accountId) { return deleteDb(dbName(accountId)); }

  async open() {
    this.db = await openDb(dbName(this.accountId), { docs: 'k', lists: 'key', meta: 'k' });
    const meta = Object.fromEntries((await getAll(this.db, 'meta')).map((m) => [m.k, m.v]));
    this.me = meta.me || null;
    this.pulledAt = meta.pulledAt || 0;
    for (const l of await getAll(this.db, 'lists')) this.lists.set(l.key, l);
    if (this.isHead) {
      const docs = await getAll(this.db, 'docs');
      for (const d of docs) this.docs.set(d.k, d);
      this.data.setRules(this.rules);
      this.data.apply(docs);
    }
  }

  connect(remote, token) { this.remote = remote; this.token = token; }

  close() {
    this.closed = true;
    if (this.db) this.db.close();
  }

  get member() { return !!this.me && this.me.role !== 'pending'; }
  get isHead() { return !!this.me && this.me.role === 'head'; }
  get info() { return (this.member && this.me.info) || {}; }
  get rules() { return this.info.rules || null; }

  rpc(fn, params, opts) {
    if (!this.remote || !this.token) return Promise.reject(Object.assign(new Error('offline'), { code: 'OFFLINE' }));
    return this.remote.rpc(fn, { p_token: this.token, ...params }, opts);
  }

  save(k, v) { return this.db && !this.closed ? putMany(this.db, 'meta', [{ k, v }]).catch(() => {}) : null; }

  /** The server's answer about the department; "info" comes only when it changed. */
  async accept(dept) {
    if (this.closed) return;
    const old = this.me;
    if (dept && !dept.info && old && old.id === dept.id) dept.info = old.info;
    this.me = dept || null;
    this.view = null;
    this.save('me', this.me);
    if (old && (!dept || old.id !== dept.id || (old.role === 'head' && dept.role !== 'head'))) await this.clear(!dept || old.id !== dept.id);
    this.data.setRules(this.rules);
    if (this.isHead) await this.keepMembers();
    this.onChange();
  }

  async clear(withLists) {
    await delMany(this.db, 'docs', [...this.docs.keys()]).catch(() => {});
    this.docs.clear();
    this.data.teachers.clear();
    this.pulledAt = 0;
    this.save('pulledAt', 0);
    if (withLists) {
      await delMany(this.db, 'lists', [...this.lists.keys()]).catch(() => {});
      this.lists.clear();
    }
  }

  /** The attendance of a teacher who left the department is not kept on this device. */
  async keepMembers() {
    const ids = new Set(this.me.members.filter((m) => m.role !== 'pending').map((m) => m.id));
    const gone = [...this.docs.keys()].filter((k) => !ids.has(k.slice(0, k.indexOf('|'))));
    if (!gone.length) return;
    for (const k of gone) { this.docs.delete(k); this.data.forget(k.slice(0, k.indexOf('|'))); }
    await delMany(this.db, 'docs', gone).catch(() => {});
  }

  /** Ask the server about the department and fetch what changed in the official lists. */
  async refresh() {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      try {
        const r = await this.rpc('dept', { p_at: this.me && this.member ? this.me.at : null }, { timeout: 12000 });
        this.checkedAt = Date.now();
        this.error = null;
        await this.accept(r.dept);
        const have = Math.max(0, ...[...this.lists.values()].map((l) => l.rev));
        if (this.member && this.me.lists > have) await this.pullLists(have);
      } catch (e) {
        this.fail(e);
      } finally {
        this.checking = null;
      }
    })();
    return this.checking;
  }

  fail(e) {
    if (this.closed) return;
    this.error = e.code || 'SERVER';
    if (e.code === 'AUTH') this.onAuthError(this.remote.id);
    else if (!isOffline(e) && e.code !== 'NO_SCHEMA' && e.code !== 'NOT_FOUND') console.error('department', e);
    this.onChange();
  }

  async pullLists(since) {
    for (let more = true; more && !this.closed;) {
      const r = await this.rpc('dept_lists', { p_since: since });
      for (const d of r.docs) { this.lists.set(d.key, d); since = d.rev; }
      await putMany(this.db, 'lists', r.docs).catch(() => {});
      more = r.more;
    }
    this.onChange();
  }

  /** Fetch what changed in the teachers' attendance (heads only). */
  async pull() {
    if (!this.isHead) return this.refresh();
    if (this.pulling) return this.pulling;
    this.pulling = (async () => {
      try {
        const since = {};
        for (const d of this.docs.values()) since[d.acc] = Math.max(since[d.acc] || 0, d.rev);
        for (let more = true; more && !this.closed;) {
          const r = await this.rpc('dept_pull', { p_since: since, p_at: this.me.at }, { timeout: 30000 });
          const docs = r.docs.map((d) => ({ ...d, k: `${d.acc}|${d.key}` }));
          for (const d of docs) { this.docs.set(d.k, d); since[d.acc] = Math.max(since[d.acc] || 0, d.rev); }
          this.data.apply(docs);
          this.view = null;
          await putMany(this.db, 'docs', docs).catch(() => {});
          more = r.more;
          if (!more) {
            this.pulledAt = Date.now();
            this.error = null;
            this.save('pulledAt', this.pulledAt);
            await this.accept(r.dept);
          }
        }
      } catch (e) {
        this.fail(e);
      } finally {
        this.pulling = null;
      }
    })();
    return this.pulling;
  }

  overview() {
    if (!this.isHead) return null;
    if (!this.view || Date.now() - this.view.at > 60000) this.view = { at: Date.now(), ...this.data.overview(this.me.members) };
    return this.view;
  }

  /** The official lists, in the order of the stages, the shifts and the sections. */
  groups() {
    const out = [...this.lists.values()].filter((l) => !l.deleted).map((l) => ({ ...l.data, rev: l.rev }));
    return out.sort((a, b) => a.stage.localeCompare(b.stage, 'ar') || (a.shift === b.shift ? 0 : a.shift === 'morning' ? -1 : 1) || a.name.localeCompare(b.name, 'ar'));
  }

  async saveLists(groups, { deleted = false } = {}) {
    for (let i = 0; i < groups.length; i += 20) {
      await this.rpc('dept_list_save', { p_docs: groups.slice(i, i + 20).map(({ rev, ...g }) => ({ key: `grp:${g.id}`, data: deleted ? { id: g.id } : g, deleted })) }, { timeout: 30000 });
    }
    await this.pullLists(Math.max(0, ...[...this.lists.values()].map((l) => l.rev)));
  }
}
