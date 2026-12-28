# -*- coding: utf-8 -*-
"""
حاضر — الخادم المحلي لقاعات بدون إنترنت، وخادم الجامعة.

يشغّل الموقع على حاسوب الأستاذ ويستقبل مسح الطلاب عبر شبكة القاعة (واي فاي أو نقطة اتصال)
دون الحاجة إلى إنترنت. لا يحتاج أي مكتبات إضافية: Python 3.8 أو أحدث فقط.
ومع الخيار --public يعمل خادماً دائماً لقسم أو كلية، خلف خادم ويب يوفّر HTTPS (انظر HOSTING.md).

التشغيل:  py server.py            (أو انقر مرتين على «Start-Hadir.bat»)
خيارات:   --port 7676  --site <مجلد الموقع>  --data <مجلد البيانات>  --no-browser
          --allow-remote-teacher   (السماح بفتح صفحة الأستاذ من جهاز آخر في الشبكة)
          --public                 (خادم الجامعة: للأساتذة والطلاب من أي مكان، بدلاً من Supabase)
          --backup <ملف>           (نسخة كاملة من البيانات، والخادم يعمل)
          --accounts               (قائمة الحسابات)
          --registration <كلمة>    (لا يُنشأ حساب أستاذ إلا بهذه الكلمة، و"" تفتح التسجيل للجميع)
          --new-key <مستخدم>       (مفتاح استرداد جديد لأستاذ نسي كلمة المرور وأضاع مفتاحه)
          --wait-minutes 15        (مدة منع الدخول بعد أن يسجّل الطالب خروجه)

البيانات تُحفظ في ملف data/hadir.db بجانب هذا الملف.
"""
import argparse
import gzip
import hashlib
import hmac
import json
import math
import mimetypes
import os
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, unquote

VERSION = '3.0.0'
HERE = os.path.dirname(os.path.abspath(__file__))
USERNAME_RE = re.compile(r'^[a-z0-9_.\-\u0621-\u064a\u0660-\u0669]{3,32}$')
CODE_RE = re.compile(r'^[A-Za-z0-9]{8}$')
SID_RE = re.compile(r'^[A-Za-z0-9]{6,16}$')
DEVICE_RE = re.compile(r'^[A-Za-z0-9_-]{8,64}$')
KEY_RE = re.compile(r'^(acct|(sec|stu|ses):[A-Za-z0-9_-]{4,40})$')
LIST_RE = re.compile(r'^grp:[A-Za-z0-9_-]{4,40}$')
TOKEN_RE = re.compile(r'^[0-9a-f]{64}$')
UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
KEY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
PBKDF2_ROUNDS = 200_000
PUBLIC_FUNCS = {'time', 'submit', 'result', 'student_login', 'student_logout', 'student_state', 'student_report'}

try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass


def now_ms():
    return int(time.time() * 1000)


def rand(n, chars):
    return ''.join(secrets.choice(chars) for _ in range(n))


def sha(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def hash_secret(secret):
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac('sha256', secret.encode('utf-8'), bytes.fromhex(salt), PBKDF2_ROUNDS).hex()
    return 'pbkdf2$%d$%s$%s' % (PBKDF2_ROUNDS, salt, dk)


def check_secret(secret, stored):
    try:
        _, rounds, salt, dk = stored.split('$')
        got = hashlib.pbkdf2_hmac('sha256', (secret or '').encode('utf-8'), bytes.fromhex(salt), int(rounds)).hex()
        return hmac.compare_digest(got, dk)
    except Exception:
        hashlib.pbkdf2_hmac('sha256', b'x', b'saltsaltsaltsalt', PBKDF2_ROUNDS)  # same delay either way
        return False


def norm_key(k):
    return re.sub(r'[^A-Za-z0-9]', '', k or '').upper()


def new_recovery():
    r = rand(12, KEY_CHARS)
    return '%s-%s-%s' % (r[:4], r[4:8], r[8:])


# exam numbers and personal codes in the form they are compared in
# (the same rules as examKey in site/js/core/arabic.js and supabase/hadir.sql)
DIGITS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')
EXAM_SEP_RE = re.compile('[\\s\\-_/\\\\.\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]')


def exam_key(v):
    return EXAM_SEP_RE.sub('', str(v or '').translate(DIGITS)).lower()


EASY = {'123123', '112233', '121212', '123321', '102030', '100200', 'abc123', '123abc', 'a123456', '123456a', 'abcdef', 'abcd1234', 'qwerty', 'qwerty123',
        'password', 'password1', 'passw0rd', 'admin1', 'admin123', 'iraq123', 'iloveyou'}


def easy_password(p):
    """The first ones somebody would try (the same rule as hadir__check_password in supabase/hadir.sql)."""
    k = p.translate(DIGITS).lower()
    return len(set(k)) == 1 or k in '01234567890123456789' or k in '98765432109876543210' or k in EASY


class Limiter:
    """Counts attempts per bucket in a time window (in memory: a restart forgets them)."""

    def __init__(self):
        self.b = {}  # bucket -> (end of its window, attempts)
        self.room = 20000

    def full(self, bucket, limit):
        end, hits = self.b.get(bucket, (0, 0))
        return end > now_ms() and hits >= limit

    def left(self, bucket, limit):
        """Seconds until a bucket that is over its limit has room again; 0 when it has."""
        end, hits = self.b.get(bucket, (0, 0))
        return max(0, math.ceil((end - now_ms()) / 1000)) if hits > limit else 0

    def forget(self, bucket):
        self.b.pop(bucket, None)

    def hit(self, bucket, limit, window_ms):
        t = now_ms()
        end, hits = self.b.get(bucket, (0, 0))
        if end <= t:
            end, hits = t + window_ms, 0
        self.b[bucket] = (end, hits + 1)
        if len(self.b) > self.room:
            self.b = {k: v for k, v in self.b.items() if v[0] > t}
            self.room = max(20000, 2 * len(self.b))
        return hits < limit


def clean(text, max_len):
    return re.sub(r'\s+', ' ', str(text or '')).strip()[:max_len + 1]


def lan_addresses():
    """IPv4 addresses phones in the room can reach, best first."""
    found = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('10.255.255.255', 1))  # no packet is sent; this only picks the default interface
        found.append(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(info[4][0])
    except Exception:
        pass
    out = []
    for ip in found:
        if ip.startswith('127.') or ip.startswith('169.254.') or ip in out:
            continue
        out.append(ip)

    def rank(ip):
        if ip.startswith('192.168.'):
            return 0
        if ip.startswith('10.'):
            return 1
        if re.match(r'^172\.(1[6-9]|2\d|3[01])\.', ip):
            return 2
        return 3
    return sorted(out, key=rank)


class ApiError(Exception):
    def __init__(self, code, **extra):
        super().__init__(code)
        self.code = code
        self.extra = extra


# ---------------------------------------------------------------- database
class Store:
    def __init__(self, path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.lock = threading.RLock()
        self.db.execute('pragma journal_mode=wal')
        self.db.execute('pragma synchronous=normal')
        self.db.executescript('''
        create table if not exists accounts (
          id text primary key, username text unique not null, display_name text not null, subject text not null,
          code text unique not null, pw text not null, rec text not null, failed integer not null default 0,
          locked_until integer, created_at integer not null, updated_at integer not null);
        create table if not exists logins (token_hash text primary key, account_id text not null, created_at integer, last_used integer);
        create table if not exists docs (
          account_id text not null, key text not null, data text not null, rev integer not null,
          deleted integer not null default 0, updated_at integer, primary key (account_id, key));
        create index if not exists docs_rev on docs(account_id, rev);
        create table if not exists scans (
          id integer primary key autoincrement, account_id text not null, sid text not null, kind text not null,
          body text not null, device text not null, ip text, receipt text not null, received_at integer not null,
          result text, result_at integer);
        create index if not exists scans_open on scans(account_id, id) where result is null;
        create index if not exists scans_device on scans(account_id, device, received_at);
        create table if not exists seats (
          account_id text not null, ex text not null, code text not null, phone text not null, host text,
          since integer not null, closed_at integer, next_phone text, next_at integer, free_at integer,
          primary key (account_id, ex, code));
        create index if not exists seats_phone on seats(phone);
        create table if not exists depts (id text primary key, code text unique not null, info text not null, created_at integer not null, updated_at integer not null);
        create table if not exists members (account_id text primary key, dept_id text not null, role text not null, joined_at integer not null);
        create index if not exists members_dept on members(dept_id);
        create table if not exists lists (
          dept_id text not null, key text not null, data text not null, rev integer not null, deleted integer not null default 0,
          updated_at integer, primary key (dept_id, key));
        create table if not exists meta (k text primary key, v text);
        ''')
        self.tidy()

    def tidy(self):
        """Scans are not kept: three days after the answer, 45 days without one. The attendance is in the documents."""
        t = self.tidied = now_ms()
        self.db.execute('delete from scans where received_at < ? or (result is not null and result_at < ?)', (t - 45 * 86400000, t - 3 * 86400000))

    def one(self, sql, args=()):
        return self.db.execute(sql, args).fetchone()

    def all(self, sql, args=()):
        return self.db.execute(sql, args).fetchall()

    def run(self, sql, args=()):
        return self.db.execute(sql, args)

    def next_rev(self):
        row = self.one("select v from meta where k = 'rev'")
        rev = (int(row['v']) if row else 0) + 1
        self.run("insert into meta (k, v) values ('rev', ?) on conflict(k) do update set v = excluded.v", (str(rev),))
        return rev


def account_json(a):
    return {'id': a['id'], 'username': a['username'], 'displayName': a['display_name'], 'subject': a['subject'], 'code': a['code'], 'createdAt': a['created_at']}


# ---------------------------------------------------------------- API (same functions and parameters as supabase/hadir.sql)
class Api:
    def __init__(self, store, wait_ms=15 * 60000, public=False):
        self.s = store
        self.public = public  # the server of a university, open to everyone: limits against guessing, as in hadir.sql
        self.wait_ms = wait_ms  # after signing out (hadir__wait in hadir.sql)
        self.limits = Limiter()
        self._roster = (None, {})
        self.used = {}  # characters of the documents of an account, counted when it first saves something

    # -- helpers
    def auth(self, token):
        if not isinstance(token, str) or not TOKEN_RE.match(token):
            raise ApiError('AUTH')
        row = self.s.one('select account_id, last_used from logins where token_hash = ?', (sha(token),))
        if not row:
            raise ApiError('AUTH')
        if row['last_used'] < now_ms() - 3600000:
            self.s.run('update logins set last_used = ? where token_hash = ?', (now_ms(), sha(token)))
        return row['account_id']

    def new_token(self, account_id):
        t = secrets.token_hex(32)
        self.s.run('insert into logins (token_hash, account_id, created_at, last_used) values (?, ?, ?, ?)', (sha(t), account_id, now_ms(), now_ms()))
        return t

    def get_account(self, account_id):
        return self.s.one('select * from accounts where id = ?', (account_id,))

    def check_password(self, p, old=False):
        if not isinstance(p, str) or len(p) < 6 or (not old and easy_password(p)):
            raise ApiError('WEAK_PASSWORD')
        if len(p) > 200:
            raise ApiError('BAD_INPUT')

    def check_profile(self, name, subject):
        name = clean(name, 80)
        subject = clean(subject, 80)
        if len(name) < 2 or len(name) > 80:
            raise ApiError('BAD_NAME')
        if len(subject) < 1 or len(subject) > 80:
            raise ApiError('BAD_SUBJECT')
        return name, subject

    def free_code(self, wanted=None):
        if isinstance(wanted, str) and CODE_RE.match(wanted) and not self.s.one('select 1 from accounts where code = ?', (wanted,)):
            return wanted
        while True:
            c = rand(8, CODE_CHARS)
            if not self.s.one('select 1 from accounts where code = ?', (c,)):
                return c

    def unlocked(self, fn, *args):
        """Hashing a password is slow on purpose: the phones and the other teachers are served meanwhile."""
        self.s.lock.release()
        try:
            return fn(*args)
        finally:
            self.s.lock.acquire()

    def attempt(self, a, ip):
        """One more try to open an account, counted before the password is checked, so that many at the same moment count too.
        Eight wrong ones from one address close the account for that address, for ten minutes: a student who knows the name
        cannot shut the teacher out from elsewhere. Sixty from everywhere close it for everybody."""
        here, lim = ('pw:%s:%s' % (a['id'], ip), 8, 600000), self.limits
        every = ('pw:%s' % a['id'], 60, 600000)
        if not lim.hit(*here) or not lim.hit(*every):
            raise ApiError('LOCKED', retryAfter=max(lim.left(*here[:2]), lim.left(*every[:2]), 1))

    def retyped(self, a, password):
        """The password typed again before an important change."""
        if not self.limits.hit('again:' + a['id'], 20, 600000):
            raise ApiError('RATE')
        if not self.unlocked(check_secret, password or '', a['pw']):
            raise ApiError('BAD_PASSWORD')

    def invite(self):
        """What a teacher has to know to make an account on the server of a university (--registration); '' when everybody can."""
        row = self.s.one("select v from meta where k = 'registration'") if self.public else None
        return exam_key(row['v']) if row else ''

    def limit(self, *buckets):
        for bucket, limit, window_ms in buckets if self.public else ():
            if not self.limits.hit(bucket, limit, window_ms):
                raise ApiError('RATE')

    # -- public
    def fn_time(self, p, ctx):
        return {'now': now_ms(), 'app': 'hadir', 'schema': 4, 'invite': bool(self.invite())}

    def fn_register(self, p, ctx):
        user = str(p.get('p_username') or '').strip().lower()
        if not USERNAME_RE.match(user):
            raise ApiError('BAD_USERNAME')
        self.check_password(p.get('p_password'))
        if p['p_password'].lower() == user:
            raise ApiError('WEAK_PASSWORD')
        name, subject = self.check_profile(p.get('p_display_name'), p.get('p_subject'))
        self.limit(('reg:' + ctx['ip'], 100, 3600000), ('reg:all', 1000, 3600000))
        if self.invite() and exam_key(p.get('p_invite')) != self.invite():
            raise ApiError('INVITE')
        if self.s.one('select 1 from accounts where username = ?', (user,)):
            raise ApiError('USERNAME_TAKEN')
        acc_id = p.get('p_id') or str(uuid.uuid4())
        if not isinstance(acc_id, str) or not UUID_RE.match(acc_id):
            raise ApiError('BAD_INPUT')
        if self.get_account(acc_id):
            raise ApiError('EXISTS')
        key = new_recovery()
        pw, rec = self.unlocked(hash_secret, p['p_password']), self.unlocked(hash_secret, norm_key(key))
        t = now_ms()
        try:
            self.s.run('insert into accounts (id, username, display_name, subject, code, pw, rec, created_at, updated_at) values (?,?,?,?,?,?,?,?,?)',
                       (acc_id, user, name, subject, self.free_code(p.get('p_code')), pw, rec, t, t))
        except sqlite3.IntegrityError:
            raise ApiError('USERNAME_TAKEN')
        a = self.get_account(acc_id)
        return {'token': self.new_token(acc_id), 'account': account_json(a), 'recoveryKey': key, 'now': now_ms()}

    def fn_adopt(self, p, ctx):
        """Make a local copy of an account that exists on the website (same id, so data syncs)."""
        if self.public:
            raise ApiError('LOCAL_ONLY')
        src = p.get('p_account') or {}
        acc_id = src.get('id')
        user = str(src.get('username') or '').strip().lower()
        if not isinstance(acc_id, str) or not UUID_RE.match(acc_id) or not USERNAME_RE.match(user):
            raise ApiError('BAD_INPUT')
        self.check_password(p.get('p_password'), old=True)
        name, subject = self.check_profile(src.get('displayName'), src.get('subject'))
        other = self.s.one('select id from accounts where username = ? and id <> ?', (user, acc_id))
        if other:
            raise ApiError('USERNAME_TAKEN')
        t = now_ms()
        cur = self.get_account(acc_id)
        if cur:
            code = cur['code'] if src.get('code') == cur['code'] else self.free_code(src.get('code'))
            self.s.run('update accounts set username = ?, display_name = ?, subject = ?, code = ?, pw = ?, updated_at = ? where id = ?',
                       (user, name, subject, code, hash_secret(p['p_password']), t, acc_id))
        else:
            self.s.run('insert into accounts (id, username, display_name, subject, code, pw, rec, created_at, updated_at) values (?,?,?,?,?,?,?,?,?)',
                       (acc_id, user, name, subject, self.free_code(src.get('code')), hash_secret(p['p_password']), '', int(src.get('createdAt') or t), t))
        a = self.get_account(acc_id)
        return {'token': self.new_token(acc_id), 'account': account_json(a), 'now': now_ms()}

    def fn_login(self, p, ctx):
        self.limit(('login:' + ctx['ip'], 300, 600000))
        user = str(p.get('p_username') or '').strip().lower()
        a = self.s.one('select * from accounts where username = ?', (user,))
        if a:
            self.attempt(a, ctx['ip'])
        if not self.unlocked(check_secret, p.get('p_password') or '', a['pw'] if a else 'bad'):
            raise ApiError('BAD_LOGIN')
        self.limits.forget('pw:%s:%s' % (a['id'], ctx['ip']))
        return {'token': self.new_token(a['id']), 'account': account_json(a), 'now': now_ms()}

    def fn_recover(self, p, ctx):
        self.check_password(p.get('p_new_password'))
        self.limit(('login:' + ctx['ip'], 300, 600000))
        user = str(p.get('p_username') or '').strip().lower()
        a = self.s.one('select * from accounts where username = ?', (user,))
        if a:
            self.attempt(a, ctx['ip'])
        if not self.unlocked(check_secret, norm_key(p.get('p_recovery_key')), (a['rec'] if a else '') or 'bad'):
            raise ApiError('BAD_RECOVERY')
        pw = self.unlocked(hash_secret, p['p_new_password'])
        self.s.run('update accounts set pw = ?, updated_at = ? where id = ?', (pw, now_ms(), a['id']))
        self.s.run('delete from logins where account_id = ?', (a['id'],))
        self.limits.forget('pw:%s:%s' % (a['id'], ctx['ip']))
        return {'token': self.new_token(a['id']), 'account': account_json(a), 'now': now_ms()}

    def fn_logout(self, p, ctx):
        tok = p.get('p_token')
        if isinstance(tok, str) and TOKEN_RE.match(tok):
            self.s.run('delete from logins where token_hash = ?', (sha(tok),))
        return {'ok': True}

    def fn_me(self, p, ctx):
        return {'account': account_json(self.get_account(self.auth(p.get('p_token')))), 'now': now_ms()}

    def fn_update_profile(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        name, subject = self.check_profile(p.get('p_display_name'), p.get('p_subject'))
        self.s.run('update accounts set display_name = ?, subject = ?, updated_at = ? where id = ?', (name, subject, now_ms(), acc))
        return {'account': account_json(self.get_account(acc))}

    def fn_change_password(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        self.check_password(p.get('p_new'))
        self.retyped(self.get_account(acc), p.get('p_old'))
        pw = self.unlocked(hash_secret, p['p_new'])
        self.s.run('update accounts set pw = ?, updated_at = ? where id = ?', (pw, now_ms(), acc))
        self.s.run('delete from logins where account_id = ? and token_hash <> ?', (acc, sha(p['p_token'])))
        return {'ok': True}

    def fn_new_recovery(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        self.retyped(self.get_account(acc), p.get('p_password'))
        key = new_recovery()
        rec = self.unlocked(hash_secret, norm_key(key))
        self.s.run('update accounts set rec = ?, updated_at = ? where id = ?', (rec, now_ms(), acc))
        return {'recoveryKey': key}

    def fn_delete_account(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        self.retyped(self.get_account(acc), p.get('p_password'))
        if self.only_head(acc):
            dept = self.member(acc)['dept_id']
            if self.s.one("select 1 from members where dept_id = ? and account_id <> ? and role <> 'pending'", (dept, acc)):
                raise ApiError('LAST_HEAD')  # the department would have nobody to run it
            self.drop_dept(dept)
        for table in ('logins', 'docs', 'scans', 'seats', 'members'):
            self.s.run('delete from %s where account_id = ?' % table, (acc,))
        self.s.run('delete from accounts where id = ?', (acc,))
        self.used.pop(acc, None)
        return {'ok': True}

    def fn_pull(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        since = int(p.get('p_since') or 0)
        rows = self.s.all('select key, data, rev, deleted from docs where account_id = ? and rev > ? order by rev limit 500', (acc, since))
        docs = [{'key': r['key'], 'data': json.loads(r['data']), 'rev': r['rev'], 'deleted': bool(r['deleted'])} for r in rows]
        return {'docs': docs, 'rev': rows[-1]['rev'] if rows else since, 'more': len(rows) >= 500, 'now': now_ms()}

    def fn_push(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        docs = p.get('p_docs')
        if not isinstance(docs, list) or len(docs) > 200:
            raise ApiError('BAD_INPUT')
        out = []
        if acc not in self.used:
            self.used[acc] = self.s.one('select coalesce(sum(length(data)), 0) n from docs where account_id = ?', (acc,))['n']
        used = self.used[acc]
        self.s.run('begin immediate')
        try:
            for d in docs:
                key = d.get('key') if isinstance(d, dict) else None
                data = d.get('data') if isinstance(d, dict) else None
                text = json.dumps(data, ensure_ascii=False, separators=(',', ':')) if isinstance(data, dict) else None
                if not isinstance(key, str) or not KEY_RE.match(key) or text is None or len(text.encode('utf-8')) > 262144:
                    out.append({'key': key, 'error': 'BAD_INPUT'})
                    continue
                base = int(d.get('base') or 0)
                cur = self.s.one('select data, rev, deleted from docs where account_id = ? and key = ?', (acc, key))
                if (cur is None and base == 0) or (cur is not None and cur['rev'] == base):
                    more = len(text) - (len(cur['data']) if cur else 0)
                    if self.public and more > 0 and used + more > 32 << 20 and not d.get('deleted'):
                        out.append({'key': key, 'error': 'STORAGE'})  # many years of lectures fit: this is not a teacher's use
                        continue
                    used += more
                    rev = self.s.next_rev()
                    self.s.run('insert into docs (account_id, key, data, rev, deleted, updated_at) values (?,?,?,?,?,?) '
                               'on conflict(account_id, key) do update set data = excluded.data, rev = excluded.rev, deleted = excluded.deleted, updated_at = excluded.updated_at',
                               (acc, key, text, rev, 1 if d.get('deleted') else 0, now_ms()))
                    out.append({'key': key, 'ok': True, 'rev': rev})
                else:
                    out.append({'key': key, 'conflict': True, 'rev': cur['rev'] if cur else 0,
                                'data': json.loads(cur['data']) if cur else None, 'deleted': bool(cur['deleted']) if cur else False})
            self.s.run('commit')
        except Exception:
            self.s.run('rollback')
            raise
        self.used[acc] = used
        return {'results': out, 'now': now_ms()}

    def fn_submit(self, p, ctx):
        code, sid, kind, body, device = p.get('p_code'), p.get('p_sid'), p.get('p_kind'), p.get('p_body'), p.get('p_device')
        if not (isinstance(code, str) and CODE_RE.match(code) and isinstance(sid, str) and SID_RE.match(sid) and kind in ('scan', 'claim')
                and isinstance(device, str) and DEVICE_RE.match(device) and isinstance(body, dict)):
            raise ApiError('BAD_REQUEST')
        body = {k: v for k, v in body.items() if k not in ('ch', 'ip', 'host', 'auth')}
        if len(json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode('utf-8')) > 4000:
            raise ApiError('BAD_REQUEST')
        a = self.s.one('select * from accounts where code = ?', (code,))
        if not a:
            raise ApiError('UNKNOWN')
        if 'v' in body:
            device = sha(device)  # the secret id of the phone is not kept
        else:
            self.limit(('old:' + a['id'], 3000, 3600000))
        t = now_ms()
        if self.s.one('select count(*) n from scans where account_id = ? and device = ? and received_at > ?', (a['id'], device, t - 60000))['n'] >= 20:
            raise ApiError('RATE')
        if self.s.one('select count(*) n from scans where account_id = ? and result is null', (a['id'],))['n'] >= 3000:
            raise ApiError('FULL')
        if 'v' in body:
            # the scan carries the account that is open on the phone, written here: the phone cannot choose it,
            # and the teacher sees only a hash of the phone's id
            seat = next((r for r in self.s.all('select * from seats where phone = ? and account_id = ? and closed_at is null', (device, a['id']))
                         if self.student(r)), None)
            if not seat:
                state = self.phone_state(device)
                if not state['ok']:
                    raise ApiError('LOGIN_REQUIRED', wait=state['wait'])
                # signed in with the code another teacher gave: this teacher's list has its own
                listed = any(e['acc'] == a['id'] for e in self.roster().get(exam_key(state['exam']), []))
                raise ApiError('NEED_CODE' if listed else 'NOT_LISTED', teacher=a['display_name'], subject=a['subject'])
            auth = {'ex': seat['ex'], 'code': seat['code'], 'at': seat['since'], 'free': seat['free_at']}
            body.update(dev=device, auth={k: v for k, v in auth.items() if v is not None})
        text = json.dumps(body, ensure_ascii=False, separators=(',', ':'))
        receipt = secrets.token_hex(8)
        cur = self.s.run('insert into scans (account_id, sid, kind, body, device, ip, receipt, received_at) values (?,?,?,?,?,?,?,?)',
                         (a['id'], sid, kind, text, device, None if self.public else ctx.get('ip'), receipt, t))
        return {'id': cur.lastrowid, 'receipt': receipt, 'now': now_ms()}

    def fn_result(self, p, ctx):
        try:
            sid = int(p.get('p_id'))
        except Exception:
            raise ApiError('NOT_FOUND')
        row = self.s.one('select result from scans where id = ? and receipt = ?', (sid, str(p.get('p_receipt') or '')))
        if not row:
            raise ApiError('NOT_FOUND')
        if row['result'] is None:
            return {'done': False, 'now': now_ms()}
        return {'done': True, 'result': json.loads(row['result']), 'now': now_ms()}

    def fn_inbox(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        if self.s.tidied < now_ms() - 21600000:
            self.s.tidy()
        limit = max(1, min(500, int(p.get('p_limit') or 200)))
        skip = p.get('p_skip') or []
        skip = {int(x) for x in skip[:2000] if isinstance(x, int) and not isinstance(x, bool)} if isinstance(skip, list) else set()
        rows = self.s.all('select id, sid, kind, body, ip, received_at from scans where account_id = ? and result is null order by id limit ?', (acc, limit + len(skip)))
        rows = [r for r in rows if r['id'] not in skip][:limit]
        items = [{'id': r['id'], 'sid': r['sid'], 'kind': r['kind'], 'body': json.loads(r['body']), 'ch': 'web' if self.public else 'lan', 'ip': r['ip'], 'receivedAt': r['received_at']} for r in rows]
        return {'items': items, 'now': now_ms()}

    def fn_resolve(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        results = p.get('p_results')
        if not isinstance(results, list):
            raise ApiError('BAD_INPUT')
        n = 0
        t = now_ms()
        for r in results:
            if not isinstance(r, dict) or not isinstance(r.get('result'), dict):
                continue
            cur = self.s.run('update scans set result = ?, result_at = ? where account_id = ? and id = ? and result is null',
                             (json.dumps(r['result'], ensure_ascii=False), t, acc, int(r.get('id') or 0)))
            n += cur.rowcount
        return {'n': n}

    # -- students' accounts (the same rules as "students' accounts" in supabase/hadir.sql)
    def roster(self):
        """Students of every teacher on this server by exam number: {exam: [entry]}. Rebuilt when the documents change."""
        row = self.s.one("select (select v from meta where k = 'rev') rev, (select count(*) from docs) n")
        stamp = (row['rev'], row['n'])
        if self._roster[0] != stamp:
            exams = {}
            for r in self.s.all("select account_id, data from docs where key like 'stu:%' and deleted = 0"):
                d = json.loads(r['data'])
                ex = exam_key(d.get('studentNo'))
                if ex:
                    exams.setdefault(ex, []).append({'acc': r['account_id'], 'name': d.get('name'), 'exam': d.get('studentNo'), 'code': exam_key(d.get('code'))})
            self._roster = (stamp, exams)
        return self._roster[1]

    def student(self, seat):
        """The student of the teacher's list a seat belongs to; None once the code was replaced or the student removed."""
        return next((e for e in self.roster().get(seat['ex'], []) if e['acc'] == seat['account_id'] and e['code'] == seat['code']), None)

    def phone_state(self, phone):
        """{ok, name, exam, since} when a student is signed in on the phone, or {ok: False, wait}: the seconds left until
        somebody can sign in on it."""
        t, wait = now_ms(), 0
        for r in self.s.all('select * from seats where phone = ? and (closed_at is null or closed_at > ?) order by closed_at is not null, since desc, account_id',
                            (phone, t - self.wait_ms)):
            e = self.student(r)
            if e and r['closed_at'] is None:
                return {'ok': True, 'name': e['name'], 'exam': e['exam'], 'since': r['since']}
            if e:
                wait = max(wait, r['closed_at'] + self.wait_ms - t)
        return {'ok': False, 'wait': math.ceil(wait / 1000)}

    def phone_id(self, p):
        dev = p.get('p_dev')
        if not isinstance(dev, str) or not DEVICE_RE.match(dev):
            raise ApiError('BAD_INPUT')
        return sha(dev)

    def fn_student_login(self, p, ctx):
        """A student signs in with the exam number and the personal code of a teacher's list (hadir_student_login in hadir.sql)."""
        ex, code = exam_key(str(p.get('p_exam') or '')[:80]), exam_key(str(p.get('p_code') or '')[:80])
        phone = self.phone_id(p)
        ip, host, lim, t = ctx.get('ip') or '-', ctx.get('host'), self.limits, now_ms()
        if not ex or len(ex) > 40 or not code:
            raise ApiError('BAD_INPUT')
        listed = self.roster().get(ex, [])
        if p.get('p_teacher') is not None:
            a = self.s.one('select id from accounts where code = ?', (str(p['p_teacher']),))
            if not a:
                raise ApiError('UNKNOWN')
            listed = [e for e in listed if e['acc'] == a['id']]
        if lim.full('bad:' + ip, 200) or lim.full('ex:' + ex, 10) or not lim.hit('ip:' + ip, 3000, 600000):
            raise ApiError('RATE')
        state = self.phone_state(phone)
        if state.get('wait'):
            raise ApiError('PHONE_WAIT', wait=state['wait'])
        lists = sorted({e['acc'] for e in listed if e['code'] == code})
        if not lists:
            if listed and not any(e['code'] for e in listed):
                raise ApiError('NO_CODE')  # the teacher has not made the codes yet
            lim.hit('bad:' + ip, 10 ** 9, 600000)
            if listed:
                lim.hit('ex:' + ex, 10 ** 9, 900000)
            raise ApiError('BAD_CODE' if listed else 'NO_EXAM')
        # another student is signed in on this phone (two students of one teacher can have the same number, never the same code)
        for r in self.s.all('select * from seats where phone = ? and closed_at is null', (phone,)):
            if (r['ex'] != ex or (r['account_id'] in lists and r['code'] != code)) and self.student(r):
                raise ApiError('PHONE_OTHER', name=state.get('name') or self.student(r)['name'])
        error, wait = None, 0
        for acc in lists:
            r = self.s.one('select * from seats where account_id = ? and ex = ? and code = ?', (acc, ex, code))
            if not r:
                continue
            if r['closed_at'] is not None:
                if r['closed_at'] > t - self.wait_ms:
                    error, wait = 'ACCOUNT_WAIT', max(wait, r['closed_at'] + self.wait_ms - t)
            # the browser keeps a separate id for each address of this PC: an account opened through another address
            # (the PC joined another network) is not on another phone
            elif r['phone'] != phone and r['host'] == host:
                at = r['next_at']
                if r['next_phone'] != phone or at < t - 86400000:
                    # the first time this phone asks: everything the student has open on the other phone moves together
                    at = t + self.wait_ms
                    self.s.run('update seats set next_phone = ?, next_at = ? where phone = ? and ex = ? and closed_at is null', (phone, at, r['phone'], ex))
                if at > t:
                    error, wait = error or 'ACCOUNT_OPEN', max(wait, at - t)
        if error:
            raise ApiError(error, wait=math.ceil(wait / 1000))
        # until when this phone, or this account, had to wait: the teacher decides about codes scanned before that
        free = None
        for r in self.s.all('select * from seats where phone = ? or (ex = ? and code = ?)', (phone, ex, code)):
            if (r['phone'] == phone or r['account_id'] in lists) and self.student(r):
                end = r['closed_at'] + self.wait_ms if r['closed_at'] is not None else r['free_at'] if r['phone'] == phone else r['next_at']
                free = max(free or 0, end or 0) or None
        for acc in lists:
            self.s.run('insert into seats (account_id, ex, code, phone, host, since, free_at) values (?,?,?,?,?,?,?) on conflict(account_id, ex, code) do update set '
                       'since = case when phone = excluded.phone and closed_at is null then since else excluded.since end, phone = excluded.phone, '
                       'host = excluded.host, closed_at = null, next_phone = null, next_at = null, free_at = excluded.free_at', (acc, ex, code, phone, host, t, free))
            for r in self.s.all('select * from seats where account_id = ? and ex = ?', (acc, ex)):
                if not self.student(r):  # what is left of a code that was replaced
                    self.s.run('delete from seats where account_id = ? and ex = ? and code = ?', (acc, ex, r['code']))
        return dict(self.phone_state(phone), now=now_ms())

    def fn_student_state(self, p, ctx):
        return dict(self.phone_state(self.phone_id(p)), now=now_ms())

    def fn_student_logout(self, p, ctx):
        phone = self.phone_id(p)
        self.s.run('update seats set closed_at = ?, next_phone = null, next_at = null where phone = ? and closed_at is null', (now_ms(), phone))
        return dict(self.phone_state(phone), now=now_ms())

    def rules(self, account_id):
        """The absence rules in the settings of a teacher, in the form of version 3 or the two percentages before it."""
        r = self.s.one("select data from docs where account_id = ? and key = 'acct' and deleted = 0", (account_id,))
        settings = (json.loads(r['data']).get('settings') if r else None) or {}
        return {k: settings[k] for k in ('absence', 'warnPercent', 'failPercent') if settings.get(k) is not None}

    def fn_student_report(self, p, ctx):
        """The attendance of the student who is signed in on the phone, in every subject (hadir_student_report in hadir.sql)."""
        phone = self.phone_id(p)
        state = self.phone_state(phone)
        if not state['ok']:
            return dict(state, now=now_ms())
        if not self.limits.hit('report:' + phone, 60, 600000):
            raise ApiError('RATE')
        items = []
        for seat in self.s.all('select * from seats where phone = ? and closed_at is null order by since, account_id limit 40', (phone,)):
            try:
                items += self.seat_report(seat)
            except (AttributeError, KeyError, TypeError, ValueError):
                pass  # a document of this teacher is broken: the other subjects are still shown
        return dict(state, items=items, now=now_ms())

    def seat_report(self, seat):
        acc, items = seat['account_id'], []
        a, m, by_section = self.get_account(acc), self.member(acc), {}
        dept = json.loads(self.s.one('select info from depts where id = ?', (m['dept_id'],))['info']).get('rules') if m and m['role'] != 'pending' else None
        for r in self.s.all("select data from docs where account_id = ? and key like 'ses:%' and deleted = 0", (acc,)):
            ses = json.loads(r['data'])
            if ses.get('status') == 'closed':
                by_section.setdefault(ses.get('sectionId'), []).append(ses)
        for r in self.s.all("select data from docs where account_id = ? and key like 'stu:%' and deleted = 0", (acc,)):
            st = json.loads(r['data'])
            if exam_key(st.get('studentNo')) != seat['ex'] or exam_key(st.get('code')) != seat['code']:
                continue
            row = self.s.one('select data from docs where account_id = ? and key = ? and deleted = 0', (acc, 'sec:%s' % st.get('sectionId')))
            if not row:
                continue
            sec = json.loads(row['data'])
            marks = []
            for ses in by_section.get(st.get('sectionId'), []):
                status = ((ses.get('records') or {}).get(st.get('id')) or {}).get('status') or 'absent'
                # a student added after a lecture is not absent from it, unless the teacher marked something; one from paper counts for the list it was entered with
                if status != 'absent' or (st.get('createdAt') or 0) <= (ses.get('enteredAt') or ses.get('endedAt') or ses['startedAt']):
                    marks.append({'at': ses['startedAt'], 'sid': ses.get('id'), 'status': status})
            marks.sort(key=lambda x: -x['at'])
            item = {k: sum(1 for x in marks if x['status'] == k) for k in ('present', 'late', 'excused', 'pending', 'absent')}
            item.update(held=len(marks), last=marks[:40], id=st.get('id'), acct=a['code'], subject=a['subject'], teacher=a['display_name'], section=sec.get('name'),
                        shift=sec.get('shift'), stage=sec.get('stage'), settings=self.rules(acc), dept=dept, planned=sec.get('planned'))
            items.append(item)
        return items

    # -- departments (the same rules as "departments" in supabase/hadir.sql)
    def member(self, account_id):
        return self.s.one('select * from members where account_id = ?', (account_id,))

    def only_head(self, account_id):
        m = self.member(account_id)
        return bool(m and m['role'] == 'head'
                    and not self.s.one("select 1 from members where dept_id = ? and role = 'head' and account_id <> ?", (m['dept_id'], account_id)))

    def headed(self, account_id):
        m = self.member(account_id)
        if not m or m['role'] != 'head':
            raise ApiError('NOT_HEAD')
        return m['dept_id']

    def drop_dept(self, dept_id):
        for table, col in (('lists', 'dept_id'), ('members', 'dept_id'), ('depts', 'id')):
            self.s.run('delete from %s where %s = ?' % (table, col), (dept_id,))

    def dept_code(self):
        while True:
            c = rand(8, KEY_CHARS)
            if not self.s.one('select 1 from depts where code = ?', (c,)):
                return c

    def check_dept(self, info):
        text = json.dumps(info, ensure_ascii=False, separators=(',', ':')) if isinstance(info, dict) else ''
        if not text or len(text.encode('utf-8')) > 200000 or not 2 <= len(str(info.get('department') or '').strip()) <= 90:
            raise ApiError('BAD_DEPT')
        return text

    def dept_json(self, account_id, have=None):
        """The department as a member sees it; "info" is left out for a page that already has the one of that time."""
        me = self.member(account_id)
        if not me:
            return None
        d = self.s.one('select * from depts where id = ?', (me['dept_id'],))
        info = json.loads(d['info'])
        out = {'id': d['id'], 'role': me['role'], 'joinedAt': me['joined_at']}
        if me['role'] == 'pending':
            return dict(out, info={k: info[k] for k in ('department', 'college') if info.get(k) is not None})
        rows = self.s.all('select m.*, a.display_name, a.subject, a.username from members m join accounts a on a.id = m.account_id where m.dept_id = ? order by m.joined_at, m.rowid', (d['id'],))
        out.update(at=d['updated_at'], lists=self.s.one('select coalesce(max(rev), 0) n from lists where dept_id = ?', (d['id'],))['n'],
                   heads=[r['display_name'] for r in rows if r['role'] == 'head'])
        if have != d['updated_at']:
            out['info'] = info
        if me['role'] == 'head':
            out.update(code=d['code'], members=[{'id': r['account_id'], 'name': r['display_name'], 'subject': r['subject'], 'username': r['username'],
                                                 'role': r['role'], 'joinedAt': r['joined_at']} for r in rows])
        return out

    def fn_dept(self, p, ctx):
        return {'dept': self.dept_json(self.auth(p.get('p_token')), p.get('p_at')), 'now': now_ms()}

    def fn_dept_create(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        text = self.check_dept(p.get('p_info'))
        if self.member(acc):
            raise ApiError('IN_DEPT')
        if not self.limits.hit('dept:' + acc, 10, 86400000):
            raise ApiError('RATE')
        dept, t = str(uuid.uuid4()), now_ms()
        self.s.run('insert into depts (id, code, info, created_at, updated_at) values (?,?,?,?,?)', (dept, self.dept_code(), text, t, t))
        self.s.run("insert into members (account_id, dept_id, role, joined_at) values (?,?,'head',?)", (acc, dept, t))
        return {'dept': self.dept_json(acc), 'now': now_ms()}

    def fn_dept_join(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        if not self.limits.hit('join:' + acc, 10, 600000):
            raise ApiError('RATE')
        self.limit(('join:' + ctx['ip'], 60, 600000))
        if self.member(acc):
            raise ApiError('IN_DEPT')
        d = self.s.one('select id from depts where code = ?', (norm_key(p.get('p_code')),))
        if not d:
            raise ApiError('BAD_JOIN')
        if self.s.one('select count(*) n from members where dept_id = ?', (d['id'],))['n'] >= 400:
            raise ApiError('FULL')
        self.s.run("insert into members (account_id, dept_id, role, joined_at) values (?,?,'pending',?)", (acc, d['id'], now_ms()))
        return {'dept': self.dept_json(acc), 'now': now_ms()}

    def fn_dept_save(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        dept = self.headed(acc)
        self.s.run('update depts set info = ?, updated_at = max(updated_at + 1, ?) where id = ?', (self.check_dept(p.get('p_info')), now_ms(), dept))
        return {'dept': self.dept_json(acc), 'now': now_ms()}

    def fn_dept_code(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        self.s.run('update depts set code = ? where id = ?', (self.dept_code(), self.headed(acc)))
        return {'dept': self.dept_json(acc), 'now': now_ms()}

    def fn_dept_member(self, p, ctx):
        """Accept (teacher), promote (head) or remove (none) a member; everybody can remove themselves."""
        acc, who, role = self.auth(p.get('p_token')), p.get('p_account'), p.get('p_role')
        if role not in ('head', 'teacher', 'none') or not isinstance(who, str):
            raise ApiError('BAD_INPUT')
        m, me = self.member(who), self.member(acc)
        if not m:
            raise ApiError('NOT_FOUND')
        if not (me and me['role'] == 'head' and me['dept_id'] == m['dept_id']) and not (acc == who and role == 'none'):
            raise ApiError('NOT_HEAD')
        if role != 'head' and self.only_head(who):
            raise ApiError('LAST_HEAD')
        if role == 'none':
            self.s.run('delete from members where account_id = ?', (who,))
        else:
            self.s.run('update members set role = ? where account_id = ?', (role, who))
        return {'dept': self.dept_json(acc), 'now': now_ms()}

    def fn_dept_delete(self, p, ctx):
        acc = self.auth(p.get('p_token'))
        dept = self.headed(acc)
        self.retyped(self.get_account(acc), p.get('p_password'))
        self.drop_dept(dept)
        return {'ok': True}

    def fn_dept_pull(self, p, ctx):
        """What a head reads of the accepted teachers; the secret of the QR codes, the students' codes and the phones' ids stay with the teacher."""
        acc = self.auth(p.get('p_token'))
        dept = self.headed(acc)
        since = p.get('p_since') or {}
        if not isinstance(since, dict):
            raise ApiError('BAD_INPUT')
        docs = []
        for m in self.s.all("select account_id from members where dept_id = ? and role <> 'pending' order by account_id", (dept,)):
            who, room = m['account_id'], 500 - len(docs)
            if room <= 0:
                break
            rev = since.get(who)
            rev = rev if isinstance(rev, int) and not isinstance(rev, bool) and rev > 0 else 0
            for r in self.s.all('select key, data, rev, deleted from docs where account_id = ? and rev > ? order by rev limit ?', (who, rev, room)):
                d = json.loads(r['data'])
                if not r['deleted']:
                    if r['key'].startswith('ses:'):
                        records = d.get('records') if isinstance(d.get('records'), dict) else {}
                        d = {k: v for k, v in d.items() if k != 'secret'}
                        d['records'] = {k: {'status': v.get('status') if isinstance(v, dict) else None} for k, v in records.items()}
                    elif r['key'].startswith('stu:'):
                        d = {k: v for k, v in d.items() if k not in ('code', 'cu', 'notes')}
                    elif r['key'] == 'acct':
                        d = {'profile': d.get('profile'), 'settings': self.rules(who)}
                docs.append({'acc': who, 'key': r['key'], 'rev': r['rev'], 'deleted': bool(r['deleted']), 'data': d})
        out = {'docs': docs, 'more': len(docs) >= 500, 'now': now_ms()}
        if not out['more']:
            out['dept'] = self.dept_json(acc, p.get('p_at'))
        return out

    def fn_dept_lists(self, p, ctx):
        m = self.member(self.auth(p.get('p_token')))
        if not m or m['role'] == 'pending':
            raise ApiError('NO_DEPT')
        rows = self.s.all('select key, data, rev, deleted from lists where dept_id = ? and rev > ? order by rev limit 200', (m['dept_id'], int(p.get('p_since') or 0)))
        docs = [{'key': r['key'], 'data': json.loads(r['data']), 'rev': r['rev'], 'deleted': bool(r['deleted'])} for r in rows]
        return {'docs': docs, 'more': len(docs) >= 200, 'now': now_ms()}

    def fn_dept_list_save(self, p, ctx):
        dept = self.headed(self.auth(p.get('p_token')))
        docs = p.get('p_docs')
        if not isinstance(docs, list) or len(docs) > 50:
            raise ApiError('BAD_INPUT')
        rows = []
        for d in docs:
            key, data = (d.get('key'), d.get('data')) if isinstance(d, dict) else (None, None)
            text = json.dumps(data, ensure_ascii=False, separators=(',', ':')) if isinstance(data, dict) else ''
            if not isinstance(key, str) or not LIST_RE.match(key) or not text or len(text.encode('utf-8')) > 262144:
                raise ApiError('BAD_INPUT')
            rows.append((key, text, 1 if d.get('deleted') else 0))
        for key, text, deleted in rows:
            self.s.run('insert into lists (dept_id, key, data, rev, deleted, updated_at) values (?,?,?,?,?,?) on conflict(dept_id, key) do update set '
                       'data = excluded.data, rev = excluded.rev, deleted = excluded.deleted, updated_at = excluded.updated_at',
                       (dept, key, text, self.s.next_rev(), deleted, now_ms()))
        return {'n': len(rows), 'lists': self.s.one('select coalesce(max(rev), 0) n from lists where dept_id = ?', (dept,))['n'], 'now': now_ms()}

    def call(self, name, params, ctx):
        fn = getattr(self, 'fn_' + name, None) if re.match(r'^[a-z_]{2,30}$', name or '') else None
        if fn is None:
            raise ApiError('NOT_FOUND')
        if not isinstance(params, dict):
            raise ApiError('BAD_INPUT')
        with self.s.lock:
            return fn(params, ctx)


# ---------------------------------------------------------------- HTTP
TYPES = {'.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
         '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
         '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8'}
ZIPPED = {'.js', '.mjs', '.css', '.html', '.json', '.webmanifest', '.svg'}
PRIVATE_RE = re.compile(r'^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)')


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 512  # a whole hall scans within a few seconds, and Windows refuses what does not fit here


class Handler(BaseHTTPRequestHandler):
    server_version = 'Hadir/' + VERSION
    protocol_version = 'HTTP/1.1'
    timeout = 40  # seconds: a phone that went away does not hold its thread
    wbufsize = -1  # an answer leaves in one piece: in two, the phone waits 40 ms for the second
    disable_nagle_algorithm = True
    packed = {}  # files of the site as they are sent: path -> (etag, bytes, compressed)

    def log_message(self, fmt, *args):
        if self.server.verbose:
            sys.stderr.write('[%s] %s\n' % (self.address_string(), fmt % args))

    def client_ip(self):
        ip = self.client_address[0]
        ip = ip[7:] if ip.startswith('::ffff:') else ip
        if self.server.api.public and PRIVATE_RE.match(ip):
            # the web server in front of this one writes the address it saw at the end of the list
            ip = (self.headers.get('X-Forwarded-For') or ip).split(',')[-1].strip()[:64] or ip
        return ip

    def own_address(self):
        """The address of this PC the phone connected to. It is part of the page's address, so the browser keeps a separate
        storage (and phone id) for each one: it changes when the PC joins another network."""
        if self.server.api.public:
            return 'public'
        ip = self.connection.getsockname()[0]
        return '%s:%d' % (ip[7:] if ip.startswith('::ffff:') else ip, self.server.server_port)

    def is_local(self):
        return self.client_ip() in ('127.0.0.1', '::1')

    def send(self, code, body, ctype, extra=None):
        data = body if isinstance(body, bytes) else body.encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('X-Frame-Options', 'DENY')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    def send_json(self, obj, code=200):
        self.send(code, json.dumps(obj, ensure_ascii=False), 'application/json; charset=utf-8', {'Cache-Control': 'no-store'})

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if not path.isprintable():
            return self.send(404, 'not found', TYPES['.txt'])
        if path == '/api/info':
            if self.server.api.public:
                return self.send_json({'app': 'hadir', 'version': VERSION, 'now': now_ms()})
            return self.send_json({'app': 'hadir', 'version': VERSION, 'port': self.server.server_port, 'ips': lan_addresses(), 'now': now_ms(), 'local': self.is_local()})
        if path == '/config.js':
            return self.serve_config()
        if path == '/version.js':
            return self.send(200, "self.HADIR_BUILD = '%s';\n" % self.server.build, TYPES['.js'], {'Cache-Control': 'no-cache'})
        return self.serve_file(path)

    def do_POST(self):
        # Read the whole body first: anything left unread would corrupt the next request on this connection.
        try:
            length = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            length = -1
        if length < 0 or length > 4 * 1024 * 1024:
            self.close_connection = True
            return self.send_json({'error': 'TOO_LARGE'}, 413)
        raw = self.rfile.read(length) if length else b''
        path = urlsplit(self.path).path
        m = re.match(r'^/api/rpc/([a-z_]+)$', path)
        if not m:
            return self.send_json({'error': 'NOT_FOUND'}, 404)
        name = m.group(1)
        if name not in PUBLIC_FUNCS and not (self.server.allow_remote_teacher or self.is_local()):
            return self.send_json({'error': 'LOCAL_ONLY'}, 403)
        try:
            params = json.loads(raw.decode('utf-8') or '{}')
            return self.send_json(self.server.api.call(name, params, {'ip': self.client_ip(), 'host': self.own_address()}))
        except ApiError as e:
            out = {'error': e.code}
            out.update(e.extra)
            return self.send_json(out)
        except (ValueError, TypeError, OverflowError):
            return self.send_json({'error': 'BAD_INPUT'})
        except Exception as e:  # keep serving the class even if one request fails
            sys.stderr.write('خطأ: %r\n' % (e,))
            return self.send_json({'error': 'INTERNAL'}, 500)

    def serve_config(self):
        base = ''
        f = os.path.join(self.server.site, 'config.js')
        if os.path.isfile(f):
            with open(f, 'r', encoding='utf-8') as fh:
                base = fh.read()
        if self.server.api.public:
            base, extra = '', 'self.HADIR_CONFIG = { server: true };\n'
        else:
            extra = '\nself.HADIR_CONFIG = Object.assign(self.HADIR_CONFIG || {}, { local: %s });\n' % json.dumps(
                {'port': self.server.server_port, 'version': VERSION})
        self.send(200, base + extra, TYPES['.js'], {'Cache-Control': 'no-cache'})

    def serve_file(self, path):
        site = self.server.site
        rel = os.path.normpath(path.lstrip('/')).replace('\\', '/')
        if rel.startswith('..') or rel.startswith('/'):
            return self.send(404, 'not found', TYPES['.txt'])
        full = os.path.join(site, rel) if rel != '.' else site
        if os.path.isdir(full):
            if not path.endswith('/'):
                return self.send(301, '', TYPES['.txt'], {'Location': path + '/'})
            full = os.path.join(full, 'index.html')
        if not os.path.realpath(full).startswith(os.path.realpath(site)) or not os.path.isfile(full):
            return self.send(404, 'الصفحة غير موجودة', TYPES['.txt'])
        ext = os.path.splitext(full)[1].lower()
        ctype = TYPES.get(ext) or mimetypes.guess_type(full)[0] or 'application/octet-stream'
        cache = 'public, max-age=86400' if ext in ('.woff2', '.png', '.ico') else 'no-cache'
        st = os.stat(full)
        etag = '"%x-%x"' % (st.st_mtime_ns, st.st_size)
        extra = {'Cache-Control': cache, 'ETag': etag}
        if self.headers.get('If-None-Match') == etag:
            return self.send(304, b'', ctype, extra)
        hit = self.packed.get(full)
        if not hit or hit[0] != etag:
            with open(full, 'rb') as fh:
                data = fh.read()
            hit = self.packed[full] = (etag, data, gzip.compress(data, 6) if ext in ZIPPED and len(data) > 1000 else None)
        data = hit[1]
        if hit[2]:
            extra['Vary'] = 'Accept-Encoding'
            if 'gzip' in (self.headers.get('Accept-Encoding') or ''):
                data = hit[2]
                extra['Content-Encoding'] = 'gzip'
        self.send(200, data, ctype, extra)


def find_site(arg):
    for c in ([arg] if arg else []) + [os.path.join(HERE, 'site'), os.path.join(HERE, '..', 'site')]:
        if c and os.path.isfile(os.path.join(c, 'index.html')):
            return os.path.abspath(c)
    return None


def site_build(site):
    """Phones and laptops keep a copy of the pages: another number here, after any change in the files, brings them the new ones."""
    h = hashlib.sha256()
    for folder, inside, files in os.walk(site):
        inside.sort()
        for f in sorted(files):
            full = os.path.join(folder, f)
            with open(full, 'rb') as fh:
                h.update(os.path.relpath(full, site).replace('\\', '/').encode('utf-8') + b'\0' + hashlib.sha256(fh.read()).digest())
    return '%s-%s' % (VERSION, h.hexdigest()[:8])


def backup(path, to):
    """A complete copy, also while the server is working: the .db file alone misses what is still in its -wal file."""
    if not os.path.isfile(path):
        print('لا توجد بيانات في: %s' % os.path.abspath(path))
        return 4
    os.makedirs(os.path.dirname(os.path.abspath(to)), exist_ok=True)
    part = to + '.part'
    if os.path.exists(part):
        os.remove(part)
    src, dst = sqlite3.connect(path), sqlite3.connect(part)
    src.backup(dst)
    n = dst.execute("select (select count(*) from accounts), (select count(*) from docs where key like 'ses:%' and deleted = 0)").fetchone()
    dst.close()
    src.close()
    os.replace(part, to)
    print('حُفظت النسخة في %s (الحسابات: %d، المحاضرات: %d)' % (os.path.abspath(to), n[0], n[1]))
    return 0


def manage(path, args):
    """For the administration of a university's server, also while it is working."""
    if not os.path.isfile(path):
        print('لا توجد بيانات في: %s' % os.path.abspath(path))
        return 4
    s = Store(path)
    if args.accounts:
        rows = s.all('''select a.*, m.role, d.info, (select max(last_used) from logins where account_id = a.id) used,
                          (select count(*) from docs where account_id = a.id and key like 'ses:%' and deleted = 0) n
                        from accounts a left join members m on m.account_id = a.id left join depts d on d.id = m.dept_id order by a.created_at''')
        day = lambda ms: time.strftime('%Y-%m-%d', time.localtime(ms / 1000)) if ms else '-'
        for r in rows:
            dept = json.loads(r['info']).get('department') if r['info'] else '-'
            print('%s | %s | %s | %s%s | أُنشئ %s | آخر استعمال %s | %d محاضرة' % (
                r['username'], r['display_name'], r['subject'], dept, {'head': ' (رئيس)', 'pending': ' (بانتظار القبول)'}.get(r['role'], ''), day(r['created_at']), day(r['used']), r['n']))
        print('عدد الحسابات: %d' % len(rows))
    elif args.new_key is not None:
        key = new_recovery()
        done = s.run('update accounts set rec = ?, updated_at = ? where username = ?', (hash_secret(norm_key(key)), now_ms(), args.new_key.strip().lower())).rowcount
        if not done:
            print('لا يوجد حساب بهذا الاسم')
            return 5
        print('مفتاح الاسترداد الجديد: %s\nيفتح الأستاذ «نسيت كلمة المرور؟» ويكتبه مع كلمة مرور جديدة.' % key)
    elif not exam_key(args.registration):
        s.run("delete from meta where k = 'registration'")
        print('التسجيل مفتوح للجميع')
    elif len(exam_key(args.registration)) < 6:
        print('اختر كلمة من 6 أحرف على الأقل')
        return 5
    else:
        s.run("insert into meta (k, v) values ('registration', ?) on conflict(k) do update set v = excluded.v", (args.registration.strip(),))
        print('لا يُنشأ حساب جديد إلا بهذه الكلمة: %s' % args.registration.strip())
    s.db.close()
    return 0


def main():
    ap = argparse.ArgumentParser(description='حاضر - الخادم المحلي')
    ap.add_argument('--port', type=int, default=7676)
    ap.add_argument('--host', default=None)
    ap.add_argument('--site', default=None)
    ap.add_argument('--data', default=os.path.join(HERE, 'data'))
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--allow-remote-teacher', action='store_true')
    ap.add_argument('--public', action='store_true')
    ap.add_argument('--backup', metavar='FILE')
    ap.add_argument('--accounts', action='store_true')
    ap.add_argument('--registration', metavar='WORD')
    ap.add_argument('--new-key', metavar='USERNAME')
    ap.add_argument('--wait-minutes', type=float, default=15, help=argparse.SUPPRESS)  # for the tests: the pages tell students 15
    ap.add_argument('--verbose', action='store_true')
    args = ap.parse_args()

    if args.backup:
        return backup(os.path.join(args.data, 'hadir.db'), args.backup)
    if args.accounts or args.registration is not None or args.new_key is not None:
        return manage(os.path.join(args.data, 'hadir.db'), args)
    site = find_site(args.site)
    if not site:
        print('لم يتم العثور على مجلد الموقع (site). ضع server.py بجانب مجلد site ثم أعد التشغيل.')
        return 2
    try:
        # the university's web server (HTTPS) is on the same machine: nobody reaches this port around it
        httpd = Server((args.host or ('127.0.0.1' if args.public else '0.0.0.0'), args.port), Handler)
    except OSError:
        print('المنفذ %d مستخدم من برنامج آخر (ربما الخادم يعمل مسبقاً في نافذة أخرى).' % args.port)
        print('أغلق النافذة الأخرى أو شغّل:  py server.py --port 7777')
        return 3
    httpd.api = Api(Store(os.path.join(args.data, 'hadir.db')), int(max(args.wait_minutes, 0) * 60000), args.public)
    httpd.site = site
    httpd.build = site_build(site)
    httpd.verbose = args.verbose
    httpd.allow_remote_teacher = args.allow_remote_teacher or args.public

    if args.public:
        print('حاضر - خادم الجامعة يعمل على %s:%d (الإصدار %s)' % (httpd.server_address[0], args.port, VERSION))
        print('يفتحه المستخدمون من عنوان خادم الويب الذي أمامه (HTTPS). البيانات محفوظة في: %s' % os.path.abspath(args.data))
        sys.stdout.flush()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
        return 0

    ips = lan_addresses()
    print('=' * 60)
    print('  حاضر - الخادم المحلي يعمل (الإصدار %s)' % VERSION)
    print('=' * 60)
    print('  صفحة الأستاذ على هذا الحاسوب:  http://localhost:%d' % args.port)
    if ips:
        print('  عنوان الحاسوب في الشبكة:       http://%s:%d' % (ips[0], args.port))
        for ip in ips[1:]:
            print('  عنوان بديل:                     http://%s:%d' % (ip, args.port))
    else:
        print('  تنبيه: الحاسوب غير متصل بأي شبكة. اتصل بواي فاي أو شغّل نقطة اتصال.')
    print('  البيانات محفوظة في: %s' % os.path.abspath(args.data))
    print('  لا تغلق هذه النافذة أثناء أخذ الحضور. للإيقاف: Ctrl+C')
    print('=' * 60)
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open('http://localhost:%d/' % args.port)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nتم إيقاف الخادم.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
