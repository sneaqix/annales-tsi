#!/usr/bin/env python3
"""End-to-end checks of signup and row level security against the real project.

Creates throwaway accounts named test-*, checks what they can and cannot do, then
deletes them. Reads ~/.config/annales-tsi/.env and never prints secrets.
Usage: python3 scripts/test-auth-rls.py
"""
import json
import os
import secrets
import sys
import urllib.request

ENV_FILE = os.path.expanduser("~/.config/annales-tsi/.env")
EMAIL_DOMAIN = "comptes.annales-tsi.fr"


def load_env():
    env = {}
    with open(ENV_FILE, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


ENV = load_env()
BASE = f"https://{ENV['SUPABASE_PROJECT_REF']}.supabase.co"
results = []


def call(method, path, body=None, token=None, key=None, headers=None):
    h = {"apikey": key or ENV["SUPABASE_PUBLISHABLE_KEY"], "Content-Type": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    h.update(headers or {})
    req = urllib.request.Request(BASE + path, method=method, headers=h,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw.decode()


def check(name, ok):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name)


def signup(username, code):
    return call("POST", "/auth/v1/signup", {
        "email": f"{username}@{EMAIL_DOMAIN}", "password": "motdepasse-test",
        "data": {"username": username, "signup_code": code}})


def mgmt_sql(query):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{ENV['SUPABASE_PROJECT_REF']}/database/query",
        method="POST", data=json.dumps({"query": query}).encode(),
        headers={"Authorization": f"Bearer {ENV['SUPABASE_ACCESS_TOKEN']}",
                 "Content-Type": "application/json", "User-Agent": "annales-tsi-tests"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def main():
    suffix = secrets.token_hex(3)
    user_a, user_b = f"test-a-{suffix}", f"test-b-{suffix}"
    created = []
    try:
        st, d = signup(f"test-x-{suffix}", "mauvais-code")
        check("wrong code is refused with a clear message",
              st == 403 and "incorrect" in json.dumps(d, ensure_ascii=False))

        st, d = call("POST", "/rest/v1/rpc/check_signup_code", {"p_code": "mauvais-code"})
        check("check_signup_code says 'invalid' for a wrong code", d == "invalid")
        st, d = call("POST", "/rest/v1/rpc/check_signup_code", {"p_code": ENV["SIGNUP_CODE"]})
        check("check_signup_code says 'ok' for the right code", d == "ok")

        st, d = signup("ab", ENV["SIGNUP_CODE"])
        check("too short username is refused", st == 400)

        st, a = signup(user_a, ENV["SIGNUP_CODE"])
        ok = st == 200 and bool(a.get("access_token"))
        check("right code creates the account and signs in", ok)
        if not ok:
            print(a)
            return
        created.append(a["user"]["id"])
        ta = a["access_token"]
        st, b = signup(user_b, ENV["SIGNUP_CODE"])
        created.append(b["user"]["id"])
        tb = b["access_token"]

        stored = mgmt_sql(f"select raw_user_meta_data ? 'signup_code' as has from auth.users where id = '{created[0]}'")
        check("signup code is not stored in user metadata", stored[0]["has"] is False)

        st, d = call("POST", "/rest/v1/rpc/username_available", {"p_username": user_a})
        check("username_available sees the taken username", d is False)
        st, d = signup(user_a, ENV["SIGNUP_CODE"])
        check("same username cannot sign up twice", st >= 400)

        st, d = call("GET", "/rest/v1/profiles?select=username,is_admin", token=ta)
        check("user reads only their own profile",
              st == 200 and len(d) == 1 and d[0]["username"] == user_a and d[0]["is_admin"] is False)
        st, d = call("PATCH", "/rest/v1/profiles?id=not.is.null", {"is_admin": True}, token=ta)
        check("user cannot make themselves admin", st >= 400)

        st, d = call("GET", "/rest/v1/chapters?select=id", token=ta)
        check("signed-in user reads chapters", st == 200 and len(d) > 50)
        st, d = call("GET", "/rest/v1/chapters?select=id")
        check("anonymous visitor reads nothing", st >= 400 or d == [])
        st, d = call("GET", "/rest/v1/signup_codes?select=*", token=ta)
        check("signup codes are unreadable", st >= 400 or d == [])

        st, d = call("POST", "/rest/v1/exams", {"bank_code": "ccinp", "year": 2024, "subject_code": "maths",
                                                 "epreuve_key": "maths", "epreuve_label": "x"}, token=ta)
        check("non-admin cannot add an exam", st >= 400)
        st, d = call("POST", "/rest/v1/jobs", {"type": "extract"}, token=ta)
        check("non-admin cannot queue an extract job", st >= 400)
        st, d = call("POST", "/rest/v1/jobs", {"type": "hint", "status": "done"}, token=ta)
        check("user cannot set job status", st >= 400)
        st, d = call("POST", "/rest/v1/jobs", {"type": "hint", "payload": {"test": True}}, token=ta,
                     headers={"Prefer": "return=representation"})
        check("user can queue a hint job", st == 201)
        st, d = call("GET", "/rest/v1/jobs?select=id", token=tb)
        check("another user does not see that job", st == 200 and d == [])
        st, d = call("POST", "/rest/v1/rpc/set_signup_code", {"p_code": "piratage"}, token=ta)
        check("non-admin cannot change the signup code", st >= 400)

        st, d = call("POST", "/rest/v1/user_files", {"local_path": "x.pdf", "title": "perso"}, token=ta,
                     headers={"Prefer": "return=representation"})
        check("user adds a private file entry", st == 201)
        st, d = call("GET", "/rest/v1/user_files?select=id", token=tb)
        check("another user cannot see it", st == 200 and d == [])
    finally:
        for uid in created:
            call("DELETE", f"/auth/v1/admin/users/{uid}", key=ENV["SUPABASE_SECRET_KEY"],
                 headers={"Authorization": f"Bearer {ENV['SUPABASE_SECRET_KEY']}"})
        mgmt_sql("delete from public.jobs where payload ? 'test'")
        left = mgmt_sql("select count(*) as n from auth.users where email like 'test-%'")
        print(f"cleanup: {left[0]['n']} test account(s) left")
    print(f"\n{sum(results)}/{len(results)} checks passed")
    sys.exit(0 if all(results) else 1)


if __name__ == "__main__":
    main()
