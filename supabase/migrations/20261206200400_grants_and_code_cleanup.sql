-- Annales TSI: explicit table privileges and signup code cleanup.

-- New Supabase projects no longer grant table privileges to API roles by default.
-- Privileges below are the outer limit; RLS policies decide which rows are reachable.
grant usage on schema public to authenticated;

grant select on public.profiles to authenticated;   -- update (username) granted earlier

grant select, insert, update, delete on
  public.app_settings, public.subjects, public.banks, public.chapters, public.exams,
  public.exercises, public.hints, public.solutions, public.documents,
  public.user_files, public.attempts, public.chat_threads
  to authenticated;

grant select, insert, delete on public.chat_messages to authenticated;

grant select on public.jobs to authenticated;        -- insert (type, payload) granted earlier

-- Auth writes user metadata again with an UPDATE right after the INSERT, so the signup
-- code must be stripped on update as well.
create or replace function internal.strip_signup_code() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.raw_user_meta_data ? 'signup_code' then
    new.raw_user_meta_data := new.raw_user_meta_data - 'signup_code';
  end if;
  return new;
end $$;

drop trigger if exists annales_strip_signup_code on auth.users;
create trigger annales_strip_signup_code before update on auth.users
  for each row execute function internal.strip_signup_code();

update auth.users set raw_user_meta_data = raw_user_meta_data - 'signup_code'
  where raw_user_meta_data ? 'signup_code';
