-- للجامعة كلها: قاعدة PostgreSQL على خادم الجامعة بدلاً من خادم بايثون. يُشغَّل مرة واحدة بحساب postgres على
-- قاعدة جديدة، ثم يُشغَّل بعده supabase/hadir.sql كما هو (الأوامر في HOSTING.md، ومنها تأتي كلمة المرور password).
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
select 'create role anon nologin' where not exists (select 1 from pg_roles where rolname = 'anon') \gexec
select 'create role authenticated nologin' where not exists (select 1 from pg_roles where rolname = 'authenticated') \gexec
select 'create role authenticator login noinherit' where not exists (select 1 from pg_roles where rolname = 'authenticator') \gexec
alter role authenticator password :'password';
grant anon, authenticated to authenticator;
grant usage on schema public, extensions to anon, authenticated;
revoke create on schema public from public;
