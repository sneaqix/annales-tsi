-- Annales TSI: private rows are visible to their owner only, the admin included.
-- The admin manages shared content; nobody else can read or touch someone's private files.

drop policy "solutions: read" on public.solutions;
drop policy "solutions: insert" on public.solutions;
drop policy "solutions: update" on public.solutions;
drop policy "solutions: delete" on public.solutions;

create policy "solutions: read" on public.solutions
  for select to authenticated using (
    (visibility = 'shared' and (status = 'validated' or public.is_admin() or requested_by = auth.uid()))
    or (visibility = 'private' and owner_id = auth.uid()));
create policy "solutions: insert" on public.solutions
  for insert to authenticated with check (
    (visibility = 'shared' and public.is_admin())
    or (visibility = 'private' and owner_id = auth.uid() and source <> 'claude'));
create policy "solutions: update" on public.solutions
  for update to authenticated
  using ((visibility = 'shared' and public.is_admin()) or (visibility = 'private' and owner_id = auth.uid()))
  with check ((visibility = 'shared' and public.is_admin())
              or (visibility = 'private' and owner_id = auth.uid() and source <> 'claude'));
create policy "solutions: delete" on public.solutions
  for delete to authenticated
  using ((visibility = 'shared' and public.is_admin()) or (visibility = 'private' and owner_id = auth.uid()));

drop policy "documents: read" on public.documents;
drop policy "documents: insert" on public.documents;
drop policy "documents: update" on public.documents;
drop policy "documents: delete" on public.documents;

create policy "documents: read" on public.documents
  for select to authenticated using (visibility = 'shared' or owner_id = auth.uid());
create policy "documents: insert" on public.documents
  for insert to authenticated with check (
    (visibility = 'shared' and public.is_admin() and owner_id is null)
    or (visibility = 'private' and owner_id = auth.uid()));
create policy "documents: update" on public.documents
  for update to authenticated
  using ((visibility = 'shared' and public.is_admin()) or (visibility = 'private' and owner_id = auth.uid()))
  with check ((visibility = 'shared' and public.is_admin() and owner_id is null)
              or (visibility = 'private' and owner_id = auth.uid()));
create policy "documents: delete" on public.documents
  for delete to authenticated
  using ((visibility = 'shared' and public.is_admin()) or (visibility = 'private' and owner_id = auth.uid()));
