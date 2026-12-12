# Annales TSI

Private training platform for the TSI written exams (CCINP and Centrale-Supélec banks):
papers and solutions split into tagged exercises, LaTeX rendered with KaTeX.
Signup requires a secret code.

## Layout

| Path | What |
|---|---|
| `web/` | Site: Vite + React + TypeScript, deployed to GitHub Pages by `.github/workflows/deploy.yml` |
| `supabase/migrations/` | Database schema, row level security, signup hook, reference data (chapters from the 2021 TSI programmes) |
| `scripts/supabase-setup.py` | Stores the hashed signup code and configures Supabase Auth (Management API) |
| `scripts/test-auth-rls.py` | End-to-end checks of signup and RLS against the real project (creates and deletes `test-*` accounts) |
| `scripts/collect/collect_official.py` | Downloads official TSI papers and jury reports (CCINP, Centrale-Supélec) into `/srv/annales` and fills `exams`; polite, idempotent |
| `server/file-server/` | PDF file server on the home server (JWT + RLS checks), exposed with Tailscale Funnel |
| `server/worker/` | Worker: runs `jobs` with Claude Code headless (`claude -p`, sandboxed). Extraction: PDF text layer extracted locally (pdftotext), images only for unreadable pages; settings in `server/worker/config.json` (model: `sonnet`) |
| `server/systemd/` | systemd *user* units; `server/install-root.sh` is the one-time root setup |

## Secrets

All secrets live in `~/.config/annales-tsi/.env` on the home server (mode 600), see `.env.example`.
The secret key and the access token never leave that machine. `web/src/config.ts` only holds the
publishable key, which is public by design: access control is done by RLS.

## Common tasks

```sh
# apply new migrations
set -a; . ~/.config/annales-tsi/.env; set +a
npx supabase db push --remote -p "$SUPABASE_DB_PASSWORD"

# change the signup code: edit SIGNUP_CODE in the .env, then
python3 scripts/supabase-setup.py --code-only

# checks
python3 scripts/test-auth-rls.py

# site in development
cd web && npm install && npm run dev   # http://localhost:5173/annales-tsi/
```

## Home server (Debian)

- PDFs: `/srv/annales/<bank>/<year>/<epreuve>/`, paths stored relative to `/srv/annales`.
- File server: `systemctl --user status annales-files`, logs `journalctl --user -u annales-files -f`
  (only problems: add `-p warning`). Starts at boot without a session (lingering).
- Public URL: https://annales.tail49bd5a.ts.net (Tailscale Funnel → 127.0.0.1:8787),
  see `tailscale funnel status`. The service publishes it in `app_settings.file_server_url`.
- Collect papers: `python3 scripts/collect/collect_official.py --dry-run`, then without `--dry-run`
  (`--years 2018-2026 --subjects maths,physique-chimie` by default). Safe to run again.
- Older papers (CCINP before 2014, Centrale before 2018, no official page): `python3 scripts/collect/collect_wikiprepa.py --dry-run`,
  then without `--dry-run` (`--years 2000-2017` by default). Maths and physique/chimie papers from wikiprepa.fr,
  source kept in `exams.source_url` and `exams.notes`; papers that already have a PDF are left alone.
  Queues a night extraction for every collected paper without exercises (`--no-queue` to skip).
- Upload: `POST /upload/document` (admin page); shared documents need the admin, private ones go
  to `private/<user id>/` and are visible to their owner only.
- Worker: `systemctl --user status annales-worker`, logs `journalctl --user -u annales-worker -f`.
  Model and PDF thresholds: `server/worker/config.json` (restart after a change). Night window and papers
  per night: `app_settings.extract_window` (default 1 h - 7 h Europe/Paris, 6 per night). The admin page's
  "Extraire" button queues a job with `{"now": true}`, which skips the window. "Extraire tout de suite N sujets"
  (worker v6) sets `app_settings.extract_now = {"remaining": N}`: the worker then takes the next N queued
  extraction jobs at once, whatever the hour, and counts the request down (papers not queued yet get a `{"now": true}` job).
  With an older worker, the admin page instead opens the night window from the current hour (saved in
  `app_settings.extract_boost`) and puts it back once N papers have been taken, while the page is open.
  Claude runs with: read only inside its temp folder, write only in `out/`, no shell, no web, no MCP,
  no project settings, and an environment without the secrets. Failed working folders are kept in
  `~/.cache/annales-worker/failed/<job id>`.
- Figures (worker v4): before calling Claude, `server/worker/figures.mjs` finds the drawings of each page with
  poppler only (gray render, words of the text layer and long rules erased, remaining ink grouped into blocks,
  nearby short labels added) and crops them at 200 dpi as `fig-pNN-K.png`. Claude looks at each crop, places
  the real figures as `![Figure 3 : légende](fig-p07-1.png)` and leaves out tables, frames and logos. The
  worker uploads them to the public Storage bucket `figures` (created by the worker on first use) as
  `exam-<id>/<hash>.png` and writes `figures/exam-<id>/<hash>.png` in the Markdown; the site turns that into
  the public URL. Unused files of an exam are removed after each run. Settings: `figures` in `config.json`
  (`"enabled": false` to go back to placeholder lines). Scanned pages are skipped.
- Papers extracted before v4 have placeholder lines (`> **[Figure 3, page 7]** …`). The admin button
  "Ajouter les schémas aux sujets déjà extraits" queues `{"exam_id": …, "figures_only": true}` jobs (night
  window): Claude only says which crop replaces which line, the worker changes those lines and nothing else,
  validated exercises included. Hint and solution jobs copy the figures next to `exercice.md` for Claude.
- Embeddings: Ollama as a user service (`annales-ollama`, CPU, installed in `~/.local/opt/ollama`),
  model `hf.co/gpustack/bge-m3-GGUF:Q8_0` (bge-m3 quantised to 8 bits: this CPU has AVX but no F16C,
  float16 weights ran ~6x slower). The worker indexes title + chapter + notions + first 500 characters of
  each exercise (~4 s each) and gives way to search queries (10 min quiet period). The file server's
  `POST /embed` encodes queries (~0.3 s). Search: SQL function `search_exercises` (French full text without
  accents + pgvector, reciprocal rank fusion); without the PC the site falls back to full text.
- Training jobs (`hint`, `solution`) are created from the exercise page and run at any hour, before
  extraction jobs. Hints: 3 levels generated at once and cached for everyone. Generated solutions are
  shared at once with the "Généré par Claude, à vérifier" banner (no duplicate generation). A trigger on
  `jobs` refuses duplicates, unknown exercises and requests over `app_settings.job_daily_limits`
  (default 20 hint requests and 5 solutions per user per day; the admin has no limit).
- After changing server code: `systemctl --user restart annales-files`.
- Tests: `cd server && npm test` (local) or
  `FILES_TEST_PUBLIC_URL=https://annales.tail49bd5a.ts.net npm test` (through the funnel).
