-- Annales TSI: row level security.
-- Rules: nothing is readable without an account; users read what is shared and validated
-- plus their own private rows; only the admin writes shared content. The Dell worker uses
-- the secret key, which bypasses RLS.

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false);
$$;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- Anonymous visitors get nothing from the tables. Signed-in users get table privileges
-- filtered by the policies below.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

-- Enable RLS on every table.
do $$
declare t text;
begin
  foreach t in array array['profiles', 'signup_codes', 'signup_code_failures', 'app_settings',
    'subjects', 'banks', 'chapters', 'exams', 'exercises', 'solutions', 'documents', 'hints',
    'user_files', 'attempts', 'jobs', 'chat_threads', 'chat_messages']
  loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Signup codes and failures: no policy and no grant, server-side functions only.
revoke all on public.signup_codes, public.signup_code_failures from authenticated;

-- ---------------------------------------------------------------------------
-- Profiles: everyone reads their own, the admin reads all. Only the username can be
-- changed by its owner; is_admin is never writable from the API.
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.profiles from authenticated;
grant update (username) on public.profiles to authenticated;

create policy "profiles: read own or admin" on public.profiles
  for select to authenticated using (id = auth.uid() or public.is_admin());
create policy "profiles: update own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- ---------------------------------------------------------------------------
-- Reference data and exams: readable by all signed-in users, written by the admin.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['app_settings', 'subjects', 'banks', 'chapters', 'exams']
  loop
    execute format('create policy "%s: read" on public.%I for select to authenticated using (true)', t, t);
    execute format('create policy "%s: admin insert" on public.%I for insert to authenticated with check (public.is_admin())', t, t);
    execute format('create policy "%s: admin update" on public.%I for update to authenticated using (public.is_admin()) with check (public.is_admin())', t, t);
    execute format('create policy "%s: admin delete" on public.%I for delete to authenticated using (public.is_admin())', t, t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Exercises: validated ones for everybody, drafts for the admin.
-- ---------------------------------------------------------------------------
create policy "exercises: read validated or admin" on public.exercises
  for select to authenticated using (status = 'validated' or public.is_admin());
create policy "exercises: admin insert" on public.exercises
  for insert to authenticated with check (public.is_admin());
create policy "exercises: admin update" on public.exercises
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "exercises: admin delete" on public.exercises
  for delete to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- Solutions: shared+validated for everybody, private ones for their owner, generated
-- ones for whoever asked, everything for the admin.
-- ---------------------------------------------------------------------------
create policy "solutions: read" on public.solutions
  for select to authenticated using (
    (visibility = 'shared' and status = 'validated')
    or owner_id = auth.uid()
    or requested_by = auth.uid()
    or public.is_admin());
create policy "solutions: insert" on public.solutions
  for insert to authenticated with check (
    public.is_admin()
    or (visibility = 'private' and owner_id = auth.uid() and source <> 'claude'));
create policy "solutions: update" on public.solutions
  for update to authenticated
  using (public.is_admin() or (visibility = 'private' and owner_id = auth.uid()))
  with check (public.is_admin() or (visibility = 'private' and owner_id = auth.uid() and source <> 'claude'));
create policy "solutions: delete" on public.solutions
  for delete to authenticated using (public.is_admin() or (visibility = 'private' and owner_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Documents: same visibility rules as solutions.
-- ---------------------------------------------------------------------------
create policy "documents: read" on public.documents
  for select to authenticated using (visibility = 'shared' or owner_id = auth.uid() or public.is_admin());
create policy "documents: insert" on public.documents
  for insert to authenticated with check (
    public.is_admin() or (visibility = 'private' and owner_id = auth.uid()));
create policy "documents: update" on public.documents
  for update to authenticated
  using (public.is_admin() or (visibility = 'private' and owner_id = auth.uid()))
  with check (public.is_admin() or (visibility = 'private' and owner_id = auth.uid()));
create policy "documents: delete" on public.documents
  for delete to authenticated using (public.is_admin() or (visibility = 'private' and owner_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Hints: readable when the exercise is; written by the worker (or the admin).
-- ---------------------------------------------------------------------------
create policy "hints: read" on public.hints
  for select to authenticated using (
    exists (select 1 from public.exercises e where e.id = exercise_id
            and (e.status = 'validated' or public.is_admin())));
create policy "hints: admin write" on public.hints
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- Strictly personal tables: user_files, attempts, chat_threads.
-- ---------------------------------------------------------------------------
create policy "user_files: own" on public.user_files
  for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "attempts: own" on public.attempts
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "chat_threads: own" on public.chat_threads
  for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Chat messages: users read their threads' messages and only post 'user' messages.
revoke update on public.chat_messages from authenticated;
create policy "chat_messages: read own threads" on public.chat_messages
  for select to authenticated using (
    exists (select 1 from public.chat_threads t where t.id = thread_id and t.user_id = auth.uid()));
create policy "chat_messages: post in own threads" on public.chat_messages
  for insert to authenticated with check (
    role = 'user'
    and exists (select 1 from public.chat_threads t where t.id = thread_id and t.user_id = auth.uid()));
create policy "chat_messages: delete own threads" on public.chat_messages
  for delete to authenticated using (
    exists (select 1 from public.chat_threads t where t.id = thread_id and t.user_id = auth.uid()));

-- ---------------------------------------------------------------------------
-- Jobs: users only choose type and payload; status, priority and results are the
-- worker's business. Users may queue hint, solution and chat jobs; the admin any type.
-- ---------------------------------------------------------------------------
revoke insert, update, delete on public.jobs from authenticated;
grant insert (type, payload) on public.jobs to authenticated;

create policy "jobs: read own or admin" on public.jobs
  for select to authenticated using (created_by = auth.uid() or public.is_admin());
create policy "jobs: queue" on public.jobs
  for insert to authenticated with check (
    created_by = auth.uid()
    and (type in ('hint', 'solution', 'chat') or public.is_admin()));
