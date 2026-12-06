-- Annales TSI: search. French full text (accent-insensitive) + semantic search (pgvector,
-- bge-m3 embeddings computed by the home server), combined by reciprocal rank fusion.

create extension if not exists unaccent with schema extensions;

-- French stemming after removing accents: "derivee" finds "dérivée".
create text search configuration public.fr (copy = pg_catalog.french);
alter text search configuration public.fr
  alter mapping for hword, hword_part, word with extensions.unaccent, french_stem;

create or replace function public.exercise_fts(p_title text, p_statement text, p_notions text[])
returns tsvector language sql immutable parallel safe set search_path = '' as $$
  select setweight(to_tsvector('public.fr'::regconfig, coalesce(p_title, '')), 'A')
      || setweight(to_tsvector('public.fr'::regconfig, coalesce(array_to_string(p_notions, ' '), '')), 'A')
      || setweight(to_tsvector('public.fr'::regconfig, coalesce(p_statement, '')), 'B');
$$;

-- Rebuild the generated column with the new configuration.
alter table public.exercises drop column fts;
alter table public.exercises add column fts tsvector
  generated always as (public.exercise_fts(title, statement_latex, notions)) stored;
create index exercises_fts_idx on public.exercises using gin (fts);

-- Embeddings: which model produced them, and when. Cleared when the text changes.
alter table public.exercises
  add column embedding_model text,
  add column embedded_at timestamptz;

create or replace function public.exercises_clear_embedding() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.title is distinct from old.title or new.statement_latex is distinct from old.statement_latex
     or new.notions is distinct from old.notions or new.chapter_id is distinct from old.chapter_id then
    new.embedding := null;
    new.embedding_model := null;
    new.embedded_at := null;
  end if;
  return new;
end $$;
create trigger exercises_clear_embedding before update on public.exercises
  for each row execute function public.exercises_clear_embedding();

-- Hybrid search. Runs with the caller's rights (security invoker): RLS keeps drafts and
-- other people's attempts out. Without query text, lists the filtered exercises.
create or replace function public.search_exercises(
  p_query text default null,
  p_embedding extensions.vector(1024) default null,
  p_banks text[] default null,
  p_year_min int default null,
  p_year_max int default null,
  p_subjects text[] default null,
  p_chapters bigint[] default null,
  p_notions text[] default null,
  p_difficulty_min int default null,
  p_difficulty_max int default null,
  p_kinds text[] default null,
  p_my_status text[] default null,          -- 'todo', 'success', 'fail', 'review', 'none'
  p_include_drafts boolean default false,
  p_limit int default 30,
  p_offset int default 0,
  p_max_distance float default 0.6          -- cosine distance cut-off for semantic matches
)
returns table (
  id bigint, exam_id bigint, number smallint, title text, preview text, page_range text,
  subject_code text, chapter_id bigint, notions text[], difficulty smallint, status text,
  bank_code text, year smallint, epreuve_label text, exam_kind text, my_status text,
  score double precision, text_rank real, semantic_distance double precision, total_count bigint
)
language plpgsql stable security invoker set search_path = public, extensions as $$
declare
  tsq tsquery := case when coalesce(trim(p_query), '') = '' then null
                      else websearch_to_tsquery('public.fr', p_query) end;
begin
  return query
  with base as (
    select e.id, e.exam_id, e.number, e.title, e.statement_latex, e.page_range, e.subject_code, e.chapter_id,
           e.notions, e.difficulty, e.status, e.fts, e.embedding,
           x.bank_code, x.year, x.epreuve_label, x.kind as exam_kind, a.status as my_status
      from exercises e
      join exams x on x.id = e.exam_id
      left join attempts a on a.exercise_id = e.id and a.user_id = auth.uid()
     where (p_include_drafts or e.status = 'validated')
       and (p_banks is null or x.bank_code = any (p_banks))
       and (p_year_min is null or x.year >= p_year_min)
       and (p_year_max is null or x.year <= p_year_max)
       and (p_subjects is null or e.subject_code = any (p_subjects))
       and (p_chapters is null or e.chapter_id = any (p_chapters))
       and (p_notions is null or e.notions && p_notions)
       and (p_difficulty_min is null or e.difficulty >= p_difficulty_min)
       and (p_difficulty_max is null or e.difficulty <= p_difficulty_max)
       and (p_kinds is null or x.kind = any (p_kinds))
       and (p_my_status is null or coalesce(a.status, 'none') = any (p_my_status))
  ),
  by_text as (
    select b.id, ts_rank_cd(b.fts, tsq, 32) as rank,
           row_number() over (order by ts_rank_cd(b.fts, tsq, 32) desc) as r
      from base b
     where tsq is not null and b.fts @@ tsq
     order by rank desc limit 200
  ),
  by_meaning as (
    select b.id, (b.embedding <=> p_embedding) as dist,
           row_number() over (order by b.embedding <=> p_embedding) as r
      from base b
     where p_embedding is not null and b.embedding is not null
       and (b.embedding <=> p_embedding) <= p_max_distance
     order by dist limit 200
  ),
  fused as (
    select coalesce(t.id, m.id) as id,
           coalesce(1.0 / (60 + t.r), 0) + coalesce(1.0 / (60 + m.r), 0) as score,
           t.rank as text_rank, m.dist as semantic_distance
      from by_text t full join by_meaning m on m.id = t.id
  ),
  hits as (
    select b.*, f.score, f.text_rank, f.semantic_distance
      from base b
      left join fused f on f.id = b.id
     where (tsq is null and p_embedding is null) or f.id is not null
  )
  select h.id, h.exam_id, h.number, h.title, left(h.statement_latex, 700), h.page_range,
         h.subject_code, h.chapter_id, h.notions, h.difficulty, h.status,
         h.bank_code, h.year, h.epreuve_label, h.exam_kind, h.my_status,
         h.score::double precision, h.text_rank, h.semantic_distance::double precision,
         count(*) over ()
    from hits h
   order by h.score desc nulls last, h.year desc, h.bank_code, h.epreuve_label, h.number
   limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0);
end $$;

revoke execute on function public.search_exercises from public, anon;
grant execute on function public.search_exercises to authenticated, service_role;

-- Notions in use, for autocompletion (validated exercises only for members, through RLS).
create or replace function public.notion_counts(p_subject text default null)
returns table (notion text, n bigint)
language sql stable security invoker set search_path = public as $$
  select x.notion, count(*) from exercises e, unnest(e.notions) as x(notion)
   where (p_subject is null or e.subject_code = p_subject)
   group by x.notion order by count(*) desc, x.notion limit 500;
$$;
revoke execute on function public.notion_counts from public, anon;
grant execute on function public.notion_counts to authenticated, service_role;
