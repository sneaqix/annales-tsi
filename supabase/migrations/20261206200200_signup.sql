-- Annales TSI: signup with a secret code, as on the flashcards site.
-- The account login is a username; the browser turns it into username@comptes.annales-tsi.fr.
--
-- Checks, all server-side:
--   1. public.check_signup_code()   : RPC used by the form for a clear error message.
--   2. public.hook_before_user_created: Supabase Auth hook, rejects the signup cleanly.
--   3. trigger on auth.users        : same check again (in case the hook is disabled),
--                                     strips the code from the stored metadata, creates the profile.

create schema if not exists internal;
revoke all on schema internal from public, anon, authenticated;

-- Returns 'ok', 'invalid' or 'throttled'. More than 30 wrong codes in 10 minutes
-- (all users combined) blocks every attempt until the window passes.
create or replace function internal.verify_signup_code(p_code text, p_record_failure boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  recent integer;
begin
  delete from public.signup_code_failures where at < now() - interval '1 day';
  select count(*) into recent from public.signup_code_failures where at > now() - interval '10 minutes';
  if recent >= 30 then
    return 'throttled';
  end if;
  if exists (select 1 from public.signup_codes c
             where c.active and c.code_hash = extensions.crypt(coalesce(p_code, ''), c.code_hash)) then
    return 'ok';
  end if;
  if p_record_failure then
    insert into public.signup_code_failures default values;
  end if;
  return 'invalid';
end $$;

create or replace function internal.valid_username(p_username text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_username ~ '^[a-z0-9][a-z0-9._-]{2,29}$', false);
$$;

-- 1. RPC for the signup form.
create or replace function public.check_signup_code(p_code text) returns text
language sql security definer set search_path = '' as $$
  select internal.verify_signup_code(trim(p_code), true);
$$;

create or replace function public.username_available(p_username text) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.profiles where username = lower(trim(p_username)));
$$;

revoke execute on function public.check_signup_code(text), public.username_available(text) from public;
grant execute on function public.check_signup_code(text), public.username_available(text) to anon, authenticated;

-- 2. Auth hook "before user created".
create or replace function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(event -> 'user' -> 'user_metadata', '{}'::jsonb);
  uname text := lower(trim(coalesce(meta ->> 'username', '')));
  verdict text;
begin
  verdict := internal.verify_signup_code(trim(coalesce(meta ->> 'signup_code', '')), true);
  if verdict = 'throttled' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 429,
      'message', 'Trop d''essais de code. Réessaie dans quelques minutes.'));
  elsif verdict <> 'ok' then
    return jsonb_build_object('error', jsonb_build_object('http_code', 403,
      'message', 'Code d''inscription incorrect.'));
  end if;
  if not internal.valid_username(uname) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 400,
      'message', 'Pseudo : 3 à 30 caractères (lettres, chiffres, point, tiret).'));
  end if;
  if exists (select 1 from public.profiles where username = uname) then
    return jsonb_build_object('error', jsonb_build_object('http_code', 409,
      'message', 'Ce pseudo est déjà pris.'));
  end if;
  return '{}'::jsonb;
end $$;

revoke execute on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- 3. Triggers on auth.users.
create or replace function internal.before_auth_user_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
begin
  -- Accounts created with the secret key can skip the check by setting app_metadata
  -- (which, unlike user_metadata, cannot be set by a public signup).
  if coalesce(new.raw_app_meta_data ->> 'skip_signup_code', '') <> 'true' then
    if internal.verify_signup_code(trim(coalesce(meta ->> 'signup_code', '')), false) <> 'ok' then
      raise exception 'code d''inscription invalide';
    end if;
  end if;
  -- Never keep the code in clear text.
  new.raw_user_meta_data := meta - 'signup_code';
  return new;
end $$;

create or replace function internal.after_auth_user_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uname text := lower(trim(coalesce(new.raw_user_meta_data ->> 'username', split_part(new.email, '@', 1))));
begin
  if not internal.valid_username(uname) then
    raise exception 'pseudo invalide';
  end if;
  insert into public.profiles (id, username) values (new.id, uname);
  return new;
end $$;

drop trigger if exists annales_before_user_insert on auth.users;
create trigger annales_before_user_insert before insert on auth.users
  for each row execute function internal.before_auth_user_insert();
drop trigger if exists annales_after_user_insert on auth.users;
create trigger annales_after_user_insert after insert on auth.users
  for each row execute function internal.after_auth_user_insert();

-- Admin tool: replace the signup code (old ones are deactivated).
create or replace function public.set_signup_code(p_code text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- Note: inside a security definer function current_user is the owner, so test session_user.
  if not public.is_admin()
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role'
     and session_user not in ('postgres', 'supabase_admin') then
    raise exception 'réservé à l''administrateur';
  end if;
  if length(trim(coalesce(p_code, ''))) < 6 then
    raise exception 'code trop court (6 caractères minimum)';
  end if;
  update public.signup_codes set active = false where active;
  insert into public.signup_codes (code_hash, label)
    values (extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)), 'code commun');
end $$;
revoke execute on function public.set_signup_code(text) from public, anon;
grant execute on function public.set_signup_code(text) to authenticated;
