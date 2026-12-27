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
  failed        int not null default 0,
  locked_until  timestamptz,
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

create table if not exists public.hadir_rate (
  bucket        text primary key,
  hits          int not null,
  window_start  timestamptz not null
);

alter table public.hadir_accounts enable row level security;
alter table public.hadir_logins   enable row level security;
alter table public.hadir_docs     enable row level security;
alter table public.hadir_scans    enable row level security;
alter table public.hadir_rate     enable row level security;
revoke all on table public.hadir_accounts, public.hadir_logins, public.hadir_docs, public.hadir_scans, public.hadir_rate from public, anon, authenticated;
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
  return coalesce(nullif(btrim(split_part(h ->> 'x-forwarded-for', ',', 1)), ''), h ->> 'x-real-ip', 'unknown');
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

-- exam numbers and phone numbers in the form they are compared in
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

-- One phone per student, over the lists of all teachers. The teacher's page links a student to the phone of the first
-- accepted scan: data.devices.web = {id, at}. When a teacher allows a new phone the link is removed and remembered:
-- data.released = {web: {id, at}, at}.
create index if not exists hadir_docs_device on public.hadir_docs ((data #>> '{devices,web,id}'))
  where key like 'stu:%' and not deleted;

create or replace function public.hadir__num(v jsonb) returns numeric
language sql immutable as $$ select case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric else 0 end $$;

-- does this teacher use the "one phone per student" setting?
create or replace function public.hadir__binds(p_account uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select coalesce((select data #>> '{settings,deviceBinding}' from hadir_docs where account_id = p_account and key = 'acct'), 'true') <> 'false'
$$;

-- did any teacher allow this student a new phone after the link (p_id, p_at) was made?
create or replace function public.hadir__released(p_ex text, p_ph text, p_id text, p_at numeric) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from hadir_docs
    where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = p_ex
      and (p_ph = '' or hadir__phone_key(data ->> 'phone') in ('', p_ph))
      and hadir__num(data #> '{released,at}') > 0 and p_at <= hadir__num(data #> '{released,at}')
      and ((data #>> '{released,web,id}') is null               -- no phone was linked in that list: every older link goes
           or data #>> '{released,web,id}' = p_id               -- this phone was removed
           or p_at < hadir__num(data #> '{released,web,at}'))   -- a phone from before the removed one
  )
$$;

-- {bound: true}, or {bound: false, releasedAt} (releasedAt: a teacher allowed this student a new phone after this one), or
-- an error when the phone belongs to another student or the student to another phone. A link is never newer than the
-- moment it was saved, whatever the clock of the teacher's PC says, so another teacher can always release it.
create or replace function public.hadir__phone_state(p_ex text, p_ph text, p_dev text) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare r record;
begin
  for r in
    select data ->> 'name' as name, hadir__exam_key(data ->> 'studentNo') as ex, hadir__phone_key(data ->> 'phone') as ph,
           least(hadir__num(data #> '{devices,web,at}'), extract(epoch from updated_at) * 1000) as at
    from hadir_docs
    where key like 'stu:%' and not deleted and data #>> '{devices,web,id}' = p_dev
      and hadir__exam_key(data ->> 'studentNo') <> '' and hadir__binds(account_id)
    order by (hadir__exam_key(data ->> 'studentNo') = p_ex) desc, updated_at
    limit 50
  loop
    continue when hadir__released(r.ex, r.ph, p_dev, r.at);
    if r.ex = p_ex then return jsonb_build_object('bound', true); end if;
    return jsonb_build_object('error', 'DEVICE_LOCKED', 'name', r.name);
  end loop;
  -- only lists that have the student's phone number: an exam number alone (a list numbered 1, 2, 3...) can be
  -- another student of another teacher
  if p_ph <> '' and exists (
    select 1 from hadir_docs
    where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = p_ex
      and hadir__phone_key(data ->> 'phone') = p_ph
      and data #>> '{devices,web,id}' <> p_dev and hadir__binds(account_id)
      and not hadir__released(p_ex, p_ph, data #>> '{devices,web,id}',
                              least(hadir__num(data #> '{devices,web,at}'), extract(epoch from updated_at) * 1000))
  ) then
    return jsonb_build_object('error', 'ACCOUNT_BOUND');
  end if;
  return jsonb_build_object('bound', false, 'releasedAt', (
    select max(hadir__num(data #> '{released,at}')) from hadir_docs
    where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = p_ex
      and data #>> '{released,web,id}' = p_dev));
end $$;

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

create or replace function public.hadir__check_password(p text) returns text
language sql immutable as $$
  select case when p is null or length(p) < 6 then 'WEAK_PASSWORD' when length(p) > 200 then 'BAD_INPUT' else null end
$$;

-- ---------------------------------------------------------------- public API (called from the website)
create or replace function public.hadir_time() returns jsonb
language sql volatile security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object('now', hadir__ms(), 'app', 'hadir')
$$;

create or replace function public.hadir_register(
  p_username text, p_password text, p_display_name text, p_subject text,
  p_id uuid default null, p_code text default null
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
  v_err := hadir__check_password(p_password);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if length(v_name) < 2 or length(v_name) > 80 then return jsonb_build_object('error', 'BAD_NAME'); end if;
  if length(v_subject) < 1 or length(v_subject) > 80 then return jsonb_build_object('error', 'BAD_SUBJECT'); end if;
  if (v_ip <> 'unknown' and not hadir__hit('reg:' || v_ip, 20, interval '1 hour')) or not hadir__hit('reg:all', 500, interval '1 hour') then
    return jsonb_build_object('error', 'RATE');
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
  a hadir_accounts;
begin
  if hadir__client_ip() <> 'unknown' and not hadir__hit('login:' || hadir__client_ip(), 60, interval '10 minutes') then return jsonb_build_object('error', 'RATE'); end if;
  select * into a from hadir_accounts where username = v_user;
  if a.id is null then
    perform crypt(coalesce(p_password, ''), gen_salt('bf', 10)); -- same delay whether the user exists or not
    return jsonb_build_object('error', 'BAD_LOGIN');
  end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('error', 'LOCKED', 'retryAfter', ceil(extract(epoch from a.locked_until - now())));
  end if;
  if a.pw_hash <> crypt(coalesce(p_password, ''), a.pw_hash) then
    update hadir_accounts set
      failed = case when failed + 1 >= 8 then 0 else failed + 1 end,
      locked_until = case when failed + 1 >= 8 then now() + interval '10 minutes' else locked_until end
    where id = a.id;
    return jsonb_build_object('error', 'BAD_LOGIN');
  end if;
  update hadir_accounts set failed = 0, locked_until = null where id = a.id;
  return jsonb_build_object('token', hadir__new_token(a.id), 'account', hadir__account_json(a), 'now', hadir__ms());
end $$;

create or replace function public.hadir_recover(p_username text, p_recovery_key text, p_new_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_user text := lower(btrim(coalesce(p_username, '')));
  v_err text := hadir__check_password(p_new_password);
  a hadir_accounts;
begin
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  if hadir__client_ip() <> 'unknown' and not hadir__hit('login:' || hadir__client_ip(), 60, interval '10 minutes') then return jsonb_build_object('error', 'RATE'); end if;
  select * into a from hadir_accounts where username = v_user;
  if a.id is null then
    perform crypt('x', gen_salt('bf', 10));
    return jsonb_build_object('error', 'BAD_RECOVERY');
  end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('error', 'LOCKED', 'retryAfter', ceil(extract(epoch from a.locked_until - now())));
  end if;
  if a.rec_hash <> crypt(hadir__norm_key(p_recovery_key), a.rec_hash) then
    update hadir_accounts set
      failed = case when failed + 1 >= 8 then 0 else failed + 1 end,
      locked_until = case when failed + 1 >= 8 then now() + interval '10 minutes' else locked_until end
    where id = a.id;
    return jsonb_build_object('error', 'BAD_RECOVERY');
  end if;
  update hadir_accounts set pw_hash = crypt(p_new_password, gen_salt('bf', 10)), failed = 0, locked_until = null, updated_at = now() where id = a.id;
  delete from hadir_logins where account_id = a.id;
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
  a hadir_accounts;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if v_err is not null then return jsonb_build_object('error', v_err); end if;
  select * into a from hadir_accounts where id = v_id;
  if a.pw_hash <> crypt(coalesce(p_old, ''), a.pw_hash) then return jsonb_build_object('error', 'BAD_PASSWORD'); end if;
  update hadir_accounts set pw_hash = crypt(p_new, gen_salt('bf', 10)), updated_at = now() where id = v_id;
  delete from hadir_logins where account_id = v_id and token_hash <> hadir__sha(p_token);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.hadir_new_recovery(p_token text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  v_key text := hadir__new_recovery();
  a hadir_accounts;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  select * into a from hadir_accounts where id = v_id;
  if a.pw_hash <> crypt(coalesce(p_password, ''), a.pw_hash) then return jsonb_build_object('error', 'BAD_PASSWORD'); end if;
  update hadir_accounts set rec_hash = crypt(hadir__norm_key(v_key), gen_salt('bf', 10)), updated_at = now() where id = v_id;
  return jsonb_build_object('recoveryKey', v_key);
end $$;

create or replace function public.hadir_delete_account(p_token text, p_password text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_id uuid := hadir__auth(p_token);
  a hadir_accounts;
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  select * into a from hadir_accounts where id = v_id;
  if a.pw_hash <> crypt(coalesce(p_password, ''), a.pw_hash) then return jsonb_build_object('error', 'BAD_PASSWORD'); end if;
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

-- save documents; a document changed elsewhere since `base` comes back as a conflict to merge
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
begin
  if v_id is null then return jsonb_build_object('error', 'AUTH'); end if;
  if jsonb_typeof(p_docs) <> 'array' or jsonb_array_length(p_docs) > 200 then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  perform 1 from hadir_accounts where id = v_id for update; -- one writer at a time per teacher
  for d in select * from jsonb_array_elements(p_docs) loop
    v_key := d ->> 'key';
    v_base := coalesce((d ->> 'base')::bigint, 0);
    if v_key is null or v_key !~ '^(acct|(sec|stu|ses):[A-Za-z0-9_-]{4,40})$' or jsonb_typeof(d -> 'data') <> 'object'
       or octet_length((d -> 'data')::text) > 262144 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', v_key, 'error', 'BAD_INPUT'));
      continue;
    end if;
    select * into cur from hadir_docs where account_id = v_id and key = v_key;
    if (cur.key is null and v_base = 0) or (cur.key is not null and cur.rev = v_base) then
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

-- a student's phone sends a scan; the teacher's browser decides ('claim' came from student pages before the sign-in)
create or replace function public.hadir_submit(p_code text, p_sid text, p_kind text, p_body jsonb, p_device text) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_acc uuid;
  v_id bigint;
  v_receipt text := encode(gen_random_bytes(8), 'hex');
  v_ex text;
  v_state jsonb;
begin
  if p_code !~ '^[A-Za-z0-9]{8}$' or p_sid !~ '^[A-Za-z0-9]{6,16}$' or p_kind not in ('scan', 'claim')
     or p_device !~ '^[A-Za-z0-9_-]{8,64}$' or jsonb_typeof(p_body) <> 'object' or octet_length(p_body::text) > 4000 then
    return jsonb_build_object('error', 'BAD_REQUEST');
  end if;
  select id into v_acc from hadir_accounts where code = p_code;
  if v_acc is null then return jsonb_build_object('error', 'UNKNOWN'); end if;
  if (select count(*) from hadir_scans where account_id = v_acc and device = p_device and received_at > now() - interval '1 minute') >= 20 then
    return jsonb_build_object('error', 'RATE');
  end if;
  if (select count(*) from hadir_scans where account_id = v_acc and result is null) >= 3000 then
    return jsonb_build_object('error', 'FULL');
  end if;
  -- the phone of one student cannot register another one, whichever teacher linked it
  -- (the teacher's page checks its own list again)
  v_ex := hadir__exam_key(left(p_body ->> 'ex', 80));
  if v_ex <> '' and hadir__binds(v_acc) then
    v_state := hadir__phone_state(v_ex, hadir__phone_key(left(p_body ->> 'ph', 40)), coalesce(p_body ->> 'dev', p_device));
    if v_state ? 'error' then return v_state; end if;
  end if;
  insert into hadir_scans (account_id, sid, kind, body, device, receipt)
  values (v_acc, p_sid, p_kind, p_body - 'ch' - 'ip' - 'host', p_device, v_receipt)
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

-- the student page signs in with the exam number and phone number of the deanship list a teacher added.
-- It shows the student their name, catches typing mistakes, and keeps one phone per student: p_dev is the secret id of
-- the phone. Each scan is checked again by the teacher's browser against the list of that lecture's section.
drop function if exists public.hadir_student_login(text, text);
create or replace function public.hadir_student_login(p_exam text, p_phone text, p_dev text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_ex text := hadir__exam_key(left(coalesce(p_exam, ''), 80));
  v_ph text := hadir__phone_key(left(coalesce(p_phone, ''), 40));
  v_ip text := hadir__client_ip();
  v_state jsonb;
  v_found boolean := false;
  v_hit jsonb;
  v_open jsonb;
  d jsonb;
begin
  if v_ex = '' or length(v_ex) > 40 then return jsonb_build_object('error', 'BAD_INPUT'); end if;
  if p_dev ~ '^[A-Za-z0-9_-]{8,64}$' then v_state := hadir__phone_state(v_ex, v_ph, p_dev); end if;
  -- a whole class can share one address (the college network, or the phone company's), so the address
  -- limit is wide; wrong numbers from one address, and tries on one exam number, are limited more tightly.
  -- A phone already linked to this student is not guessing: it only asks whether it is still linked.
  if (v_state ->> 'bound') is distinct from 'true'
     and (hadir__full('slogin-bad:' || v_ip, 60, interval '10 minutes')
          or not hadir__hit('slogin:' || v_ip, 600, interval '10 minutes')
          or not hadir__hit('slogin-exam:' || v_ex, 15, interval '10 minutes')
          or not hadir__hit('slogin:all', 30000, interval '1 hour')) then
    return jsonb_build_object('error', 'RATE');
  end if;
  for d in
    select data from hadir_docs
    where key like 'stu:%' and not deleted and hadir__exam_key(data ->> 'studentNo') = v_ex
    order by updated_at desc
    limit 200
  loop
    v_found := true;
    if v_ph <> '' and hadir__phone_key(d ->> 'phone') = v_ph then v_hit := d; exit; end if;
    if v_open is null and hadir__phone_key(d ->> 'phone') = '' then v_open := d; end if;
  end loop;
  if v_hit is null and v_open is null then
    perform hadir__hit('slogin-bad:' || v_ip, 1000000, interval '10 minutes');
    return jsonb_build_object('error', case when v_found then 'BAD_PHONE' else 'NO_EXAM' end);
  end if;
  if v_state ? 'error' then return v_state; end if;
  d := coalesce(v_hit, v_open);
  -- phoneListed false: the teacher's list has no phone for this exam number, so the number alone signed in
  return jsonb_build_object('ok', true, 'name', d ->> 'name', 'exam', d ->> 'studentNo', 'phoneListed', v_hit is not null,
                            'bound', v_state -> 'bound', 'releasedAt', v_state -> 'releasedAt', 'now', hadir__ms());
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
