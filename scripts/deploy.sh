#!/usr/bin/env bash
# Veröffentlicht Bookly – Privates Lesezimmer auf lireo.de/bookly.
# Unter Windows in Git Bash ausführen:
#   bash scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
CFG="scripts/zugang.txt"

[ -f "$CFG" ] || { echo "FEHLT: Konfigurationsdatei $CFG"; exit 2; }

val() { { grep -iE "^$1:" "$CFG" || true; } | head -1 | tr -d '\r' | sed -E "s/^[^:]+:[[:space:]]*//; s/[[:space:]]+$//"; }
HOST="$(val SSH-Host)"; USER_="$(val SSH-Benutzer)"; DEST="$(val Zielordner)"
[ -n "$HOST" ] && [ -n "$USER_" ] && [ -n "$DEST" ] || { echo "FEHLT: SSH-Host / SSH-Benutzer / Zielordner in $CFG"; exit 2; }
PORT="$(val SSH-Port)"; PORT="${PORT:-22}"
KEY="$(val SSH-Key)"
if [ -z "$KEY" ]; then
  KEY="$HOME/.ssh/toobo_deploy"
fi
KEY="${KEY/#\~/$HOME}"
SSH_OPTS=(-p "$PORT" -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -o ConnectTimeout=20)

echo "== 1/5 Testen & PHP-Syntax prüfen"
if command -v php >/dev/null 2>&1; then
  php tests/run_tests.php >/dev/null || { echo "PHP-Tests fehlgeschlagen – Abbruch"; php tests/run_tests.php; exit 1; }
  while IFS= read -r f; do
    php -l "$f" >/dev/null || { echo "PHP-Syntaxfehler in $f – Abbruch"; exit 1; }
  done < <(find . -maxdepth 4 -name '*.php' -not -path './tests/*' -not -path './router.php')
fi

echo "== 2/5 SSH-Verbindung prüfen"
[ -f "$KEY" ] || { echo "FEHLT: SSH-Key $KEY"; exit 2; }
ssh "${SSH_OPTS[@]}" "$USER_@$HOST" true || { echo "SSH-Anmeldung mit $KEY fehlgeschlagen"; exit 1; }

echo "== 3/5 Paket schnüren"
TMPDIR_PKG="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_PKG"' EXIT
PKG="$TMPDIR_PKG/bookly.tgz"
tar -czf "$PKG" -C "$ROOT" \
  --exclude='./.git' \
  --exclude='./.github' \
  --exclude='./.gitignore' \
  --exclude='./android' \
  --exclude='./VERSION' \
  --exclude='./README.md' \
  --exclude='./tests' \
  --exclude='./scripts' \
  --exclude='./router.php' \
  --exclude='./config.php' \
  --exclude='./storage/bookly.sqlite' \
  --exclude='./storage/bookly.sqlite-*' \
  --exclude='./storage/books' \
  --exclude='./storage/covers' \
  --exclude='./storage/tmp' \
  .
echo "   Paketgröße: $(du -h "$PKG" | cut -f1)"

echo "== 4/5 Hochladen & auspacken"
scp -P "$PORT" -i "$KEY" -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o BatchMode=yes -q "$PKG" "$USER_@$HOST:bookly-release.tgz"
ssh "${SSH_OPTS[@]}" "$USER_@$HOST" "set -e
  PARENT=\$(dirname '$DEST')
  test -d \"\$PARENT\" || { echo \"FEHLER: Basisordner \$PARENT fehlt auf dem Server\" >&2; rm -f ~/bookly-release.tgz; exit 1; }
  mkdir -p '$DEST' && cd '$DEST'
  rm -rf assets
  tar -xzf ~/bookly-release.tgz --no-same-owner
  rm -f ~/bookly-release.tgz
  mkdir -p storage/books storage/covers storage/tmp storage/taste-profiles"

echo "== 5/5 Live-Prüfung"
URL="$(val URL)"; URL="${URL:-https://lireo.de/bookly/}"
URL_BASE="${URL%/}"

CODE="$(curl -s -o /dev/null -w '%{http_code}' -L "$URL")"
echo "   $URL -> HTTP $CODE"
[ "$CODE" = 200 ] || { echo "WARNUNG: Seite antwortet nicht mit 200"; exit 1; }

API_RESP="$(curl -s -w '\n%{http_code}' -L "$URL_BASE/api/auth/status")"
API_CODE="$(printf '%s\n' "$API_RESP" | tail -n 1)"
API_BODY="$(printf '%s\n' "$API_RESP" | sed '$d')"
echo "   $URL_BASE/api/auth/status -> HTTP $API_CODE $API_BODY"
[ "$API_CODE" = 200 ] && printf '%s' "$API_BODY" | grep -q '"csrf_token"' || { echo "WARNUNG: API-Statuscheck fehlgeschlagen"; exit 1; }

STORAGE_CODE="$(curl -s -o /dev/null -w '%{http_code}' -L "$URL_BASE/storage/bookly.sqlite")"
echo "   $URL_BASE/storage/bookly.sqlite -> HTTP $STORAGE_CODE (erwartet 403)"
[ "$STORAGE_CODE" = 403 ] || { echo "WARNUNG: storage/ nicht mit HTTP 403 geschützt (erhalten: $STORAGE_CODE)"; exit 1; }

APP_CODE="$(curl -s -o /dev/null -w '%{http_code}' -L "$URL_BASE/app/Bootstrap.php")"
echo "   $URL_BASE/app/Bootstrap.php -> HTTP $APP_CODE (erwartet 403)"
[ "$APP_CODE" = 403 ] || { echo "WARNUNG: app/ nicht mit HTTP 403 geschützt (erhalten: $APP_CODE)"; exit 1; }

echo "Fertig: Bookly ist veröffentlicht unter $URL"
