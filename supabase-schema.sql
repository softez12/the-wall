-- The Wall — схема базы данных Supabase
-- Вставь в Supabase → SQL Editor → Run

create table if not exists users (
  name text primary key,
  email text,
  pass_hash text,
  bio text default 'Новый участник The Wall',
  joined text,
  avatar text default '',
  banner text default '',
  tags jsonb default '[]',
  color text default '#a98bff',
  effect text default 'none',
  score int default 0,
  hours int default 0,
  messages int default 0,
  achievements jsonb default '[]',
  banned boolean default false
);

create table if not exists chat (
  id bigserial primary key,
  author text,
  text text,
  date text,
  ts bigint
);

create table if not exists posts (
  id bigserial primary key,
  author text,
  kind text,          -- 'news' | 'loader'
  title text,
  text text,
  date text,
  ts bigint,
  views int default 0
);

create table if not exists files (
  id bigserial primary key,
  category text,      -- 'cfg' | 'lua'
  title text,
  description text,
  file_name text,
  file_size bigint,
  file_url text,
  author text,
  date text,
  ts bigint
);

-- Бакет для файлов (публичный, чтобы ссылки на скачивание работали без авторизации)
insert into storage.buckets (id, name, public)
values ('files', 'files', true)
on conflict (id) do nothing;

-- Политики доступа к бакету: чтение всем, запись через service_role (бэкенд)
create policy "public read" on storage.objects for select using (bucket_id = 'files');
create policy "service write" on storage.objects for insert with check (bucket_id = 'files');
create policy "service delete" on storage.objects for delete using (bucket_id = 'files');
