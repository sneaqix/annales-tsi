-- Annales TSI: job queue support for the home-server worker, and settings for night batches.

-- Night window for extraction jobs (Europe/Paris), editable by the admin.
insert into public.app_settings (key, value) values
  ('extract_window', '{"start_hour": 1, "end_hour": 7, "per_night": 6, "timezone": "Europe/Paris"}'::jsonb)
on conflict (key) do nothing;

-- A solution extracted from an imported document remembers where it comes from.
alter table public.solutions add column document_id bigint references public.documents on delete set null;
create index on public.solutions (document_id);

-- At most one active extraction per exam and per document.
create unique index jobs_one_active_extract_per_exam on public.jobs ((payload ->> 'exam_id'))
  where type = 'extract' and status in ('queued', 'running') and payload ? 'exam_id';
create unique index jobs_one_active_extract_per_document on public.jobs ((payload ->> 'document_id'))
  where type = 'extract' and status in ('queued', 'running') and payload ? 'document_id';

-- Atomically takes the next job for the worker. p_only_now: only jobs flagged {"now": true}
-- (used outside the night window or once the nightly quota is reached).
create or replace function public.claim_job(p_types text[], p_only_now boolean default false)
returns setof public.jobs language sql security definer set search_path = '' as $$
  update public.jobs j
     set status = 'running', locked_at = now(), tries = j.tries + 1, error = null
   where j.id = (
     select id from public.jobs
      where status = 'queued' and type = any (p_types) and run_after <= now()
        and (not p_only_now or payload ->> 'now' = 'true')
      order by priority desc, id
      for update skip locked
      limit 1)
  returning j.*;
$$;

-- Jobs left 'running' by a worker that died are put back in the queue (3 tries at most).
create or replace function public.requeue_stale_jobs(p_older_than interval default interval '90 minutes')
returns integer language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  update public.jobs set status = 'error', error = 'abandonné après 3 essais', locked_at = null
   where status = 'running' and locked_at < now() - p_older_than and tries >= 3;
  update public.jobs set status = 'queued', locked_at = null
   where status = 'running' and locked_at < now() - p_older_than and tries < 3;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.claim_job(text[], boolean), public.requeue_stale_jobs(interval) from public, anon, authenticated;
grant execute on function public.claim_job(text[], boolean), public.requeue_stale_jobs(interval) to service_role;

-- The worker listens to new jobs; the site follows its own jobs.
alter publication supabase_realtime add table public.jobs;
