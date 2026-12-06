-- Annales TSI: core schema (tables, constraints, indexes).
-- Row level security policies live in the next migration.

create extension if not exists pgcrypto with schema extensions;
create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9][a-z0-9._-]{2,29}$'),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- Signup codes are stored hashed (bcrypt). No policy: unreadable from the API.
create table public.signup_codes (
  id bigint generated always as identity primary key,
  code_hash text not null,
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Failed signup-code checks, used to throttle brute force attempts.
create table public.signup_code_failures (
  id bigint generated always as identity primary key,
  at timestamptz not null default now()
);
create index on public.signup_code_failures (at);

-- Settings editable by the admin and readable by every signed-in user.
create table public.app_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------------

create table public.subjects (
  code text primary key,
  label text not null,
  position smallint not null default 0
);

create table public.banks (
  code text primary key,
  name text not null,
  -- Competitions that usually use this bank's written papers (default for exams.used_by).
  default_used_by text[] not null default '{}'
);

create table public.chapters (
  id bigint generated always as identity primary key,
  subject_code text not null references public.subjects,
  year smallint not null check (year in (1, 2)),
  position smallint not null,
  theme text,
  title text not null,
  unique (subject_code, year, title)
);

-- ---------------------------------------------------------------------------
-- Exams and exercises
-- ---------------------------------------------------------------------------

create table public.exams (
  id bigint generated always as identity primary key,
  bank_code text not null references public.banks,
  year smallint not null check (year between 1990 and 2100),
  subject_code text not null references public.subjects,
  -- Stable key used to line exams up across years (e.g. 'maths-1'); the label is free text.
  epreuve_key text not null check (epreuve_key ~ '^[a-z0-9-]+$'),
  epreuve_label text not null,
  kind text not null default 'written' check (kind in ('written', 'oral')),
  duration_minutes integer check (duration_minutes > 0),
  used_by text[] not null default '{}',
  source_url text,
  -- Paths relative to the file server root (e.g. 'ccinp/2024/maths-1/sujet.pdf').
  local_pdf_path text,
  local_report_path text,
  -- false for French and languages: the paper is kept whole.
  split boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (bank_code, year, epreuve_key, kind)
);
create trigger exams_touch before update on public.exams
  for each row execute function public.touch_updated_at();

create or replace function public.exercise_fts(p_title text, p_statement text, p_notions text[])
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select setweight(to_tsvector('french'::regconfig, coalesce(p_title, '')), 'A')
      || setweight(to_tsvector('french'::regconfig, coalesce(array_to_string(p_notions, ' '), '')), 'A')
      || setweight(to_tsvector('french'::regconfig, coalesce(p_statement, '')), 'B');
$$;

create table public.exercises (
  id bigint generated always as identity primary key,
  exam_id bigint not null references public.exams on delete cascade,
  number smallint not null check (number >= 0),   -- 0 = whole paper (split = false)
  title text,
  statement_latex text not null default '',
  page_range text,
  subject_code text not null references public.subjects,
  chapter_id bigint references public.chapters on delete set null,
  notions text[] not null default '{}',
  difficulty smallint check (difficulty between 1 and 5),
  status text not null default 'draft' check (status in ('draft', 'validated')),
  embedding extensions.vector(1024),
  fts tsvector generated always as (public.exercise_fts(title, statement_latex, notions)) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (exam_id, number)
);
create trigger exercises_touch before update on public.exercises
  for each row execute function public.touch_updated_at();
create index on public.exercises using gin (fts);
create index on public.exercises using gin (notions);
create index on public.exercises (chapter_id);
create index on public.exercises using hnsw (embedding extensions.vector_cosine_ops);

-- ---------------------------------------------------------------------------
-- Solutions, documents, hints
-- ---------------------------------------------------------------------------

create table public.solutions (
  id bigint generated always as identity primary key,
  exercise_id bigint not null references public.exercises on delete cascade,
  solution_latex text not null default '',
  source text not null check (source in ('ups', 'upsti', 'prof', 'doc_solus', 'claude', 'me', 'other')),
  author text,
  source_url text,
  visibility text not null default 'shared' check (visibility in ('shared', 'private')),
  owner_id uuid references auth.users on delete cascade,
  requested_by uuid references auth.users on delete set null,
  status text not null default 'draft' check (status in ('draft', 'validated')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (visibility = 'shared' or owner_id is not null)
);
create trigger solutions_touch before update on public.solutions
  for each row execute function public.touch_updated_at();
create index on public.solutions (exercise_id);

-- Whole PDF documents attached to an exam (e.g. an imported solution set).
create table public.documents (
  id bigint generated always as identity primary key,
  exam_id bigint references public.exams on delete cascade,
  kind text not null check (kind in ('solution', 'report', 'subject', 'other')),
  title text not null,
  local_path text not null,
  source text not null,
  author text,
  source_url text,
  visibility text not null default 'shared' check (visibility in ('shared', 'private')),
  owner_id uuid references auth.users on delete cascade,
  created_at timestamptz not null default now(),
  check (visibility = 'shared' or owner_id is not null)
);
create index on public.documents (exam_id);

create table public.hints (
  id bigint generated always as identity primary key,
  exercise_id bigint not null references public.exercises on delete cascade,
  level smallint not null check (level between 1 and 3),
  hint_latex text not null,
  created_at timestamptz not null default now(),
  unique (exercise_id, level)
);

-- Private files of each user (visible to their owner only).
create table public.user_files (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references auth.users on delete cascade,
  local_path text not null,
  title text not null,
  source text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Personal progress
-- ---------------------------------------------------------------------------

create table public.attempts (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  exercise_id bigint not null references public.exercises on delete cascade,
  status text not null default 'todo' check (status in ('todo', 'success', 'fail', 'review')),
  notes text,
  updated_at timestamptz not null default now(),
  primary key (user_id, exercise_id)
);
create trigger attempts_touch before update on public.attempts
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Jobs for the Dell worker
-- ---------------------------------------------------------------------------

create table public.jobs (
  id bigint generated always as identity primary key,
  type text not null check (type in ('extract', 'embed', 'hint', 'solution', 'chat')),
  payload jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'error', 'cancelled')),
  result jsonb,
  error text,
  priority smallint not null default 0,
  run_after timestamptz not null default now(),
  tries smallint not null default 0,
  locked_at timestamptz,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger jobs_touch before update on public.jobs
  for each row execute function public.touch_updated_at();
create index on public.jobs (status, priority desc, run_after) where status = 'queued';
create index on public.jobs (created_by, created_at desc);

-- ---------------------------------------------------------------------------
-- Assistant chat
-- ---------------------------------------------------------------------------

create table public.chat_threads (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  exercise_id bigint references public.exercises on delete set null,
  title text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger chat_threads_touch before update on public.chat_threads
  for each row execute function public.touch_updated_at();
create index on public.chat_threads (user_id, updated_at desc);

create table public.chat_messages (
  id bigint generated always as identity primary key,
  thread_id bigint not null references public.chat_threads on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  cited_exercise_ids bigint[] not null default '{}',
  job_id bigint references public.jobs on delete set null,
  created_at timestamptz not null default now()
);
create index on public.chat_messages (thread_id, created_at);
