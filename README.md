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
| `server/` | (step 2+) file server and worker running on the home server |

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
