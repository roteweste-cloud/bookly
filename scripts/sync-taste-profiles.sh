#!/usr/bin/env bash
# Synchronisiert alle Benutzer-Geschmacks-Markdown-Dateien (.md) vom Bookly-Server
# in den lokalen Romane-Ordner.
# Aufruf: bash scripts/sync-taste-profiles.sh "/c/Pfad/zu/Romane"
set -euo pipefail
cd "$(dirname "$0")/.."
CFG="scripts/zugang.txt"
[ -f "$CFG" ] || { echo "FEHLT: $CFG"; exit 2; }

val() { { grep -iE "^$1:" "$CFG" || true; } | head -1 | tr -d '\r' | sed -E "s/^[^:]+:[[:space:]]*//; s/[[:space:]]+$//"; }
HOST="$(val SSH-Host)"; USER_="$(val SSH-Benutzer)"; DEST="$(val Zielordner)"
PORT="$(val SSH-Port)"; PORT="${PORT:-22}"
KEY="$(val SSH-Key)"; KEY="${KEY:-$HOME/.ssh/toobo_deploy}"; KEY="${KEY/#\~/$HOME}"
TARGET="${1:-$(val Romane-Ordner)}"

[ -n "$TARGET" ] || { echo "Bitte Zielordner übergeben oder 'Romane-Ordner:' in scripts/zugang.txt eintragen."; exit 2; }
mkdir -p "$TARGET"

scp -P "$PORT" -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new \
  "$USER_@$HOST:$DEST/storage/taste-profiles/*.md" "$TARGET/"
echo "Fertig: Geschmacksprofile nach $TARGET synchronisiert."
