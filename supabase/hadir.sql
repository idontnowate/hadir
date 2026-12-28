-- =====================================================================
--  حاضر — قاعدة بيانات نظام تسجيل الحضور على Supabase
--  الصق هذا الملف كاملاً في: Supabase ← SQL Editor ← New query ← Run
--  يمكن تشغيله أكثر من مرة بأمان (للتحديث أيضاً)، ولا يمس أي جداول أخرى في المشروع.
--
--  الأمان: كل الجداول مغلقة (RLS بدون سياسات وبدون صلاحيات للمفتاح العام)،
--  والوصول يتم فقط عبر الدوال أدناه التي تتحقق من رمز الدخول لكل أستاذ.
--  ضع في الموقع المفتاح العام فقط (Publishable أو anon)، ولا تضع مفتاح secret أو service_role أبداً.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- tables
create table if not exists public.hadir_accounts (
  id            uuid primary key default gen_random_uuid(),
  username      text not null unique,
  display_name  text not null default '',
  subject       text not null default '',
  code          text not null unique,          -- رمز عام قصير يظهر داخل رمز QR ليصل مسح الطالب لهذا الأستاذ
  pw_hash       text not null,
  rec_hash      text not null,
  failed        int not null default 0,         -- used by version 2
  locked_until  timestamptz,                    -- used by version 2
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.hadir_logins (
  token_hash  text primary key,
  account_id  uuid not null references public.hadir_accounts(id) on delete cascade,
  created_at  timestamptz not null default now(),
  last_used   timestamptz not null default now()
);
create index if not exists hadir_logins_account on public.hadir_logins(account_id);

create sequence if not exists public.hadir_rev_seq;

create table if not exists public.hadir_docs (
  account_id  uuid not null references public.hadir_accounts(id) on delete cascade,
  key         text not null,
  data        jsonb not null,
  rev         bigint not null,
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (account_id, key)
);
create index if not exists hadir_docs_rev on public.hadir_docs(account_id, rev);

create table if not exists public.hadir_scans (
  id           bigint generated always as identity primary key,
  account_id   uuid not null references public.hadir_accounts(id) on delete cascade,
  sid          text not null,
  kind         text not null,
  body         jsonb not null,
  device       text not null,
  receipt      text not null,
  received_at  timestamptz not null default clock_timestamp(),
  result       jsonb,
  result_at    timestamptz
);
create index if not exists hadir_scans_open on public.hadir_scans(account_id, id) where result is null;
create index if not exists hadir_scans_device on public.hadir_scans(account_id, device, received_at);
create index if not exists hadir_scans_received on public.hadir_scans(received_at);

-- students' accounts that are open on a phone (or were signed out of a moment ago), see "students' accounts" below
create table if not exists public.hadir_seats (
  account_id  uuid not null references public.hadir_accounts(id) on delete cascade,  -- the teacher
  ex          text not null,          -- exam number and personal code of the student (hadir__exam_key)
  code        text not null,
  phone       text not null,          -- hash of the secret id of the phone
  since       timestamptz not null,   -- signed in on this phone
  closed_at   timestamptz,            -- signed out
  next_phone  text,                   -- another phone that asked for the account
  next_at     timestamptz,            -- and when it can have it
  free_at     timestamptz,            -- when the waiting before this sign-in ended: the teacher decides about earlier scans
  primary key (account_id, ex, code)
);
create index if not exists hadir_seats_phone on public.hadir_seats(phone);

-- departments: teachers join with the code of the department and a head accepts them. The heads read the attendance of
-- the teachers they accepted; the official lists of the department are for the accepted teachers only.
create table if not exists public.hadir_depts (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,                  -- رمز الانضمام
  info        jsonb not null default '{}'::jsonb,    -- names, logo and absence rules
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create table if not exists public.hadir_members (
  account_id  uuid primary key references public.hadir_accounts(id) on delete cascade,
  dept_id     uuid not null references public.hadir_depts(id) on delete cascade,
  role        text not null default 'pending' check (role in ('head', 'teacher', 'pending')),
  joined_at   timestamptz not null default now()
);
create index if not exists hadir_members_dept on public.hadir_members(dept_id);
create table if not exists public.hadir_lists (
  dept_id     uuid not null references public.hadir_depts(id) on delete cascade,
  key         text not null,                         -- grp:<id>, one official list (stage, shift, section)
  data        jsonb not null,
  rev         bigint not null,
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (dept_id, key)
);

create table if not exists public.hadir_rate (
  bucket        text primary key,
  hits          int not null,
  window_start  timestamptz not null
);

-- what the administration decides (see "for the administration" at the end)
create table if not exists public.hadir_config (
  k  text primary key,
  v  text not null
);

alter table public.hadir_accounts enable row level security;
alter table public.hadir_logins   enable row level security;
alter table public.hadir_docs     enable row level security;
alter table public.hadir_scans    enable row level security;
alter table public.hadir_seats    enable row level security;
alter table public.hadir_rate     enable row level security;
alter table public.hadir_depts    enable row level security;
alter table public.hadir_members  enable row level security;
alter table public.hadir_lists    enable row level security;
alter table public.hadir_config   enable row level security;
revoke all on table public.hadir_accounts, public.hadir_logins, public.hadir_docs, public.hadir_scans, public.hadir_seats, public.hadir_rate,
  public.hadir_depts, public.hadir_members, public.hadir_lists, public.hadir_config from public, anon, authenticated;
revoke all on sequence public.hadir_rev_seq from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers (not callable from the website)
create or replace function public.hadir__ms(t timestamptz default clock_timestamp()) returns bigint
language sql stable as $$ select (extract(epoch from t) * 1000)::bigint $$;

create or replace function public.hadir__rand(n int, chars text) returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare
  b bytea := gen_random_bytes(n);
  s text := '';
begin
  for i in 0 .. n - 1 loop
    s := s || substr(chars, 1 + (get_byte(b, i) % length(chars)), 1);
  end loop;
  return s;
end $$;

create or replace function public.hadir__sha(t text) returns text
language sql immutable set search_path = public, extensions, pg_temp as $$ select encode(digest(t, 'sha256'), 'hex') $$;

create or replace function public.hadir__norm_key(k text) returns text
language sql immutable as $$ select upper(regexp_replace(coalesce(k, ''), '[^A-Za-z0-9]', '', 'g')) $$;

create or replace function public.hadir__new_recovery() returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare r text := hadir__rand(12, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
begin
  return substr(r, 1, 4) || '-' || substr(r, 5, 4) || '-' || substr(r, 9, 4);
end $$;

create or replace function public.hadir__client_ip() returns text
language plpgsql stable as $$
declare h json;
begin
  begin
    h := current_setting('request.headers', true)::json;
  exception when others then
    return 'unknown';
  end;
  return left(coalesce(nullif(btrim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''), h ->> 'x-real-ip', 'unknown'), 64);
end $$;

-- true while the bucket has room; counts one hit
create or replace function public.hadir__hit(p_bucket text, p_max int, p_window interval) returns boolean
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare n int;
begin
  insert into hadir_rate as r (bucket, hits, window_start) values (p_bucket, 1, now())
  on conflict (bucket) do update set
    hits = case when r.window_start < now() - p_window then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - p_window then now() else r.window_start end
  returning hits into n;
  return n <= p_max;
end $$;

-- true when the bucket is already full; counts nothing
create or replace function public.hadir__full(p_bucket text, p_max int, p_window interval) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from hadir_rate where bucket = p_bucket and window_start >= now() - p_window and hits >= p_max)
$$;

-- exam numbers (and personal codes) and phone numbers in the form they are compared in
-- (the same rules as examKey / phoneKey in site/js/core/arabic.js and local/server.py)
create or replace function public.hadir__exam_key(t text) returns text
language sql immutable as $$
  select lower(regexp_replace(
    translate(coalesce(t, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
    '[[:space:]\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f\u2066-\u2069\u3000\u061c\ufeff_./\\-]', '', 'g'))
$$;

create or replace function public.hadir__phone_key(t text) returns text
language sql immutable as $$
  select case when length(d) >= 7 then right(d, 10) else '' end
  from (select regexp_replace(translate(coalesce(t, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g') as d) x
$$;

-- students by exam number, for the sign-in of the student page
create index if not exists hadir_docs_exam on public.hadir_docs (public.hadir__exam_key(data ->> 'studentNo'))
  where key like 'stu:%' and not deleted;

-- ---------------------------------------------------------------- students' accounts
-- A student signs in with the exam number and the personal code from the teacher's list (data.code), so an account is
-- (teacher, exam number, code). It is open on one phone at a time. After signing out nobody can open it, on any phone,
-- and nobody can sign in on that phone, for hadir__wait(); an account that is open on another phone moves after the same
-- time. A seat counts only while its code is in the teacher's list: a new code ends the sign-in and the waiting at once.
create or replace function public.hadir__wait() returns interval
language sql immutable as $$ select interval '15 minutes' $$;

-- the student of the teacher's list with this exam number and code (both in the form they are compared in)
create or replace function public.hadir__student(p_account uuid, p_ex text, p_code text) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select data from hadir_docs
  where account_id = p_account and key like 'stu:%' and not deleted
    and hadir__exam_key(data ->> 'studentNo') = p_ex and hadir__exam_key(data ->> 'code') = p_code
  limit 1
$$;

-- {ok: true, name, exam, since} when a student is signed in on the phone, or {ok: false, wait}: the seconds left until
-- somebody can sign in on it
create or replace function public.hadir__phone_state(p_phone text) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  s hadir_seats;
  d jsonb;
  v_wait numeric := 0;
begin
  for s in select * from hadir_seats where phone = p_phone and (closed_at is null or closed_at > now() - hadir__wait())
           order by closed_at nulls first, since desc, account_id loop
    d := hadir__student(s.account_id, s.ex, s.code);
    continue when d is null;
    if s.closed_at is null then
      return jsonb_build_object('ok', true, 'name', d ->> 'name', 'exam', d ->> 'studentNo', 'since', hadir__ms(s.since));
    end if;
    v_wait := greatest(v_wait, extract(epoch from s.closed_at + hadir__wait() - now()));
  end loop;
  return jsonb_build_object('ok', false, 'wait', ceil(v_wait));
end $$;

-- the phone lock of version 2.2
drop function if exists public.hadir__phone_state(text, text, text);
drop function if exists public.hadir__released(text, text, text, numeric);
drop function if exists public.hadir__binds(uuid);
drop function if exists public.hadir__num(jsonb);
drop index if exists public.hadir_docs_device;

create or replace function public.hadir__account_json(a public.hadir_accounts) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', a.id, 'username', a.username, 'displayName', a.display_name, 'subject', a.subject, 'code', a.code, 'createdAt', hadir__ms(a.created_at))
$$;

create or replace function public.hadir__new_token(p_account uuid) returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare t text := encode(gen_random_bytes(32), 'hex');
begin
  insert into hadir_logins (token_hash, account_id) values (hadir__sha(t), p_account);
  delete from hadir_logins where account_id = p_account and last_used < now() - interval '120 days';
  return t;
end $$;

create or replace function public.hadir__auth(p_token text) returns uuid
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid;
  v_last timestamptz;
  v_hash text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  v_hash := hadir__sha(p_token);
  select account_id, last_used into v_id, v_last from hadir_logins where token_hash = v_hash;
  if v_id is null then return null; end if;
  if v_last < now() - interval '120 days' then
    delete from hadir_logins where token_hash = v_hash;
    return null;
  end if;
  if v_last < now() - interval '1 hour' then
    update hadir_logins set last_used = now() where token_hash = v_hash;
  end if;
  return v_id;
end $$;

-- (the same rule as easy_password in local/server.py)
create or replace function public.hadir__check_password(p text) returns text
language sql immutable as $$
  select case when p is null or length(p) < 6 then 'WEAK_PASSWORD' when length(p) > 200 then 'BAD_INPUT'
    when k ~ '^(.)\1*$' or position(k in '01234567890123456789') > 0 or position(k in '98765432109876543210') > 0
      or k in ('123123', '112233', '121212', '123321', '102030', '100200', 'abc123', '123abc', 'a123456', '123456a', 'abcdef', 'abcd1234', 'qwerty', 'qwerty123',
               'password', 'password1', 'passw0rd', 'admin1', 'admin123', 'iraq123', 'iloveyou') then 'WEAK_PASSWORD' else null end
  from (select lower(translate(p, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')) as k) x
$$;

-- One more try to open an account, counted before the password is checked, so that many at the same moment count too.
-- Eight wrong ones from one address close the account for that address, for ten minutes: a student who knows the name
-- cannot shut the teacher out from elsewhere. Sixty from everywhere close it for everybody. Null, or the seconds to wait.
create or replace function public.hadir__attempt(p_account uuid) returns int
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare v_here text := 'pw:' || p_account || ':' || hadir__client_ip();
begin
  if hadir__hit(v_here, 8, interval '10 minutes') and hadir__hit('pw:' || p_account, 60, interval '10 minutes') then return null; end if;
  return (select ceil(extract(epoch from max(window_start) + interval '10 minutes' - now())) from hadir_rate
          where (bucket = v_here and hits > 8) or (bucket = 'pw:' || p_account and hits > 60));
end $$;

-- the password typed again before an important change: null when it is right
create or replace function public.hadir__retyped(p_account uuid, p_password text) returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
begin
  if not hadir__hit('again:' || p_account, 20, interval '10 minutes') then return 'RATE'; end if;
  return (select case when pw_hash = crypt(coalesce(p_password, ''), pw_hash) then null else 'BAD_PASSWORD' end from hadir_accounts where id = p_account);
end $$;

-- ---------------------------------------------------------------- public API (called from the website)
create or replace function public.hadir_time() returns jsonb
language sql volatile security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object('now', hadir__ms(), 'app', 'hadir', 'schema', 4, 'invite', exists (select 1 from hadir_config where k = 'registration'))
$$;

drop function if exists public.hadir_register(text, text, text, text, uuid, text);
create or replace function public.hadir_register(
  p_username text, p_password text, p_display_name text, p_subject text,
  p_id uuid default null, p_code text default null, p_invite text default null
) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_user text := lower(btrim(coalesce(p_username, '')));
  v_name text := btrim(regexp_replace(coalesce(p_display_name, ''), '\s+', ' ', 'g'));
  v_subject text := btrim(regexp_replace(coalesce(p_subject, ''), '\s+', ' ', 'g'));
  v_code text;
  v_key text := hadir__new_recovery();
  v_ip text := hadir__client_ip();
  v_err text;
  a hadir_accounts;
begin
  if v_user !~ '^[a-z0-9_.\-\u0621-\u064a\u0660-\u0669]{3,32}$' then return jsonb_build_object('error', 'BAD_USERNAME'); end if;
  v_err := case when lower(p_password) = v_user then 'WEAK_PASSWORD' else hadir__check_password(p_password) end;
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if length(v_name) < 2 or length(v_name) > 80 then return jsonb_build_object('error', 'BAD_NAME'); end if;
  if length(v_subject) < 1 or length(v_subject) > 80 then return jsonb_build_object('error', 'BAD_SUBJECT'); end if;
  if (v_ip <> 'unknown' and not hadir__hit('reg:' || v_ip, 100, interval '1 hour')) or not hadir__hit('reg:all', 1000, interval '1 hour') then
    return jsonb_build_object('error', 'RATE');
  end if;
  if exists (select 1 from hadir_config where k = 'registration' and hadir__exam_key(v) <> hadir__exam_key(p_invite)) then
    return jsonb_build_object('error', 'INVITE');
  end if;
  if exists (select 1 from hadir_accounts where username = v_user) then return jsonb_build_object('error', 'USERNAME_TAKEN'); end if;
  if p_id is not null and exists (select 1 from hadir_accounts where id = p_id) then return jsonb_build_object('error', 'EXISTS'); end if;
  if p_code ~ '^[A-Za-z0-9]{8}$' and not exists (select 1 from hadir_accounts where code = p_code) then
    v_code := p_code;
  else
    loop
      v_code := hadir__rand(8, 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789');
      exit when not exists (select 1 from hadir_accounts where code = v_code);
    end loop;
  end if;
  insert into hadir_accounts (id, username, display_name, subject, code, pw_hash, rec_hash)
  values (coalesce(p_id, gen_random_uuid()), v_user, v_name, v_subject, v_code,
          crypt(p_password, gen_salt('bf', 10)), crypt(hadir__norm_key(v_key), gen_salt('bf', 10)))
  returning * into a;
  return jsonb_build_object('token', hadir__new_token(a.id), 'account', hadir__account_json(a), 'recoveryKey', v_key, 'now', hadir__ms());
exception when unique_violation then
  return jsonb_build_object('error', 'USERNAME_TAKEN');
end $$;

create or replace function public.hadir_login(p_username text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_user text := lower(btrim(coalesce(p_username, '')));
  v_wait int;
  a hadir_accounts;
begin
  if hadir__client_ip() <> 'unknown' and not hadir__hit('login:' || hadir__client_ip(), 300, interval '10 minutes') then return jsonb_build_object('error', 'RATE'); end if;
  select * into a from hadir_accounts where username = v_user;
  if a.id is null then
    perform crypt(coalesce(p_password, ''), gen_salt('bf', 10)); -- same delay whether the user exists or not
    return jsonb_build_object('error', 'BAD_LOGIN');
  end if;
  v_wait := hadir__attempt(a.id);
  if v_wait is not null then return jsonb_build_object('error', 'LOCKED', 'retryAfter', v_wait); end if;
  if a.pw_hash <> crypt(coalesce(p_password, ''), a.pw_hash) then return jsonb_build_object('error', 'BAD_LOGIN'); end if;
  delete from hadir_rate where bucket = 'pw:' || a.id || ':' || hadir__client_ip();
  return jsonb_build_object('token', hadir__new_token(a.id), 'account', hadir__account_json(a), 'now', hadir__ms());
end $$;

create or replace function public.hadir_recover(p_username text, p_recovery_key text, p_new_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_user text := lower(btrim(coalesce(p_username, '')));
  v_err text := hadir__check_password(p_new_password);
  v_wait int;
  a hadir_accounts;
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if hadir__client_ip() <> 'unknown' and not hadir__hit('login:' || hadir__client_ip(), 300, interval '10 minutes') then return jsonb_build_object('error', 'RATE'); end if;
  select * into a from hadir_accounts where username = v_user;
  if a.id is null then
    perform crypt('x', gen_salt('bf', 10));
    return jsonb_build_object('error', 'BAD_RECOVERY');
  end if;
  v_wait := hadir__attempt(a.id);
  if v_wait is not null then return jsonb_build_object('error', 'LOCKED', 'retryAfter', v_wait); end if;
  if a.rec_hash <> crypt(hadir__norm_key(p_recovery_key), a.rec_hash) then return jsonb_build_object('error', 'BAD_RECOVERY'); end if;
  update hadir_accounts set pw_hash = crypt(p_new_password, gen_salt('bf', 10)), updated_at = now() where id = a.id;
  delete from hadir_logins where account_id = a.id;
  delete from hadir_rate where bucket = 'pw:' || a.id || ':' || hadir__client_ip();
  return jsonb_build_object('token', hadir__new_token(a.id), 'account', hadir__account_json(a), 'now', hadir__ms());
end $$;

create or replace function public.hadir_logout(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
begin
  if p_token ~ '^[0-9a-f]{64}$' then delete from hadir_logins where token_hash = hadir__sha(p_token); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.hadir_me(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare a hadir_accounts;
begin
  select * into a from hadir_accounts where id = hadir__auth(p_token);
  if a.id is null then return jsonb_build_object('error', 'AUTH'); end if;
  return jsonb_build_object('account', hadir__account_json(a), 'now', hadir__ms());
end $$;

create or replace function public.hadir_update_profile(p_token text, p_display_name text, p_subject text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_display_name, ''), '\s+', ' ', 'g'));
  v_subject text := btrim(regexp_replace(coalesce(p_subject, ''), '\s+', ' ', 'g'));
  a hadir_accounts;
begin
  if length(v_name) < 2 or length(v_name) > 80 then return jsonb_build_object('error', 'BAD_NAME'); end if;
  if length(v_subject) < 1 or length(v_subject) > 80 then return jsonb_build_object('error', 'BAD_SUBJECT'); end if;
  update hadir_accounts set display_name = v_name, subject = v_subject, updated_at = now()
  where id = hadir__auth(p_token) returning * into a;
  if a.id is null then return jsonb_build_object('error', 'AUTH'); end if;
  return jsonb_build_object('account', hadir__account_json(a));
end $$;

create or replace function public.hadir_change_password(p_token text, p_old text, p_new text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_err text := hadir__check_password(p_new);
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  v_err := coalesce(v_err, hadir__retyped(v_id, p_old));
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  update hadir_accounts set pw_hash = crypt(p_new, gen_salt('bf', 10)), updated_at = now() where id = v_id;
  delete from hadir_logins where account_id = v_id and token_hash <> hadir__sha(p_token);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.hadir_new_recovery(p_token text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_key text := hadir__new_recovery();
  v_err text;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  v_err := hadir__retyped(v_id, p_password);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  update hadir_accounts set rec_hash = crypt(hadir__norm_key(v_key), gen_salt('bf', 10)), updated_at = now() where id = v_id;
  return jsonb_build_object('recoveryKey', v_key);
end $$;

create or replace function public.hadir_delete_account(p_token text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_err text;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  v_err := hadir__retyped(v_id, p_password);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if hadir__only_head(v_id) then
    if exists (select 1 from hadir_members m where m.dept_id = hadir__dept_of(v_id) and m.account_id <> v_id and m.role <> 'pending') then
      return jsonb_build_object('error', 'LAST_HEAD');  -- the department would have nobody to run it
    end if;
    delete from hadir_depts where id = hadir__dept_of(v_id);
  end if;
  delete from hadir_accounts where id = v_id;
  return jsonb_build_object('ok', true);
end $$;

-- documents changed since a revision
create or replace function public.hadir_pull(p_token text, p_since bigint default 0) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_docs jsonb;
  v_n int;
  v_max bigint;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('key', d.key, 'data', d.data, 'rev', d.rev, 'deleted', d.deleted) order by d.rev), '[]'::jsonb),
         count(*), max(d.rev)
    into v_docs, v_n, v_max
  from (select * from hadir_docs where account_id = v_id and rev > coalesce(p_since, 0) order by rev limit 500) d;
  return jsonb_build_object('docs', v_docs, 'rev', coalesce(v_max, p_since, 0), 'more', v_n >= 500, 'now', hadir__ms());
end $$;

-- save documents; a document changed elsewhere since `base` comes back as a conflict to merge.
-- An account keeps up to 32 MB (many years of lectures): above it only what does not grow is saved, and what is deleted.
create or replace function public.hadir_push(p_token text, p_docs jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_out jsonb := '[]'::jsonb;
  d jsonb;
  cur hadir_docs;
  v_key text;
  v_base bigint;
  v_rev bigint;
  v_used bigint;
  v_more bigint;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if jsonb_typeof(p_docs) <> 'array' or jsonb_array_length(p_docs) > 200 then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  perform 1 from hadir_accounts where id = v_id for update; -- one writer at a time per teacher
  for d in select * from jsonb_array_elements(p_docs) loop
    v_key := d ->> 'key';
    v_base := coalesce((d ->> 'base')::bigint, 0);
    if v_key is null or v_key !~ '^(acct|(sec|stu|ses):[A-Za-z0-9_-]{4,40})$' or coalesce(jsonb_typeof(d -> 'data'), '') <> 'object'
       or octet_length((d -> 'data')::text) > 262144 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'error', 'BAD_INPUT'));
      continue;
    end if;
    select * into cur from hadir_docs where account_id = v_id and key = v_key;
    if (cur.key is null and v_base = 0) or (cur.key is not null and cur.rev = v_base) then
      v_more := pg_column_size(d -> 'data') - coalesce(pg_column_size(cur.data), 0);
      if v_more > 0 and not coalesce((d ->> 'deleted')::boolean, false) then
        v_used := coalesce(v_used, (select sum(pg_column_size(data)) from hadir_docs where account_id = v_id), 0) + v_more;
        if v_used > 33554432 then
          v_used := v_used - v_more;
          v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'error', 'STORAGE'));
          continue;
        end if;
      end if;
      v_rev := nextval('hadir_rev_seq');
      insert into hadir_docs (account_id, key, data, rev, deleted, updated_at)
      values (v_id, v_key, d -> 'data', v_rev, coalesce((d ->> 'deleted')::boolean, false), now())
      on conflict (account_id, key) do update set data = excluded.data, rev = excluded.rev, deleted = excluded.deleted, updated_at = now();
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'ok', true, 'rev', v_rev));
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'conflict', true, 'rev', coalesce(cur.rev, 0), 'data', cur.data, 'deleted', coalesce(cur.deleted, false)));
    end if;
  end loop;
  return jsonb_build_object('results', v_out, 'now', hadir__ms());
end $$;

-- A student's phone (p_device: its secret id) sends a scan; the teacher's browser decides. The scan carries the account
-- that is open on the phone (auth), written here: whatever the phone says about it is dropped, and only a hash of the
-- phone's id is kept. Pages from before the personal codes send no version (v); the teacher's page answers them.
create or replace function public.hadir_submit(p_code text, p_sid text, p_kind text, p_body jsonb, p_device text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  a hadir_accounts;
  s hadir_seats;
  v_id bigint;
  v_receipt text := encode(gen_random_bytes(8), 'hex');
  v_body jsonb;
  v_phone text := p_device;
  v_state jsonb;
begin
  if (p_code ~ '^[A-Za-z0-9]{8}$' and p_sid ~ '^[A-Za-z0-9]{6,16}$' and p_kind in ('scan', 'claim')
     and p_device ~ '^[A-Za-z0-9_-]{8,64}$' and jsonb_typeof(p_body) = 'object' and octet_length(p_body::text) <= 4000) is not true then
    return jsonb_build_object('error', 'BAD_REQUEST');
  end if;
  select * into a from hadir_accounts where code = p_code;
  if a.id is null then return jsonb_build_object('error', 'UNKNOWN'); end if;
  if p_body ? 'v' then v_phone := hadir__sha(p_device); end if;
  if (select count(*) from hadir_scans where account_id = a.id and device = v_phone and received_at > now() - interval '1 minute') >= 20 then
    return jsonb_build_object('error', 'RATE');
  end if;
  if (select count(*) from hadir_scans where account_id = a.id and result is null) >= 3000 then
    return jsonb_build_object('error', 'FULL');
  end if;
  v_body := p_body - 'ch' - 'ip' - 'host' - 'auth';
  if not v_body ? 'v' and not hadir__hit('old:' || a.id, 3000, interval '1 hour') then return jsonb_build_object('error', 'RATE'); end if;
  if v_body ? 'v' then
    select * into s from hadir_seats
    where phone = v_phone and account_id = a.id and closed_at is null and hadir__student(account_id, ex, code) is not null
    limit 1;
    if s.phone is null then
      v_state := hadir__phone_state(v_phone);
      if not (v_state ->> 'ok')::boolean then
        return jsonb_build_object('error', 'LOGIN_REQUIRED', 'wait', v_state -> 'wait');
      end if;
      -- signed in with the code another teacher gave: this teacher's list has its own
      return jsonb_build_object('error', case when exists (
          select 1 from hadir_docs where account_id = a.id and key like 'stu:%' and not deleted
            and hadir__exam_key(data ->> 'studentNo') = hadir__exam_key(v_state ->> 'exam')
        ) then 'NEED_CODE' else 'NOT_LISTED' end, 'teacher', a.display_name, 'subject', a.subject);
    end if;
    v_body := v_body || jsonb_build_object('dev', v_phone, 'auth', jsonb_strip_nulls(jsonb_build_object(
      'ex', s.ex, 'code', s.code, 'at', hadir__ms(s.since), 'free', hadir__ms(s.free_at))));
  end if;
  insert into hadir_scans (account_id, sid, kind, body, device, receipt)
  values (a.id, p_sid, p_kind, v_body, v_phone, v_receipt)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'receipt', v_receipt, 'now', hadir__ms());
end $$;

create or replace function public.hadir_result(p_id bigint, p_receipt text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare s hadir_scans;
begin
  select * into s from hadir_scans where id = p_id and receipt = coalesce(p_receipt, '');
  if s.id is null then return jsonb_build_object('error', 'NOT_FOUND'); end if;
  if s.result is null then return jsonb_build_object('done', false, 'now', hadir__ms()); end if;
  return jsonb_build_object('done', true, 'result', s.result, 'now', hadir__ms());
end $$;

-- scans waiting for the teacher's decision
drop function if exists public.hadir_inbox(text, int);
create or replace function public.hadir_inbox(p_token text, p_limit int default 200, p_skip bigint[] default null) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_items jsonb;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if random() < 0.02 then
    delete from hadir_scans where received_at < now() - interval '45 days' or (result is not null and result_at < now() - interval '3 days');
    delete from hadir_rate where window_start < now() - interval '1 day';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'sid', s.sid, 'kind', s.kind, 'body', s.body, 'ch', 'web', 'receivedAt', hadir__ms(s.received_at)) order by s.id), '[]'::jsonb)
    into v_items
  from (select * from hadir_scans where account_id = v_id and result is null
          and (p_skip is null or not (id = any(p_skip[1:2000])))  -- scans the teacher's page set aside for now
        order by id limit least(greatest(coalesce(p_limit, 200), 1), 500)) s;
  return jsonb_build_object('items', v_items, 'now', hadir__ms());
end $$;

create or replace function public.hadir_resolve(p_token text, p_results jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  r jsonb;
  v_n int := 0;
  v_c int;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if jsonb_typeof(p_results) <> 'array' then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  for r in select * from jsonb_array_elements(p_results) loop
    update hadir_scans set result = r -> 'result', result_at = now()
    where account_id = v_id and id = (r ->> 'id')::bigint and result is null and jsonb_typeof(r -> 'result') = 'object';
    get diagnostics v_c = row_count;
    v_n := v_n + v_c;
  end loop;
  return jsonb_build_object('n', v_n);
end $$;

-- pages from before the personal codes sign in with the exam number and the phone number of the list: it shows the name
-- and catches typing mistakes, and opens nothing. A student who has a code is not found this way any more.
create or replace function public.hadir__login_by_phone(p_exam text, p_phone text) returns jsonb
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare
  v_ex text := hadir__exam_key(left(coalesce(p_exam, ''), 80));
  v_ph text := hadir__phone_key(left(coalesce(p_phone, ''), 40));
  v_ip text := hadir__client_ip();
  v_found boolean := false;
  v_coded boolean := false;
  v_hit jsonb;
  v_open jsonb;
  d jsonb;
begin
  if v_ex = '' or length(v_ex) > 40 then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  if hadir__full('slogin-bad:' || v_ip, 60, interval '10 minutes')
     or not hadir__hit('slogin:' || v_ip, 3000, interval '10 minutes')
     or not hadir__hit('slogin-exam:' || v_ex, 15, interval '10 minutes')
     or not hadir__hit('slogin:all', 30000, interval '1 hour') then
    return jsonb_build_object('error', 'RATE');
  end if;
  for d in
    select data from hadir_docs
    where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = v_ex
    order by updated_at desc
    limit 200
  loop
    if hadir__exam_key(d ->> 'code') <> '' then v_coded := true; continue; end if;
    v_found := true;
    if v_ph <> '' and hadir__phone_key(d ->> 'phone') = v_ph then v_hit := d; exit; end if;
    if v_open is null and hadir__phone_key(d ->> 'phone') = '' then v_open := d; end if;
  end loop;
  if v_hit is null and v_open is null then
    if v_coded and not v_found then return jsonb_build_object('error', 'OLD_PAGE'); end if;
    perform hadir__hit('slogin-bad:' || v_ip, 1000000, interval '10 minutes');
    return jsonb_build_object('error', case when v_found then 'BAD_PHONE' else 'NO_EXAM' end);
  end if;
  d := coalesce(v_hit, v_open);
  return jsonb_build_object('ok', true, 'name', d ->> 'name', 'exam', d ->> 'studentNo', 'phoneListed', v_hit is not null, 'now', hadir__ms());
end $$;

-- A student signs in on a phone (p_dev: its secret id) with the exam number and the personal code of a teacher's list, and
-- opens the account with every teacher whose list has this number and code. p_teacher (the code inside the QR code) asks
-- one teacher only: a student has a code from each teacher, unless the deanship's list came with the codes.
-- PHONE_WAIT / ACCOUNT_WAIT {wait}: signed out less than hadir__wait() ago. PHONE_OTHER {name}: another student is signed in.
-- ACCOUNT_OPEN {wait}: open on another phone; it can move to this one after `wait` seconds (within a day).
drop function if exists public.hadir_student_login(text, text);
drop function if exists public.hadir_student_login(text, text, text);
create or replace function public.hadir_student_login(p_exam text, p_phone text default null, p_dev text default null,
                                                      p_code text default null, p_teacher text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_ex text := hadir__exam_key(left(coalesce(p_exam, ''), 80));
  v_code text := hadir__exam_key(left(coalesce(p_code, ''), 80));
  v_ip text := hadir__client_ip();
  v_phone text;
  v_teacher uuid;
  v_lists uuid[];
  v_listed int;
  v_coded int;
  v_wait numeric;
  v_free timestamptz;
  v_error text;
  d jsonb;
  s hadir_seats;
begin
  if p_code is null then return hadir__login_by_phone(p_exam, p_phone); end if;
  if v_ex = '' or length(v_ex) > 40 or v_code = '' or coalesce(p_dev, '') !~ '^[A-Za-z0-9_-]{8,64}$' then
    return jsonb_build_object('error', 'BAD_INPUT');
  end if;
  if p_teacher is not null then
    select id into v_teacher from hadir_accounts where code = p_teacher;
    if v_teacher is null then return jsonb_build_object('error', 'UNKNOWN'); end if;
  end if;
  -- a whole class can share one address (the college network, or the phone company's), so the address limits are wide.
  -- What stops guessing is the limit on wrong codes for one exam number.
  if hadir__full('code-bad:' || v_ip, 200, interval '10 minutes') or hadir__full('code-ex:' || v_ex, 10, interval '15 minutes')
     or not hadir__hit('slogin:' || v_ip, 3000, interval '10 minutes') or not hadir__hit('slogin:all', 30000, interval '1 hour') then
    return jsonb_build_object('error', 'RATE');
  end if;
  v_phone := hadir__sha(p_dev);
  perform pg_advisory_xact_lock(hashtextextended('hadir-phone:' || v_phone, 0));  -- one change at a time per phone and per student
  perform pg_advisory_xact_lock(hashtextextended('hadir-student:' || v_ex, 0));
  v_wait := (hadir__phone_state(v_phone) ->> 'wait')::numeric;
  if v_wait > 0 then return jsonb_build_object('error', 'PHONE_WAIT', 'wait', v_wait); end if;

  select count(*), count(*) filter (where hadir__exam_key(data ->> 'code') <> ''),
         array_agg(distinct account_id) filter (where hadir__exam_key(data ->> 'code') = v_code)
    into v_listed, v_coded, v_lists
  from hadir_docs
  where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = v_ex
    and (v_teacher is null or account_id = v_teacher);
  if v_lists is null then
    if v_listed > 0 and v_coded = 0 then return jsonb_build_object('error', 'NO_CODE'); end if;  -- the teacher has not made the codes yet
    perform hadir__hit('code-bad:' || v_ip, 1000000, interval '10 minutes');
    if v_listed > 0 then perform hadir__hit('code-ex:' || v_ex, 1000000, interval '15 minutes'); end if;
    return jsonb_build_object('error', case when v_listed > 0 then 'BAD_CODE' else 'NO_EXAM' end);
  end if;

  -- another student is signed in on this phone (two students of one teacher can have the same number, never the same code)
  for s in select * from hadir_seats where phone = v_phone and closed_at is null
             and (ex <> v_ex or (account_id = any(v_lists) and code <> v_code)) loop
    d := hadir__student(s.account_id, s.ex, s.code);
    if d is not null then return jsonb_build_object('error', 'PHONE_OTHER', 'name', coalesce(hadir__phone_state(v_phone) ->> 'name', d ->> 'name')); end if;
  end loop;

  v_wait := 0;
  for s in select * from hadir_seats where account_id = any(v_lists) and ex = v_ex and code = v_code for update loop
    if s.closed_at is not null then
      if s.closed_at > now() - hadir__wait() then
        v_error := 'ACCOUNT_WAIT';
        v_wait := greatest(v_wait, extract(epoch from s.closed_at + hadir__wait() - now()));
      end if;
    elsif s.phone <> v_phone then
      if s.next_phone is distinct from v_phone or s.next_at < now() - interval '1 day' then
        -- the first time this phone asks: everything the student has open on the other phone moves together
        s.next_at := now() + hadir__wait();
        update hadir_seats set next_phone = v_phone, next_at = s.next_at where phone = s.phone and ex = v_ex and closed_at is null;
      end if;
      if s.next_at > now() then
        v_error := coalesce(v_error, 'ACCOUNT_OPEN');
        v_wait := greatest(v_wait, extract(epoch from s.next_at - now()));
      end if;
    end if;
  end loop;
  if v_error is not null then return jsonb_build_object('error', v_error, 'wait', ceil(v_wait)); end if;

  -- until when this phone, or this account, had to wait
  select max(case when closed_at is not null then closed_at + hadir__wait() when phone = v_phone then free_at else next_at end) into v_free
  from hadir_seats
  where (phone = v_phone or (account_id = any(v_lists) and ex = v_ex and code = v_code)) and hadir__student(account_id, ex, code) is not null;

  insert into hadir_seats as t (account_id, ex, code, phone, since, free_at)
  select id, v_ex, v_code, v_phone, now(), v_free from unnest(v_lists) as id
  on conflict (account_id, ex, code) do update set
    since = case when t.phone = v_phone and t.closed_at is null then t.since else now() end,
    phone = v_phone, closed_at = null, next_phone = null, next_at = null, free_at = v_free;
  -- what is left of codes that were replaced
  delete from hadir_seats t where t.account_id = any(v_lists) and t.ex = v_ex and hadir__student(t.account_id, t.ex, t.code) is null;
  return hadir__phone_state(v_phone) || jsonb_build_object('now', hadir__ms());
end $$;

-- who is signed in on this phone, or how long it has to wait
create or replace function public.hadir_student_state(p_dev text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
begin
  if coalesce(p_dev, '') !~ '^[A-Za-z0-9_-]{8,64}$' then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  return hadir__phone_state(hadir__sha(p_dev)) || jsonb_build_object('now', hadir__ms());
end $$;

create or replace function public.hadir_student_logout(p_dev text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_phone text;
  v_ex text;
begin
  if coalesce(p_dev, '') !~ '^[A-Za-z0-9_-]{8,64}$' then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  v_phone := hadir__sha(p_dev);
  perform pg_advisory_xact_lock(hashtextextended('hadir-phone:' || v_phone, 0));
  select ex into v_ex from hadir_seats where phone = v_phone and closed_at is null limit 1;
  if v_ex is not null then
    perform pg_advisory_xact_lock(hashtextextended('hadir-student:' || v_ex, 0));
    update hadir_seats set closed_at = now(), next_phone = null, next_at = null where phone = v_phone and closed_at is null;
  end if;
  return hadir__phone_state(v_phone) || jsonb_build_object('now', hadir__ms());
end $$;

-- the absence rules in the settings of a teacher, in the form of version 3 or the two percentages of the versions before it
create or replace function public.hadir__rules(p_account uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select jsonb_strip_nulls(jsonb_build_object('absence', data #> '{settings,absence}',
    'warnPercent', data #> '{settings,warnPercent}', 'failPercent', data #> '{settings,failPercent}'))
    from hadir_docs where account_id = p_account and key = 'acct' and not deleted), '{}'::jsonb)
$$;

-- The student who is signed in on this phone sees the attendance the teachers recorded, in every subject whose list has
-- the exam number and the code: the counts, the last lectures and the absence rules (absence.js works out the level).
create or replace function public.hadir_student_report(p_dev text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_phone text;
  v_state jsonb;
  v_items jsonb := '[]'::jsonb;
  v_rules jsonb;
  v_dept jsonb;
  v_sum jsonb;
  s hadir_seats;
  a hadir_accounts;
  st jsonb;
  sec jsonb;
begin
  if coalesce(p_dev, '') !~ '^[A-Za-z0-9_-]{8,64}$' then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  v_phone := hadir__sha(p_dev);
  v_state := hadir__phone_state(v_phone);
  if not (v_state ->> 'ok')::boolean then return v_state || jsonb_build_object('now', hadir__ms()); end if;
  if not hadir__hit('report:' || v_phone, 60, interval '10 minutes') then return jsonb_build_object('error', 'RATE'); end if;
  for s in select * from hadir_seats where phone = v_phone and closed_at is null order by since, account_id limit 40 loop
  begin
    select * into a from hadir_accounts where id = s.account_id;
    -- the rules of the teacher and of the department (rulesFor in absence.js puts them together)
    v_rules := hadir__rules(a.id);
    v_dept := (select p.info -> 'rules' from hadir_members m join hadir_depts p on p.id = m.dept_id where m.account_id = a.id and m.role <> 'pending');
    for st in select data from hadir_docs where account_id = a.id and key like 'stu:%' and not deleted
                and hadir__exam_key(data ->> 'studentNo') = s.ex and hadir__exam_key(data ->> 'code') = s.code limit 10 loop
      select data into sec from hadir_docs where account_id = a.id and key = 'sec:' || (st ->> 'sectionId') and not deleted;
      continue when sec is null;
      select jsonb_build_object(
          'held', count(*),
          'present', count(*) filter (where x.status = 'present'), 'late', count(*) filter (where x.status = 'late'),
          'excused', count(*) filter (where x.status = 'excused'), 'pending', count(*) filter (where x.status = 'pending'),
          'absent', count(*) filter (where x.status = 'absent'),
          'last', coalesce(jsonb_agg(jsonb_build_object('at', x.at, 'status', x.status, 'sid', x.sid) order by x.at desc) filter (where x.n <= 40), '[]'::jsonb))
        into v_sum
      from (
        select (d.data ->> 'startedAt')::numeric as at, d.data ->> 'id' as sid, coalesce(d.data #>> array['records', st ->> 'id', 'status'], 'absent') as status,
               row_number() over (order by (d.data ->> 'startedAt')::numeric desc) as n
        from hadir_docs d
        where d.account_id = a.id and d.key like 'ses:%' and not d.deleted and d.data ->> 'sectionId' = st ->> 'sectionId' and d.data ->> 'status' = 'closed'
          -- a student added after a lecture is not absent from it, unless the teacher marked something; one from paper counts for the list it was entered with
          and (coalesce((st ->> 'createdAt')::numeric, 0) <= coalesce((d.data ->> 'enteredAt')::numeric, (d.data ->> 'endedAt')::numeric, (d.data ->> 'startedAt')::numeric)
            or coalesce(d.data #>> array['records', st ->> 'id', 'status'], 'absent') <> 'absent')
      ) x;
      v_items := v_items || jsonb_build_array(v_sum || jsonb_build_object(
        'id', st ->> 'id', 'acct', a.code, 'subject', a.subject, 'teacher', a.display_name, 'section', sec ->> 'name', 'shift', sec ->> 'shift', 'stage', sec ->> 'stage',
        'settings', v_rules, 'dept', v_dept, 'planned', sec -> 'planned'));
    end loop;
  exception when data_exception then
    null;  -- a document of this teacher is broken: the other subjects are still shown
  end;
  end loop;
  return v_state || jsonb_build_object('items', v_items, 'now', hadir__ms());
end $$;

-- ---------------------------------------------------------------- departments
create or replace function public.hadir__dept_of(p_account uuid) returns uuid
language sql stable set search_path = public, pg_temp as $$ select dept_id from hadir_members where account_id = p_account and role <> 'pending' $$;

create or replace function public.hadir__headed(p_account uuid) returns uuid
language sql stable set search_path = public, pg_temp as $$ select dept_id from hadir_members where account_id = p_account and role = 'head' $$;

create or replace function public.hadir__only_head(p_account uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from hadir_members where account_id = p_account and role = 'head')
     and not exists (select 1 from hadir_members m where m.dept_id = hadir__headed(p_account) and m.role = 'head' and m.account_id <> p_account)
$$;

-- What an account sees of its department: the name only until a head accepts it; the join code and the members for heads.
-- "info" (names, rules and the logo) changes rarely: it is left out for a page that has the one of p_at.
create or replace function public.hadir__dept_json(p_account uuid, p_at numeric default null) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when me.role = 'pending' then
      jsonb_build_object('id', d.id, 'role', me.role, 'joinedAt', hadir__ms(me.joined_at), 'info', jsonb_strip_nulls(jsonb_build_object('department', d.info -> 'department', 'college', d.info -> 'college')))
    else
      jsonb_build_object('id', d.id, 'role', me.role, 'joinedAt', hadir__ms(me.joined_at), 'at', hadir__ms(d.updated_at),
        'lists', (select coalesce(max(l.rev), 0) from hadir_lists l where l.dept_id = d.id),
        'heads', (select jsonb_agg(a.display_name order by m.joined_at) from hadir_members m join hadir_accounts a on a.id = m.account_id where m.dept_id = d.id and m.role = 'head'))
      || case when p_at = hadir__ms(d.updated_at) then '{}'::jsonb else jsonb_build_object('info', d.info) end
      || case when me.role = 'head' then jsonb_build_object('code', d.code, 'members', (
          select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.display_name, 'subject', a.subject, 'username', a.username, 'role', m.role, 'joinedAt', hadir__ms(m.joined_at)) order by m.joined_at)
          from hadir_members m join hadir_accounts a on a.id = m.account_id where m.dept_id = d.id)) else '{}'::jsonb end
    end
  from hadir_members me join hadir_depts d on d.id = me.dept_id where me.account_id = p_account
$$;

create or replace function public.hadir__dept_code() returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare c text;
begin
  loop
    c := hadir__rand(8, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
    exit when not exists (select 1 from hadir_depts where code = c);
  end loop;
  return c;
end $$;

create or replace function public.hadir__dept_info_ok(p_info jsonb) returns boolean
language sql immutable as $$
  select jsonb_typeof(p_info) = 'object' and octet_length(p_info::text) <= 200000 and length(btrim(coalesce(p_info ->> 'department', ''))) between 2 and 90
$$;

create or replace function public.hadir_dept(p_token text, p_at numeric default null) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare v_id uuid := hadir__auth(p_token);
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  return jsonb_build_object('dept', hadir__dept_json(v_id, p_at), 'now', hadir__ms());
end $$;

create or replace function public.hadir_dept_create(p_token text, p_info jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if not coalesce(hadir__dept_info_ok(p_info), false) then return jsonb_build_object('error', 'BAD_DEPT'); end if;
  perform 1 from hadir_accounts where id = v_id for update;
  if exists (select 1 from hadir_members where account_id = v_id) then return jsonb_build_object('error', 'IN_DEPT'); end if;
  if not hadir__hit('dept:' || v_id, 10, interval '1 day') then return jsonb_build_object('error', 'RATE'); end if;
  insert into hadir_depts (code, info) values (hadir__dept_code(), p_info) returning id into v_dept;
  insert into hadir_members (account_id, dept_id, role) values (v_id, v_dept, 'head');
  return jsonb_build_object('dept', hadir__dept_json(v_id), 'now', hadir__ms());
end $$;

create or replace function public.hadir_dept_join(p_token text, p_code text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if not hadir__hit('join:' || v_id, 10, interval '10 minutes') or not hadir__hit('join:' || hadir__client_ip(), 60, interval '10 minutes') then
    return jsonb_build_object('error', 'RATE');
  end if;
  perform 1 from hadir_accounts where id = v_id for update;
  if exists (select 1 from hadir_members where account_id = v_id) then return jsonb_build_object('error', 'IN_DEPT'); end if;
  select id into v_dept from hadir_depts where code = hadir__norm_key(p_code);
  if v_dept is null then return jsonb_build_object('error', 'BAD_JOIN'); end if;
  if (select count(*) from hadir_members where dept_id = v_dept) >= 400 then return jsonb_build_object('error', 'FULL'); end if;
  insert into hadir_members (account_id, dept_id) values (v_id, v_dept);
  return jsonb_build_object('dept', hadir__dept_json(v_id), 'now', hadir__ms());
end $$;

create or replace function public.hadir_dept_save(p_token text, p_info jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__headed(v_id);
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  if not coalesce(hadir__dept_info_ok(p_info), false) then return jsonb_build_object('error', 'BAD_DEPT'); end if;
  update hadir_depts set info = p_info, updated_at = now() where id = v_dept;
  return jsonb_build_object('dept', hadir__dept_json(v_id), 'now', hadir__ms());
end $$;

-- a new join code: the old one stops working; the members stay
create or replace function public.hadir_dept_code(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__headed(v_id);
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  update hadir_depts set code = hadir__dept_code() where id = v_dept;
  return jsonb_build_object('dept', hadir__dept_json(v_id), 'now', hadir__ms());
end $$;

-- accept (teacher), promote (head), or remove (none) a member; everybody can remove themselves
create or replace function public.hadir_dept_member(p_token text, p_account uuid, p_role text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if p_role is null or p_role not in ('head', 'teacher', 'none') then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  select dept_id into v_dept from hadir_members where account_id = p_account;
  if v_dept is null then return jsonb_build_object('error', 'NOT_FOUND'); end if;
  perform 1 from hadir_depts where id = v_dept for update;  -- one change at a time, so that a head always remains
  if hadir__headed(v_id) is distinct from v_dept and not (v_id = p_account and p_role = 'none') then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  if p_role <> 'head' and hadir__only_head(p_account) then return jsonb_build_object('error', 'LAST_HEAD'); end if;
  if p_role = 'none' then delete from hadir_members where account_id = p_account;
  else update hadir_members set role = p_role where account_id = p_account;
  end if;
  return jsonb_build_object('dept', hadir__dept_json(v_id), 'now', hadir__ms());
end $$;

create or replace function public.hadir_dept_delete(p_token text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__headed(v_id);
  v_err text;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  v_err := hadir__retyped(v_id, p_password);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  delete from hadir_depts where id = v_dept;
  return jsonb_build_object('ok', true);
end $$;

-- What a head reads of the accepted teachers: documents changed since the revision of each one (p_since: {account id: rev}).
-- The secret of the QR codes, the students' personal codes and the phones' ids stay with the teacher.
create or replace function public.hadir_dept_pull(p_token text, p_since jsonb default '{}'::jsonb, p_at numeric default null) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__headed(v_id);
  v_docs jsonb;
  v_n int;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  if jsonb_typeof(coalesce(p_since, '{}'::jsonb)) <> 'object' then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('acc', x.account_id, 'key', x.key, 'rev', x.rev, 'deleted', x.deleted, 'data',
      case when x.deleted then x.data
        when x.key like 'ses:%' then (x.data - 'secret' - 'records') || jsonb_build_object('records', (
          select coalesce(jsonb_object_agg(r.key, jsonb_build_object('status', r.value -> 'status')), '{}'::jsonb)
          from jsonb_each(case when jsonb_typeof(x.data -> 'records') = 'object' then x.data -> 'records' else '{}'::jsonb end) r))
        when x.key like 'stu:%' then x.data - 'code' - 'cu' - 'notes'
        when x.key = 'acct' then jsonb_build_object('profile', x.data -> 'profile', 'settings', hadir__rules(x.account_id))
        else x.data end) order by x.account_id, x.rev), '[]'::jsonb), count(*)
    into v_docs, v_n
  from (
    select d.* from hadir_members m join hadir_docs d on d.account_id = m.account_id
    where m.dept_id = v_dept and m.role <> 'pending'
      and d.rev > case when (p_since ->> m.account_id::text) ~ '^[0-9]{1,18}$' then (p_since ->> m.account_id::text)::bigint else 0 end
    order by d.account_id, d.rev limit 500
  ) x;
  return jsonb_build_object('docs', v_docs, 'more', v_n >= 500, 'now', hadir__ms())
    || case when v_n >= 500 then '{}'::jsonb else jsonb_build_object('dept', hadir__dept_json(v_id, p_at)) end;
end $$;

-- the official lists of the department, for the accepted teachers
create or replace function public.hadir_dept_lists(p_token text, p_since bigint default 0) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__dept_of(v_id);
  v_docs jsonb;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NO_DEPT'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('key', l.key, 'data', l.data, 'rev', l.rev, 'deleted', l.deleted) order by l.rev), '[]'::jsonb) into v_docs
  from (select * from hadir_lists where dept_id = v_dept and rev > coalesce(p_since, 0) order by rev limit 200) l;
  return jsonb_build_object('docs', v_docs, 'more', jsonb_array_length(v_docs) >= 200, 'now', hadir__ms());
end $$;

create or replace function public.hadir_dept_list_save(p_token text, p_docs jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_dept uuid := hadir__headed(v_id);
  d jsonb;
  v_n int := 0;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_dept is null then return jsonb_build_object('error', 'NOT_HEAD'); end if;
  if jsonb_typeof(p_docs) <> 'array' or jsonb_array_length(p_docs) > 50 then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  perform 1 from hadir_depts where id = v_dept for update;
  for d in select * from jsonb_array_elements(p_docs) loop
    if coalesce(d ->> 'key', '') !~ '^grp:[A-Za-z0-9_-]{4,40}$' or coalesce(jsonb_typeof(d -> 'data'), '') <> 'object' or octet_length((d -> 'data')::text) > 262144 then
      return jsonb_build_object('error', 'BAD_INPUT');
    end if;
    insert into hadir_lists (dept_id, key, data, rev, deleted)
    values (v_dept, d ->> 'key', d -> 'data', nextval('hadir_rev_seq'), coalesce((d ->> 'deleted')::boolean, false))
    on conflict (dept_id, key) do update set data = excluded.data, rev = excluded.rev, deleted = excluded.deleted, updated_at = now();
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('n', v_n, 'lists', (select coalesce(max(rev), 0) from hadir_lists where dept_id = v_dept), 'now', hadir__ms());
end $$;

-- ---------------------------------------------------------------- for the administration
-- Only from the SQL editor (nobody can call these from the website):
--   select hadir__registration('كلمة تختارها');   من يعرف هذه الكلمة فقط يستطيع إنشاء حساب أستاذ
--   select hadir__registration(null);              التسجيل مفتوح للجميع
--   select hadir__new_key('ali');                  مفتاح استرداد جديد لأستاذ نسي كلمة المرور وأضاع مفتاحه
create or replace function public.hadir__registration(p_word text) returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
begin
  if hadir__exam_key(p_word) = '' then
    delete from hadir_config where k = 'registration';
    return 'التسجيل مفتوح للجميع';
  end if;
  if length(hadir__exam_key(p_word)) < 6 then return 'اختر كلمة من 6 أحرف على الأقل'; end if;
  insert into hadir_config (k, v) values ('registration', btrim(p_word)) on conflict (k) do update set v = excluded.v;
  return 'لا يُنشأ حساب جديد إلا بهذه الكلمة: ' || btrim(p_word);
end $$;

create or replace function public.hadir__new_key(p_username text) returns text
language plpgsql volatile set search_path = public, extensions, pg_temp as $$
declare v_key text := hadir__new_recovery();
begin
  update hadir_accounts set rec_hash = crypt(hadir__norm_key(v_key), gen_salt('bf', 10)), updated_at = now() where username = lower(btrim(p_username));
  if not found then return 'لا يوجد حساب بهذا الاسم'; end if;
  return v_key;
end $$;

-- ---------------------------------------------------------------- permissions
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'hadir\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not like 'hadir\_\_%' then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
