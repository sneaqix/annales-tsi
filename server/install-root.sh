#!/bin/bash
# One-time setup that needs root, for the Annales TSI services. Safe to run again.
# Usage: sudo bash ~/annales-tsi/server/install-root.sh
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Lance-moi avec : sudo bash $0"; exit 1; }
USER_NAME=louison
step() { echo; echo "=== $* ==="; }

step "1. Dossier des PDF : /srv/annales"
install -d -m 750 -o "$USER_NAME" -g "$USER_NAME" /srv/annales
ls -ld /srv/annales

step "2. Services utilisateur lancés au démarrage, même sans session ouverte"
loginctl enable-linger "$USER_NAME"
loginctl show-user "$USER_NAME" -p Linger

step "3. Tailscale (dépôt officiel Debian)"
if ! command -v tailscale >/dev/null; then
  . /etc/os-release
  curl -fsSL "https://pkgs.tailscale.com/stable/debian/${VERSION_CODENAME}.noarmor.gpg" \
    -o /usr/share/keyrings/tailscale-archive-keyring.gpg
  curl -fsSL "https://pkgs.tailscale.com/stable/debian/${VERSION_CODENAME}.tailscale-keyring.list" \
    -o /etc/apt/sources.list.d/tailscale.list
  apt-get update
  apt-get install -y tailscale
fi
systemctl enable --now tailscaled
tailscale version | head -1

step "4. Connexion à ton compte Tailscale"
if tailscale status >/dev/null 2>&1; then
  echo "Déjà connecté."
else
  echo "Ouvre le lien qui va s'afficher, connecte-toi, puis reviens ici."
  tailscale up --hostname=annales
fi
# Lets $USER_NAME manage serve/funnel without sudo.
tailscale set --operator="$USER_NAME"

echo
echo "Terminé. Reviens dans Claude Code et dis que c'est fait."
