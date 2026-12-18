#!/usr/bin/env bash
# =============================================================================
#  🧪 NetzBlick – API-Smoke-Test
#  Startet das Backend auf einem freien Port mit temporärem Datenverzeichnis
#  und prüft Login, Demo-Daten, Asset-Anlage, Selbsttest-Scan, KI-Fehlerpfad,
#  Export, Origin-Schutz und Endpunkte. Kein Netz nach außen nötig.
#  Usage: bash harness/test-api.sh
# =============================================================================
# Variablen COOK/BASE werden nur in eval-Strings verwendet.
# shellcheck disable=SC2034
set -Eeuo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(dirname "$HERE")
PY="$ROOT/.venv/bin/python"
if [[ ! -x "$PY" ]]; then
    echo "✘ venv fehlt: $ROOT/.venv (python3 -m venv .venv && .venv/bin/pip install -r app/requirements.txt)" >&2
    exit 1
fi

PORT="${NB_TEST_PORT:-8123}"
TMP=$(mktemp -d /tmp/nb-api.XXXXXX)
COOK="$TMP/cookies.txt"
PASSED=0; FAILED=0
pass() { PASSED=$((PASSED+1)); echo "  ✔ $1"; }
fail() { FAILED=$((FAILED+1)); echo "  ✘ $1"; }
check() { if eval "$2"; then pass "$1"; else fail "$1"; fi; }

SERVER_PID=""
cleanup() {
    if [[ -n "$SERVER_PID" ]]; then
        kill "$SERVER_PID" 2>/dev/null || true
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    rm -rf "$TMP"
}
trap cleanup EXIT

if curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then
    echo "✘ Port $PORT ist bereits belegt – anderen Port über NB_TEST_PORT setzen." >&2
    exit 1
fi
# exec: der Hintergrund-PID ist der uvicorn-Prozess selbst (cleanup kann ihn beenden)
( cd "$ROOT/app" && exec env NETZBLICK_DATA_DIR="$TMP/data" NETZBLICK_ADMIN_PASSWORD="smoke-password-123" \
  NETZBLICK_SEED_DEMO=1 "$PY" -m uvicorn main:app --host 127.0.0.1 --port "$PORT" \
  --log-level warning > "$TMP/server.log" 2>&1 ) &
SERVER_PID=$!

for _ in $(seq 1 40); do
    if curl -fsS -m 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then break; fi
    sleep 0.25
done

BASE="http://127.0.0.1:$PORT"
check "Health antwortet ok=true" 'curl -fsS "$BASE/health" | grep -q "\"ok\":true"'
check "Login falsches Passwort → 401" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -H "Content-Type: application/json" -d "{\"username\":\"admin\",\"password\":\"falsch\"}" "$BASE/api/auth/login")" == "401" ]]'
check "Login korrekt → 200" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -c "$COOK" -H "Content-Type: application/json" -d "{\"username\":\"admin\",\"password\":\"smoke-password-123\"}" "$BASE/api/auth/login")" == "200" ]]'
check "Geschützter Endpunkt ohne Cookie → 401" '[[ "$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/overview")" == "401" ]]'
check "Übersicht zeigt 6 Demo-Assets" 'curl -s -b "$COOK" "$BASE/api/overview" | BM_DEMO=6 "$PY" -c "import json,sys,os; d=json.load(sys.stdin); sys.exit(0 if d[\"demo_count\"]==int(os.environ[\"BM_DEMO\"]) else 1)"'
check "Grafik liefert Knoten und Kanten" 'curl -s -b "$COOK" "$BASE/api/graph" | "$PY" -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d[\"nodes\"] and d[\"edges\"] else 1)"'
check "Fremder Origin bei POST → 403" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -H "Origin: http://evil.example" -H "Content-Type: application/json" -d "{}" -X POST "$BASE/api/scans")" == "403" ]]'
check "Asset ohne Bestätigung → 400" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -H "Content-Type: application/json" -d "{\"name\":\"X\",\"target\":\"192.168.1.10\"}" "$BASE/api/assets")" == "400" ]]'
check "Gesperrtes Ziel (Metadaten) → 400" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -H "Content-Type: application/json" -d "{\"name\":\"X\",\"target\":\"169.254.169.254\",\"confirm_ownership\":true}" "$BASE/api/assets")" == "400" ]]'
check "Privates Asset anlegen → 200" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -H "Content-Type: application/json" -d "{\"name\":\"Test\",\"target\":\"192.168.1.10\",\"confirm_ownership\":true}" "$BASE/api/assets")" == "200" ]]'
check "Öffentliches Asset braucht Nachweis" 'curl -s -b "$COOK" -H "Content-Type: application/json" -d "{\"name\":\"Pub\",\"target\":\"8.8.8.8\",\"confirm_ownership\":true}" "$BASE/api/assets" | "$PY" -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d[\"verified\"] is False and d.get(\"verification\",{}).get(\"token\") else 1)"'
check "Demo-Asset lässt sich nicht scannen → 400" 'DEMO=$(curl -s -b "$COOK" "$BASE/api/assets" | "$PY" -c "import json,sys; print([a[\"id\"] for a in json.load(sys.stdin)[\"assets\"] if a[\"is_demo\"]][0])"); [[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -H "Content-Type: application/json" -d "{\"asset_id\":\"$DEMO\",\"profile\":\"standard\"}" "$BASE/api/scans")" == "400" ]]'
check "Selbsttest-Scan (127.0.0.1) läuft durch" '
AID=$(curl -s -b "$COOK" -X POST "$BASE/api/assets/self" | "$PY" -c "import json,sys; print(json.load(sys.stdin)[\"id\"])")
SID=$(curl -s -b "$COOK" -H "Content-Type: application/json" -d "{\"asset_id\":\"$AID\",\"profile\":\"standard\"}" "$BASE/api/scans" | "$PY" -c "import json,sys; print(json.load(sys.stdin)[\"scan\"][\"id\"])")
for _ in $(seq 1 60); do
  ST=$(curl -s -b "$COOK" "$BASE/api/scans/$SID" | "$PY" -c "import json,sys; print(json.load(sys.stdin)[\"scan\"][\"status\"])")
  [[ "$ST" != "running" ]] && break
  sleep 0.5
done
[[ "$ST" == "done" ]] && echo "$SID" > "$TMP/scan_id"'
check "KI-Bericht ohne Key → 400 mit Hinweis" 'SID=$(cat "$TMP/scan_id"); [[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -X POST "$BASE/api/scans/$SID/ai")" == "400" ]]'
check "KI-Vorschau zeigt Payload ohne Rohantworten" 'SID=$(cat "$TMP/scan_id"); curl -s -b "$COOK" "$BASE/api/scans/$SID/ai/preview" | "$PY" -c "import json,sys; d=json.load(sys.stdin); sys.exit(0 if d[\"payload\"][\"befunde\"] is not None and \"system\" in d else 1)"'
check "Markdown-Export liefert Bericht" 'SID=$(cat "$TMP/scan_id"); curl -s -b "$COOK" "$BASE/api/export/$SID.md" | grep -q "# NetzBlick-Bericht"'
check "Ungültiger OpenRouter-Key → 400" '[[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" -X PUT -H "Content-Type: application/json" -d "{\"api_key\":\"ungueltig\"}" "$BASE/api/settings")" == "400" ]]'
check "Demo-Daten löschen entfernt 6 Assets" 'curl -s -b "$COOK" -X DELETE "$BASE/api/demo" | "$PY" -c "import json,sys; sys.exit(0 if json.load(sys.stdin)[\"removed\"]==6 else 1)"'
check "Logout beendet Sitzung" 'curl -s -b "$COOK" -c "$COOK" -X POST "$BASE/api/auth/logout" >/dev/null; [[ "$(curl -s -o /dev/null -w "%{http_code}" -b "$COOK" "$BASE/api/overview")" == "401" ]]'

echo ""
echo "═══════════════════════════════════════════"
echo "  API-Smoke: $PASSED bestanden, $FAILED fehlgeschlagen"
echo "═══════════════════════════════════════════"
[[ "$FAILED" -eq 0 ]]
