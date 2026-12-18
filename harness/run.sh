#!/usr/bin/env bash
# =============================================================================
#  🧪 NetzBlickServer – Mock-Harness
#  Testet install/netzblick.sh End-to-End gegen eine gemockte Proxmox-Umgebung:
#   - `unshare -rm` mappt den Harness-User auf root (EUID-Prüfung des Scripts)
#   - pct/pvesh/pveam/pvesm/qm/curl als Mocks (Fakebin), echte Binaries per PATH
#   - Das In-Container-Script läuft ECHT (Pfade auf Mock-Root umgeschrieben,
#     apt/systemctl/python3/curl/useradd gemockt) – inkl. Template-Download,
#     Archiv-Extraktion, venv, .env idempotent, systemd-Unit, Health-Warte.
#  Usage: bash harness/run.sh [-v]   (Exit 0 = alle Cases grün)
# =============================================================================
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(dirname "$HERE")
SCRIPT="$ROOT/install/netzblick.sh"
[[ -f "$SCRIPT" ]] || { echo "✘ Installer nicht gefunden: $SCRIPT"; exit 1; }

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
    command -v unshare >/dev/null 2>&1 || { echo "✘ unshare fehlt (util-linux)"; exit 1; }
    exec unshare -rm bash "$0" "$@"
fi

MK=$(mktemp -d /tmp/nb-harness.XXXXXX)
KEEP="${HARNESS_KEEP:-0}"
cleanup() {
    if [[ "$KEEP" == "1" ]]; then
        echo "(Behalten: $MK)"
    else
        rm -rf "$MK"
    fi
}
trap cleanup EXIT

HS="$MK/state"
HOSTBIN="$MK/bin-host"
INNERBIN="$MK/bin-inner"
MKROOT="$MK/mockroot"
CASES="$MK/cases"
FIX="$MK/fixture/NetzBlickServer-main.tar.gz"
CT_IP="10.120.5.42"
mkdir -p "$HS" "$HOSTBIN" "$INNERBIN" "$CASES" "$MKROOT"/{opt,etc/systemd/system,var/log,var/lib,root} "$MK/fixture/src"

# ── Fixture: echtes Repo-Archiv mit Top-Level-Ordner ───────────────────────
mkdir -p "$MK/fixture/src/NetzBlickServer-main"
cp -a "$ROOT/app" "$ROOT/deploy" "$ROOT/web" "$ROOT/install" "$MK/fixture/src/NetzBlickServer-main/"
find "$MK/fixture/src" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
tar -czf "$FIX" -C "$MK/fixture/src" --exclude='node_modules' --exclude='.venv' NetzBlickServer-main

reset_state() {
    rm -rf "${HS:?}"/* "${MKROOT:?}/opt"/* "${MKROOT:?}/etc"/* "${MKROOT:?}/var/lib"/* "${MKROOT:?}/var/log"/* "${MKROOT:?}/root"/* 2>/dev/null || true
    mkdir -p "$MKROOT"/{opt,etc/systemd/system,var/log,var/lib,root} "$HS/templates"
    echo "$CT_IP" > "$HS/ct_ip"
    : > "$HS/ct_list"
    : > "$HS/calls.log"
    : > "$HS/curl.log"
    : > "$HS/pip.log"
    rm -f "$HS/service.state"
}
reset_state

# ── Mocks ──────────────────────────────────────────────────────────────────
cat > "$MK/mock-pvesh" <<'EOF'
#!/usr/bin/env bash
HS="${HARNESS_STATE:?}"
echo "pvesh $*" >> "$HS/calls.log"
echo 215
EOF

cat > "$MK/mock-pvesm" <<'EOF'
#!/usr/bin/env bash
HS="${HARNESS_STATE:?}"
echo "pvesm $*" >> "$HS/calls.log"
LVM_AVAIL=$(/bin/cat "$HS/lvm_avail" 2>/dev/null || echo "190.00G")
if [[ "$*" == *vmtmpl* ]]; then
    printf 'Name     Type Status  Total   Used    Available %%\n'
    printf 'local    dir  active  100.00G 20.00G  80.00G    20.00%%\n'
else
    printf 'Name     Type Status  Total   Used    Available %%\n'
    printf 'local    dir  active  100.00G 20.00G  80.00G    20.00%%\n'
    printf 'local-lvm lvmthin active 200.00G 10.00G %s 5.00%%\n' "$LVM_AVAIL"
fi
EOF

cat > "$MK/mock-pveam" <<'EOF'
#!/usr/bin/env bash
HS="${HARNESS_STATE:?}"
echo "pveam $*" >> "$HS/calls.log"
cmd="${1:-}"
case "$cmd" in
    list)
        if [[ -d "$HS/templates" ]]; then
            for f in "$HS/templates"/*; do
                [[ -e "$f" ]] || continue
                echo "local:vztmpl/$(basename "$f") 120.00MB"
            done
        fi
        exit 0 ;;
    available)
        echo "debian-13-standard_13.6-1_amd64.tar.zst"
        echo "debian-13-standard_13.6-1_arm64.tar.zst"
        echo "debian-12-standard_12.7-1_amd64.tar.zst"
        exit 0 ;;
    download)
        mkdir -p "$HS/templates"
        touch "$HS/templates/${3:-unknown}"
        exit 0 ;;
    update) exit 0 ;;
esac
exit 0
EOF

cat > "$MK/mock-qm" <<'EOF'
#!/usr/bin/env bash
case "${1:-}" in
    list) printf 'VMID NAME STATUS MEM(MB) BOOTDISK(GB) PID\n'; exit 0 ;;
    status) exit 2 ;;
esac
exit 0
EOF

cat > "$MK/mock-curl" <<'EOF'
#!/usr/bin/env bash
set -u
HS="${HARNESS_STATE:?}"
FIX="${FIXTURE_TARBALL:-}"
out="" fmt="" url=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        -o) out="${2:-}"; shift 2 ;;
        -w) fmt="${2:-}"; shift 2 ;;
        --proto-redir|--retry|--retry-delay|--max-time|-A|-H) shift 2 ;;
        -*) shift ;;
        *) url="$1"; shift ;;
    esac
done
echo "curl $url" >> "$HS/curl.log"
if [[ -n "$out" && -n "$url" ]]; then
    case "$url" in
        *.tar.gz)
            if [[ -n "$FIX" && -f "$FIX" ]]; then
                cp "$FIX" "$out"
                exit 0
            fi
            exit 22 ;;
    esac
fi
if [[ -n "$fmt" ]]; then
    printf '200'
    exit 0
fi
if [[ "$url" == *"/health"* ]]; then
    printf '{"ok":true,"version":"1.0.0"}'
fi
exit 0
EOF

cat > "$MK/mock-pct" <<'EOF'
#!/usr/bin/env bash
# pct-Mock: State in $HARNESS_STATE, Mock-Root = $MKROOT
set -u
HS="${HARNESS_STATE:?HARNESS_STATE fehlt}"
MKROOT="${MKROOT:?MKROOT fehlt}"
INNERBIN="${HARNESS_MK:-$(dirname "$HS")}/bin-inner"
echo "pct $*" >> "$HS/calls.log"
cmd="${1:-}"
case "$cmd" in
    list)
        printf 'VMID       Status     Lock Name\n'
        [[ -s "$HS/ct_list" ]] && cat "$HS/ct_list"
        exit 0 ;;
    status)
        id="${2:-}"
        f="$HS/ct_${id}.status"
        [[ -f "$f" ]] || exit 2
        echo "status: $(cat "$f")"; exit 0 ;;
    config)
        id="${2:-}"
        [[ -f "$HS/ct_${id}.status" ]] || exit 2
        echo "hostname: $(cat "$HS/ct_${id}.hostname" 2>/dev/null || echo ct-$id)"
        exit 0 ;;
    create)
        id="${2:-}"
        tmpl="$3"; tmpl_base="${tmpl##*/}"
        if [[ ! -f "$HS/templates/$tmpl_base" ]]; then
            echo "mock: Template $tmpl nicht vorhanden" >&2
            exit 2
        fi
        hostname="ct-$id"; prev=""
        for a in "$@"; do
            [[ "$prev" == "--hostname" ]] && hostname="$a"
            prev="$a"
        done
        echo "$hostname" > "$HS/ct_${id}.hostname"
        { echo "TEMPLATE=$tmpl"; echo "ARGS=$*"; } > "$HS/ct_${id}.create"
        echo "$id running $hostname" >> "$HS/ct_list"
        echo "running" > "$HS/ct_${id}.status"
        exit 0 ;;
    start)
        id="${2:-}"
        [[ -f "$HS/ct_${id}.status" ]] || exit 2
        echo "running" > "$HS/ct_${id}.status"
        exit 0 ;;
    stop)
        id="${2:-}"
        [[ -f "$HS/ct_${id}.status" ]] || exit 2
        echo "stopped" > "$HS/ct_${id}.status"
        /bin/sed -i "s|^$id .*|$id stopped $(cat "$HS/ct_${id}.hostname" 2>/dev/null || echo ct-$id)|" "$HS/ct_list"
        exit 0 ;;
    destroy)
        id="${2:-}"
        /bin/sed -i "/^$id /d" "$HS/ct_list"
        rm -f "$HS/ct_${id}".status "$HS/ct_${id}".create "$HS/ct_${id}".hostname
        exit 0 ;;
    push)
        src="$3"; dst="$4"
        mkdir -p "$MKROOT$(dirname "$dst")"
        /bin/sed -e "s|/var/lib/netzblick|$MKROOT/var/lib/netzblick|g" \
                 -e "s|/opt/netzblick|$MKROOT/opt/netzblick|g" \
                 -e "s|/var/log/|$MKROOT/var/log/|g" \
                 -e "s|/etc/|$MKROOT/etc/|g" \
                 -e "s|/root/|$MKROOT/root/|g" "$src" > "$MKROOT$dst"
        exit 0 ;;
    exec)
        id="${2:-}"; shift 2
        [[ "${1:-}" == "--" ]] && shift
        if [[ ! -f "$HS/ct_${id}.status" || "$(cat "$HS/ct_${id}.status" 2>/dev/null)" != "running" ]]; then
            echo "mock: CT $id läuft nicht" >&2
            echo "pct exec $id (ABGELEHNT – CT gestoppt)" >> "$HS/calls.log"
            exit 255
        fi
        envs=()
        if [[ "${1:-}" == "env" ]]; then
            shift
            while [[ $# -gt 0 && "${1:-}" == *=* ]]; do envs+=("$1"); shift; done
        fi
        rewrite_path() {
            local a="$1"
            a="${a//\/var\/lib\/netzblick/$MKROOT/var/lib/netzblick}"
            a="${a//\/opt\/netzblick/$MKROOT/opt/netzblick}"
            a="${a//\/var\/log\//$MKROOT/var/log/}"
            a="${a//\/etc\//$MKROOT/etc/}"
            a="${a//\/root\//$MKROOT/root/}"
            printf '%s' "$a"
        }
        newargs=()
        for a in "$@"; do newargs+=("$(rewrite_path "$a")"); done
        newenvs=()
        for a in ${envs[@]+"${envs[@]}"}; do
            k="${a%%=*}"; v="${a#*=}"
            case "$k" in
                APP_DIR|CONF_DIR)
                    [[ "$v" == "$MKROOT"* ]] || v="$MKROOT$v" ;;
            esac
            newenvs+=("$k=$v")
        done
        exec env -i PATH="$INNERBIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
            HARNESS_STATE="$HS" MKROOT="$MKROOT" HARNESS_MK="${HARNESS_MK:-$(dirname "$HS")}" \
            FIXTURE_TARBALL="${FIXTURE_TARBALL:-}" \
            HOME="$MKROOT/root" TERM=dumb LANG=C.UTF-8 LC_ALL=C.UTF-8 \
            ${newenvs[@]+"${newenvs[@]}"} \
            "${newargs[@]}"
        ;;
    *) exit 0 ;;
esac
EOF

cat > "$MK/mock-systemctl" <<'EOF'
#!/usr/bin/env bash
set -u
HS="${HARNESS_STATE:?}"
MKROOT="${MKROOT:?}"
echo "systemctl $*" >> "$HS/calls.log"
cmd="${1:-}"; shift || true
case "$cmd" in
    daemon-reload|enable|disable) exit 0 ;;
    restart|start)
        echo active > "$HS/service.state"
        # App-Start simulieren: initiales Admin-Passwort erzeugen
        mkdir -p "$MKROOT/var/lib/netzblick"
        echo "harness-initial-pw" > "$MKROOT/var/lib/netzblick/initial-admin-password.txt"
        exit 0 ;;
    stop)
        echo inactive > "$HS/service.state"
        exit 0 ;;
    is-active)
        [[ "${1:-}" == "--quiet" ]] && shift
        state=$(cat "$HS/service.state" 2>/dev/null || echo inactive)
        [[ "$state" == active ]] || { [[ "${1:-}" == "--quiet" ]] || echo inactive; exit 3; }
        [[ "${1:-}" == "--quiet" ]] || echo active
        exit 0 ;;
    status) echo "● netzblick.service - Mock"; exit 0 ;;
esac
exit 0
EOF

cat > "$MK/mock-apt-get" <<'EOF'
#!/usr/bin/env bash
echo "apt-get $*" >> "${HARNESS_STATE:?}/calls.log"
exit 0
EOF

cat > "$MK/mock-useradd" <<'EOF'
#!/usr/bin/env bash
echo "useradd $*" >> "${HARNESS_STATE:?}/calls.log"
exit 0
EOF

cat > "$MK/mock-hostname" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "-I" ]]; then
    cat "${HARNESS_STATE:?}/ct_ip" 2>/dev/null || echo 10.120.5.42
    exit 0
fi
echo "netzblick"
EOF

cat > "$MK/mock-getent" <<'EOF'
#!/usr/bin/env bash
echo "140.82.121.3 github.com"
exit 0
EOF

cat > "$MK/mock-python3" <<'EOF'
#!/usr/bin/env bash
set -u
HS="${HARNESS_STATE:?}"
if [[ "${1:-}" == "-m" && "${2:-}" == "venv" ]]; then
    dest="${3:?}"
    mkdir -p "$dest/bin"
    cat > "$dest/bin/pip" <<'PIP'
#!/usr/bin/env bash
echo "pip $*" >> "${HARNESS_STATE:?}/pip.log"
exit 0
PIP
    cat > "$dest/bin/python" <<'PY'
#!/usr/bin/env bash
exit 0
PY
    chmod +x "$dest/bin/pip" "$dest/bin/python"
    exit 0
fi
if [[ "${1:-}" == "--version" ]]; then
    echo "Python 3.11.9"
    exit 0
fi
echo "Python 3.11.9"
EOF

chmod +x "$MK"/mock-*
for b in pct pvesh pveam pvesm qm curl; do
    ln -sf "$MK/mock-$b" "$HOSTBIN/$b"
done
for b in systemctl curl apt-get useradd hostname getent python3; do
    ln -sf "$MK/mock-$b" "$INNERBIN/$b"
done

# ── Test-Rahmen ────────────────────────────────────────────────────────────
PASSED=0; FAILED=0; CUR_NAME=""; CUR_DIR=""; N=0

pass() { PASSED=$((PASSED+1)); echo "  ✔ $CUR_NAME – $1"; }
fail() { FAILED=$((FAILED+1)); echo "  ✘ $CUR_NAME – $1"; [[ -n "${2:-}" ]] && echo "      ↳ $2"; }

t() {
    N=$((N+1)); CUR_NAME="$1"
    CUR_DIR=$(mktemp -d "$CASES/case.$(printf %02d "$N").XXXXXX")
}
assert_exit() {
    local want="$1" got="$2"
    if [[ "$got" == "$want" ]]; then pass "exit=$got (erwartet $want)"
    else fail "exit=$got, erwartet $want"; fi
}
assert_out() {
    if grep -qF -- "$1" "$CUR_DIR/out.log" 2>/dev/null; then pass "Ausgabe enthält: $1"
    else fail "Ausgabe enthält NICHT: $1"; fi
}
assert_no_out() {
    if grep -qF -- "$1" "$CUR_DIR/out.log" 2>/dev/null; then fail "Ausgabe enthält (sollte nicht): $1"
    else pass "Ausgabe enthält nicht: $1"; fi
}
assert_file() {
    if [[ -f "$1" ]]; then pass "Datei: ${1#$MKROOT}"
    else fail "Datei fehlt: ${1#$MKROOT}"; fi
}
assert_no_file() {
    if [[ -e "$1" ]]; then fail "Datei existiert (sollte nicht): ${1#$MKROOT}"
    else pass "Datei fehlt wie erwartet: ${1#$MKROOT}"; fi
}
assert_grep() { # DATEI MUSTER BESCHREIBUNG
    if grep -qF -- "$2" "$1" 2>/dev/null; then pass "$3"
    else fail "$3 (Muster '$2' nicht in ${1#$MKROOT})"; fi
}
assert_mode() { # DATEI MODUS
    local mode
    mode=$(stat -c '%a' "$1" 2>/dev/null || echo "fehlt")
    if [[ "$mode" == "$2" ]]; then pass "$(basename "$1") hat Modus $2"
    else fail "$(basename "$1") hat Modus $mode, erwartet $2"; fi
}

# Installer mit gemockter Host-Umgebung ausführen (stdin = /dev/null)
run_nb() {
    local cdir="$1"; shift
    ( cd "$ROOT" && env -i PATH="$HOSTBIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
        HOME="$MKROOT/root" TERM=dumb LANG=C.UTF-8 LC_ALL=C.UTF-8 \
        HARNESS_STATE="$HS" MKROOT="$MKROOT" FIXTURE_TARBALL="$FIX" HARNESS_MK="$MK" \
        bash "$SCRIPT" "$@" ) </dev/null >"$cdir/out.log" 2>&1
}

# ── Cases ──────────────────────────────────────────────────────────────────
t "--help"
run_nb "$CUR_DIR" --help; rc=$?
assert_exit 0 "$rc"
assert_out "--openrouter-key"
assert_out "--update"

t "Unbekannte Option"
run_nb "$CUR_DIR" --gibtsnicht; rc=$?
assert_exit 1 "$rc"
assert_out "Unbekannte Option"

t "Ungültiger Port"
run_nb "$CUR_DIR" --port 99999; rc=$?
assert_exit 1 "$rc"
assert_out "Ungültiger Port"

t "Ungültige CT-ID"
run_nb "$CUR_DIR" --id 42; rc=$?
assert_exit 1 "$rc"
assert_out "Ungültige CT-ID"

t "Ungültiger OpenRouter-Key"
run_nb "$CUR_DIR" --openrouter-key falsch; rc=$?
assert_exit 1 "$rc"
assert_out "beginnt mit 'sk-or-'"

t "Install happy path"
reset_state
run_nb "$CUR_DIR" --port 8090 --openrouter-key sk-or-harness123 --yes; rc=$?
assert_exit 0 "$rc"
assert_out "NetzBlick ist bereit"
assert_out "http://10.120.5.42:8090"
assert_out "Health-Endpunkt meldet ok=true"
assert_out "Vom Host erreichbar"
assert_out "harness-initial-pw"
assert_grep "$HS/ct_215.create" "--features nesting=1,keyctl=1" "pct create mit nesting/keyctl"
assert_grep "$HS/ct_215.create" "--onboot 1" "pct create mit onboot=1"
assert_grep "$HS/ct_215.create" "--unprivileged 1" "pct create unprivileged"
assert_grep "$HS/ct_215.create" "--memory 1024" "pct create mit 1024 MB RAM"
assert_grep "$HS/ct_215.create" "local-lvm:6" "Thin-Pool local-lvm gewählt"
assert_file "$MKROOT/opt/netzblick/app/main.py"
assert_file "$MKROOT/opt/netzblick/app/scanner.py"
assert_file "$MKROOT/opt/netzblick/web/dist/index.html"
assert_file "$MKROOT/opt/netzblick/run.sh"
assert_file "$MKROOT/opt/netzblick/venv/bin/pip"
assert_file "$MKROOT/etc/systemd/system/netzblick.service"
assert_file "$MKROOT/etc/netzblick/netzblick.env"
assert_mode "$MKROOT/etc/netzblick/netzblick.env" 600
assert_grep "$MKROOT/etc/netzblick/netzblick.env" "NETZBLICK_PORT=8090" ".env: Port 8090"
assert_grep "$MKROOT/etc/netzblick/netzblick.env" "OPENROUTER_API_KEY=sk-or-harness123" ".env: OpenRouter-Key"
assert_grep "$MKROOT/etc/netzblick/netzblick.env" "NETZBLICK_HOST=0.0.0.0" ".env: Bind 0.0.0.0"
assert_grep "$HS/pip.log" "-r $MKROOT/opt/netzblick/app/requirements.txt" "pip install requirements"
assert_grep "$HS/calls.log" "pveam download local debian-13-standard_13.6-1_amd64.tar.zst" "Template amd64 geladen (nicht arm64)"
assert_grep "$HS/calls.log" "systemctl restart netzblick" "systemd restart aufgerufen"

t "Install mit belegtem Hostnamen"
reset_state
run_nb "$CUR_DIR" --yes; rc=$?; assert_exit 0 "$rc"
t "Zweiter Install erkennt bestehenden CT"
run_nb "$CUR_DIR" --yes; rc=$?
assert_exit 1 "$rc"
assert_out "existiert bereits"
assert_out "--update"

t "--update erhält .env und Daten"
reset_state
run_nb "$CUR_DIR" --yes >/dev/null 2>&1 || true
# Bestehende Installation personalisieren
envf="$MKROOT/etc/netzblick/netzblick.env"
sed -i 's/^NETZBLICK_SEED_DEMO=.*/NETZBLICK_SEED_DEMO=0/' "$envf"
echo "OPENROUTER_API_KEY=sk-or-keepme" >> "$envf"
sed -i 's/^OPENROUTER_API_KEY=$/OPENROUTER_API_KEY=/' "$envf"
mkdir -p "$MKROOT/var/lib/netzblick"
echo "keep-me" > "$MKROOT/var/lib/netzblick/netzblick.db"
sed -i 's/^NETZBLICK_PORT=.*/NETZBLICK_PORT=9999/' "$envf"
: > "$HS/curl.log"
run_nb "$CUR_DIR" --update --yes; rc=$?
assert_exit 0 "$rc"
assert_out "Update abgeschlossen"
assert_grep "$envf" "NETZBLICK_SEED_DEMO=0" "Update erhält NETZBLICK_SEED_DEMO=0"
assert_grep "$envf" "OPENROUTER_API_KEY=sk-or-keepme" "Update erhält OPENROUTER_API_KEY"
assert_grep "$envf" "NETZBLICK_PORT=9999" "Update erhält abweichenden Port 9999"
assert_grep "$HS/curl.log" "http://127.0.0.1:9999/health" "Update prüft Health auf konfiguriertem Port"
assert_grep "$MKROOT/var/lib/netzblick/netzblick.db" "keep-me" "Update erhält Daten"
assert_file "$MKROOT/opt/netzblick/app/main.py"

t "--status zeigt laufenden Dienst"
run_nb "$CUR_DIR" --status; rc=$?
assert_exit 0 "$rc"
assert_out "Service:    netzblick läuft"
assert_out "Health:     /health meldet ok=true"

t "--uninstall ohne --yes bricht ab"
run_nb "$CUR_DIR" --uninstall; rc=$?
assert_exit 1 "$rc"
assert_out "nichts gelöscht"
[[ -s "$HS/ct_list" ]] && pass "Container noch vorhanden" || fail "Container wurde gelöscht"

t "--uninstall --yes löscht Container"
run_nb "$CUR_DIR" --uninstall --yes; rc=$?
assert_exit 0 "$rc"
assert_out "Container 215 entfernt"
[[ ! -s "$HS/ct_list" ]] && pass "ct_list leer" || fail "Container noch in ct_list"

t "--status ohne Container"
run_nb "$CUR_DIR" --status; rc=$?
assert_exit 0 "$rc"
assert_out "Kein Container mit Hostname 'netzblick' gefunden"

t "Statische IP + eigene Optionen"
reset_state
run_nb "$CUR_DIR" --id 230 --hostname nb-test --storage local --rootfs 8 --cores 1 --memory 512 \
    --ip 192.168.178.60/24 --gateway 192.168.178.1 --port 9090 --bind 127.0.0.1 --yes; rc=$?
assert_exit 0 "$rc"
assert_grep "$HS/ct_230.create" "TEMPLATE=local:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst" "Template local"
assert_grep "$HS/ct_230.create" "ip=192.168.178.60/24,gateway=192.168.178.1" "Statische IP/Gateway"
assert_grep "$HS/ct_230.create" "local:8" "Storage/rootfs aus Optionen"
assert_grep "$MKROOT/etc/netzblick/netzblick.env" "NETZBLICK_HOST=127.0.0.1" ".env: Bind 127.0.0.1"
assert_grep "$MKROOT/etc/netzblick/netzblick.env" "NETZBLICK_PORT=9090" ".env: Port 9090"
assert_out "http://192.168.178.60:9090"

t "Auto-Storage weicht fast vollem Thin-Pool aus"
reset_state
echo "3000.00M" > "$HS/lvm_avail"
run_nb "$CUR_DIR" --yes; rc=$?
assert_exit 0 "$rc"
assert_grep "$HS/ct_215.create" "local:6" "wählt dir-Storage local statt fast vollem local-lvm"

echo ""
echo "═══════════════════════════════════════════"
echo "  Harness: $PASSED bestanden, $FAILED fehlgeschlagen"
echo "═══════════════════════════════════════════"
[[ "$FAILED" -eq 0 ]]
