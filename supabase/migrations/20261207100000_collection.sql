-- Annales TSI: columns and rules for collecting official papers and importing documents.

-- Exams: keep where the report came from and fingerprints to detect duplicates.
alter table public.exams
  add column report_source_url text,
  add column pdf_sha256 text,
  add column report_sha256 text;

-- One shared vocabulary of sources for documents and solutions.
alter table public.solutions drop constraint solutions_source_check;
alter table public.solutions add constraint solutions_source_check check (source in
  ('official', 'ups', 'upsti', 'prof', 'doc_solus', 'cahier_de_prepa', 'claude', 'me', 'other'));

alter table public.documents
  add column sha256 text,
  add column size_bytes bigint,
  add column uploaded_by uuid references auth.users on delete set null default auth.uid();
alter table public.documents add constraint documents_source_check check (source in
  ('official', 'ups', 'upsti', 'prof', 'doc_solus', 'cahier_de_prepa', 'me', 'other'));
-- Every imported document says where it comes from: an author or a URL.
alter table public.documents add constraint documents_attribution_check
  check (source = 'official' or coalesce(trim(author), '') <> '' or coalesce(trim(source_url), '') <> '');

-- Paid material is never shared.
alter table public.documents add constraint documents_paid_private_check
  check (source <> 'doc_solus' or visibility = 'private');
alter table public.solutions add constraint solutions_paid_private_check
  check (source <> 'doc_solus' or visibility = 'private');

create index on public.documents (sha256);
