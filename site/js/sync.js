/*
 * المزامنة: نسخة كاملة من بيانات الأستاذ محفوظة في المتصفح (تعمل بدون إنترنت)،
 * وتُرسل التعديلات إلى الخادم (السحابي و/أو المحلي) وتُستقبل تعديلات الأجهزة الأخرى.
 * عند تعديل نفس الوثيقة من جهازين تُدمج النسختان (الأحدث يفوز لكل عنصر).
 */
import { mergeDoc } from './core/model.js';
import { sameData, clone } from './core/util.js';
import { openDb, getAll, putMany, deleteDb } from './idb.js';
import { isOffline, errorText } from './remote.js';

export class Syncer {
  constructor({ td, accountId, onRemoteChange, onStatus, onAuthError }) {
    this.td = td;
    this.accountId = accountId;
    this.docs = new Map();
    this.meta = new Map();
    this.remotes = new Map();
    this.busy = new Map();
    this.onRemoteChange = onRemoteChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onAuthError = onAuthError || (() => {});
  }

  static dbName(accountId) { return `hadir-${accountId}`; }

  static wipe(accountId) { return deleteDb(Syncer.dbName(accountId)); }

  async open() {
    this.db = await openDb(Syncer.dbName(this.accountId), { docs: 'key', meta: 'k' });
    for (const d of await getAll(this.db, 'docs')) this.docs.set(d.key, d);
    for (const m of await getAll(this.db, 'meta')) this.meta.set(m.k, m.v);
    for (const d of this.docs.values()) if (d.data) this.td.applyDoc(d.key, d.data);
  }

  get hasLocalData() { return this.docs.size > 0; }

  setMeta(k, v) {
    this.meta.set(k, v);
    return putMany(this.db, 'meta', [{ k, v }]).catch(() => {});
  }

  addRemote(remote, token) {
    const old = this.remotes.get(remote.id);
    this.remotes.set(remote.id, { remote, token, status: old?.status || 'idle', lastSync: this.meta.get(`last:${remote.id}`) || 0, again: null });
  }

  removeRemote(id) { this.remotes.delete(id); }

  /** Save what the teacher just changed (call it right after changing td, before any await). */
  commit() {
    const keys = this.td.takeTouched();
    const changed = [];
    for (const key of keys) {
      const data = this.td.docData(key);
      if (!data) continue;
      let doc = this.docs.get(key);
      if (doc && sameData(doc.data, data)) continue;
      if (!doc) {
        doc = { key, data: null, ver: 0, rem: {} };
        this.docs.set(key, doc);
      }
      doc.data = clone(data);
      doc.ver += 1;
      changed.push(doc);
    }
    if (!changed.length) return Promise.resolve(0);
    this.schedulePush();
    return putMany(this.db, 'docs', changed).then(() => changed.length);
  }

  pendingFor(id) {
    let n = 0;
    for (const d of this.docs.values()) if (d.ver > (d.rem[id]?.ver || 0)) n++;
    return n;
  }

  schedulePush(ms = 700) {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => { for (const id of this.remotes.keys()) this.run(id, false); }, ms);
  }

  start() {
    this.stop();
    this.timer = setInterval(() => this.kick(), 20000);
    this.onOnline = () => this.kick();
    window.addEventListener('online', this.onOnline);
    this.kick();
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.pushTimer);
    if (this.onOnline) window.removeEventListener('online', this.onOnline);
  }

  kick() {
    return Promise.all([...this.remotes.keys()].map((id) => this.run(id, true)));
  }

  /** Push, then pull, for one server; never two runs at once for the same server. */
  run(id, pull) {
    const r = this.remotes.get(id);
    if (!r || !r.token) return Promise.resolve();
    if (this.busy.get(id)) {
      r.again = r.again === true || pull ? true : 'push';
      return this.busy.get(id);
    }
    const p = (async () => {
      try {
        await this.push(r);
        if (pull) await this.pull(r);
        r.status = r.refused ? 'error' : 'ok';
        r.error = r.refused || null;
        r.lastSync = Date.now();
        this.setMeta(`last:${id}`, r.lastSync);
      } catch (e) {
        if (e.code === 'AUTH') {
          r.status = 'auth';
          this.onAuthError(id);
        } else {
          r.status = isOffline(e) ? 'offline' : 'error';
          r.error = e.message;
          if (!isOffline(e)) console.error('sync', id, e);
        }
      } finally {
        this.busy.delete(id);
        this.onStatus(this.status());
        const again = r.again;
        r.again = null;
        if (again && r.status === 'ok') this.run(id, again === true);
      }
    })();
    this.busy.set(id, p);
    return p;
  }

  async push(r) {
    const id = r.remote.id;
    for (let round = 0; round < 4; round++) {
      const dirty = [...this.docs.values()].filter((d) => d.ver > (d.rem[id]?.ver || 0));
      if (!dirty.length) return;
      for (let i = 0; i < dirty.length; i += 100) {
        const batch = dirty.slice(i, i + 100).map((doc) => ({ doc, ver: doc.ver, data: doc.data }));
        const res = await r.remote.rpc('push', {
          p_token: r.token,
          p_docs: batch.map((b) => ({ key: b.doc.key, data: b.data, base: b.doc.rem[id]?.rev || 0, deleted: !!b.data.del })),
        });
        const changed = [];
        const save = [];
        res.results.forEach((x, k) => {
          const b = batch[k];
          if (!b) return;
          if (x.ok) {
            b.doc.rem[id] = { rev: x.rev, ver: b.ver };
          } else if (x.conflict) {
            this.absorb(id, b.doc.key, x.data, x.rev, changed, true);
          } else {
            // refused by the server (e.g. too large): do not retry it forever
            console.warn('push refused', b.doc.key, x.error);
            b.doc.rem[id] = { rev: b.doc.rem[id]?.rev || 0, ver: b.ver };
            r.refused = errorText(x.error);
          }
          save.push(b.doc);
        });
        await putMany(this.db, 'docs', save);
        if (changed.length) this.onRemoteChange(changed);
      }
    }
  }

  async pull(r) {
    const id = r.remote.id;
    let since = this.meta.get(`cur:${id}`) || 0;
    for (let page = 0; page < 100; page++) {
      const res = await r.remote.rpc('pull', { p_token: r.token, p_since: since });
      const changed = [];
      const save = [];
      for (const d of res.docs || []) {
        const doc = this.absorb(id, d.key, d.data, d.rev, changed, false);
        if (doc) save.push(doc);
      }
      await putMany(this.db, 'docs', save);
      if (changed.length) this.onRemoteChange(changed);
      since = res.rev || since;
      await this.setMeta(`cur:${id}`, since);
      if (!res.more) break;
    }
  }

  /** Fold the server's copy of a document into ours. */
  absorb(id, key, srvData, srvRev, changed, force) {
    // keep what the teacher changed a moment ago: save it before folding the server's copy in
    this.commit();
    let doc = this.docs.get(key);
    if (!doc) {
      if (!srvData) return null;
      doc = { key, data: clone(srvData), ver: 1, rem: { [id]: { rev: srvRev, ver: 1 } } };
      this.docs.set(key, doc);
      this.td.applyDoc(key, doc.data);
      changed.push(key);
      return doc;
    }
    if (!force && srvRev && doc.rem[id]?.rev === srvRev) return null;
    const prevVer = doc.rem[id]?.ver || 0;
    const merged = mergeDoc(key, doc.data, srvData);
    if (!sameData(merged, doc.data)) {
      doc.data = clone(merged);
      doc.ver += 1;
      this.td.applyDoc(key, doc.data);
      changed.push(key);
    }
    const clean = !!srvData && sameData(merged, srvData);
    doc.rem[id] = { rev: srvRev || 0, ver: clean ? doc.ver : Math.min(prevVer, doc.ver - 1) };
    return doc;
  }

  status() {
    const out = {};
    for (const [id, r] of this.remotes) out[id] = { status: r.status, lastSync: r.lastSync, pending: this.pendingFor(id), error: r.error || null };
    return out;
  }

  close() {
    this.stop();
    try { this.db && this.db.close(); } catch { /* closed */ }
  }
}
