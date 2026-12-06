#!/usr/bin/env python3
"""Configure the Supabase project through the Management API.

- stores SIGNUP_CODE (hashed) with public.set_signup_code();
- Auth: no email confirmation (logins are usernames), "before user created" hook on,
  site URL / redirect URLs for GitHub Pages.

Reads ~/.config/annales-tsi/.env. Never prints secrets.
Usage: python3 scripts/supabase-setup.py [--code-only | --auth-only]
"""
import json
import os
import sys
import urllib.request

ENV_FILE = os.path.expanduser("~/.config/annales-tsi/.env")
SITE_URL = "https://sneaqix.github.io/annales-tsi/"


def load_env():
    env = {}
    with open(ENV_FILE, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip()
    return env


def api(env, method, path, body=None):
    req = urllib.request.Request(
        f"https://api.supabase.com/v1/projects/{env['SUPABASE_PROJECT_REF']}{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {env['SUPABASE_ACCESS_TOKEN']}",
            "Content-Type": "application/json",
            "User-Agent": "annales-tsi-setup",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} failed: HTTP {e.code} {e.read().decode()[:500]}")


def sql(env, query, params=None):
    body = {"query": query}
    if params is not None:
        body["parameters"] = params
    return api(env, "POST", "/database/query", body)


def set_code(env):
    code = env.get("SIGNUP_CODE", "")
    if len(code) < 6:
        sys.exit("SIGNUP_CODE must have at least 6 characters")
    sql(env, "select public.set_signup_code($1)", [code])
    n = sql(env, "select count(*) as n from public.signup_codes where active")
    print(f"signup code stored (hashed), active codes: {n[0]['n']}")


def configure_auth(env):
    api(env, "PATCH", "/config/auth", {
        "site_url": SITE_URL,
        "uri_allow_list": f"{SITE_URL}**,http://localhost:5173/**",
        "mailer_autoconfirm": True,
        "external_email_enabled": True,
        "disable_signup": False,
        "password_min_length": 8,
        "hook_before_user_created_enabled": True,
        "hook_before_user_created_uri": "pg-functions://postgres/public/hook_before_user_created",
    })
    cfg = api(env, "GET", "/config/auth")
    keys = ["site_url", "mailer_autoconfirm", "hook_before_user_created_enabled",
            "hook_before_user_created_uri", "password_min_length"]
    print("auth config:", json.dumps({k: cfg.get(k) for k in keys}, ensure_ascii=False))


if __name__ == "__main__":
    env = load_env()
    if "--auth-only" not in sys.argv:
        set_code(env)
    if "--code-only" not in sys.argv:
        configure_auth(env)
