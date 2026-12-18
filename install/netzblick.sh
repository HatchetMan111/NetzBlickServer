#!/usr/bin/env bash
# =============================================================================
#  🔎 NetzBlick – One-Click-Installer (Proxmox VE)
#  https://github.com/HatchetMan111/NetzBlickServer
#
#  Erstellt einen unprivilegierten LXC-Container und installiert darin
#  NetzBlick: eine selbst gehostete, REIN LESENDE Infrastruktur-Analyse mit
#  React-Oberfläche, FastAPI-Backend, SQLite und optionalem OpenRouter-Bericht.
#  Kein Docker, kein Root im Container, keine Exploits – nur Ports, TLS,
#  HTTP-Header und DNS-Hygiene. Nach dem Vorbild der Proxmox VE Community
#  Scripts.
#
#  Architektur im Container:
#    /opt/netzblick/app        FastAPI-Backend (Python, venv)
#    /opt/netzblick/web/dist   gebaute React/Vite-Oberfläche (vom Backend
#                              ausgeliefert, kein Node im Container nötig)
#    /opt/netzblick/venv       virtuelle Python-Umgebung
#    /etc/netzblick/           netzblick.env (0600)
#    /var/lib/netzblick/       SQLite-DB, secret.key, initiales Passwort
#    systemd: netzblick.service (User netzblick, Restart=always, gehärtet)
#
#  Installation (auf dem Proxmox-Host als root):
#    bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/NetzBlickServer/main/install/netzblick.sh)"
#
#  Mit Optionen (direkt hinter dem schließenden Anführungszeichen):
#    ... " --id 215 --port 8090 --openrouter-key sk-or-...
#
#  Update / Deinstall / Status / Debug:
#    ... " --update        |  ... " --uninstall  |  ... " --status  |  ... " --debug
# =============================================================================

# shellcheck disable=SC1111  # deutsche Anführungszeichen („…“) sind Absicht
set -Eeuo pipefail

# ── Defaults ────────────────────────────────────────────────────────────────
INSTALLER_VERSION="1.0.0"
APP_NAME="netzblick"
APP_DIR="/opt/netzblick"
CONF_DIR="/etc/netzblick"
SERVICE_NAME="netzblick"
DEFAULT_PORT=8090
DEFAULT_BIND="0.0.0.0"
DEFAULT_MODEL="openrouter/auto"

REPO_OWNER="HatchetMan111"
REPO_NAME="NetzBlickServer"
REPO_REF="main"
ARCHIVE_URL="${NETZBLICK_ARCHIVE_URL:-}"   # Override für Tests/Forks

CT_ID="${CTID:-}"                 # leer = nächste freie ID (pvesh get /cluster/nextid)
CT_HOSTNAME="${HOSTNAME_OVERRIDE:-netzblick}"  # nicht $HOSTNAME – das ist der Host!
CT_STORAGE="${STORAGE:-}"         # leer = automatisch (Thin-Pools vor dir)
CT_ROOTFS="${DISK:-6}"            # GB – Backend + venv + SQLite; UI ist statisch
CT_CORES="${CPU:-2}"              # vCPUs – ein Scan prüft Ports seriell mit Pausen
CT_MEMORY="${RAM:-1024}"          # MB – FastAPI + uvicorn, kein Build im CT
CT_SWAP="${SWAP:-512}"            # MB Puffer für pip/apt-Spitzen
CT_BRIDGE="${BRIDGE:-vmbr0}"
CT_IP="${STATIC_IP:-dhcp}"        # statische IP als CIDR, z. B. 192.168.1.50/24
CT_GATEWAY="${GATEWAY:-}"         # nur bei statischer IP nötig
CT_PASSWORD="${CT_PASSWORD:-}"    # leer = automatisch generieren
CT_SSHKEY="${SSHKEY:-}"           # Pfad ODER URL zu einer Public-Key-Datei (optional)
SSH_KEY_FILE=""

UI_PORT="${PORT:-$DEFAULT_PORT}"
UI_BIND="${BIND_ADDR:-$DEFAULT_BIND}"
PORT_SET=0
MODEL="${MODEL:-$DEFAULT_MODEL}"
MODEL_SET=0
OPENROUTER_KEY="${OPENROUTER_API_KEY:-}"

FORCE_RECREATE=false
UNINSTALL=false
UPDATE=false
STATUS_CHECK=false
ASSUME_YES=false
NON_INTERACTIVE=0
TMP_DIR=""
LOG_FILE="/tmp/${APP_NAME}-installer-$(date +%Y%m%d-%H%M%S).log"
ONE_LINER='bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/NetzBlickServer/main/install/netzblick.sh)"'

# ── Farben & Logging ───────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
BLUE='\033[0;34m'; CYAN='\033[0;36m'; NC='\033[0m'; BOLD='\033[1m'

info()  { echo -e "${BLUE}ℹ${NC}  $1"; }
ok()    { echo -e "${GREEN}✔${NC}  $1"; }
warn()  { echo -e "${YELLOW}⚠${NC}  $1"; }
err()   { echo -e "${RED}✘${NC}  $1" >&2; }
die()   { err "$1"; exit 1; }
header(){ echo -e "\n${CYAN}${BOLD}━━━ $1 ━━━${NC}"; }

# ── Vollständiges Log mitschneiden ─────────────────────────────────────────
mkdir -p "$(dirname "$LOG_FILE")" 2>/dev/null || true
exec > >(tee "$LOG_FILE") 2>&1

cleanup() {
    if [[ -n "${TMP_DIR:-}" && -d "$TMP_DIR" ]]; then
        rm -rf "$TMP_DIR"
    fi
    # tee-Puffer beim Verlassen leeren (sonst geht die Summary verloren)
    sleep 0.3 2>/dev/null || true
}
trap cleanup EXIT

# Gibt bei Fehlern die KOMPLETTE Fehlerkette aus: Zeile, Befehl, Exit-Code,
# letzte Logzeilen sowie Container-Logs, falls schon ein Container existiert.
on_error() {
    local ec=$1 line=$2 cmd=$3
    err "Installationsfehler – Exit-Code ${ec} in Zeile ${line}"
    err "Fehlgeschlagener Befehl: ${cmd}"
    if [[ -f "$LOG_FILE" ]]; then
        info "Letzte Logzeilen (${LOG_FILE}):"
        tail -n 30 "$LOG_FILE" | sed 's/^/    /' || true
    fi
    if [[ -n "${CT_ID:-}" ]] && pct status "$CT_ID" &>/dev/null; then
        info "Container-Logs (Setup + systemd):"
        # shellcheck disable=SC2016  # Absicht: Container-Shell soll expandieren
        pct exec "$CT_ID" -- sh -c '
            tail -n 60 /var/log/netzblick-setup.log 2>/dev/null
            echo "--- systemctl status netzblick ---"
            systemctl status netzblick --no-pager 2>&1 | tail -n 25 || true
            echo "--- journalctl -u netzblick ---"
            journalctl -u netzblick --no-pager 2>&1 | tail -n 40 || true
        ' 2>/dev/null | sed 's/^/    /' || true
        info "Container $CT_ID wurde NICHT gelöscht – Inspektion: pct enter $CT_ID"
        info "Aufräumen: pct stop $CT_ID && pct destroy $CT_ID --purge"
    fi
    info "Vollständiges Log: $LOG_FILE"
    info "Neu ausführen mit vollem bash -x-Trace (exakter Befehl):"
    echo "    ${ONE_LINER} --debug"
    exit "$ec"
}
trap 'on_error $? $LINENO "$BASH_COMMAND"' ERR

# ── Hilfsfunktionen ────────────────────────────────────────────────────────
ct_hostname_of() {
    # Hostname eines CT (pct config), leer wenn unbekannt
    pct config "$1" 2>/dev/null | awk -F': ' '$1 == "hostname" {print $2}' || true
}

find_ct_id_by_hostname() {
    local id
    id=$(pct list 2>/dev/null | awk -v h="$CT_HOSTNAME" '$NF==h {print $1; exit}' || true)
    if [[ -n "$id" ]]; then
        echo "$id"
        return 0
    fi
    for id in $(pct list 2>/dev/null | awk 'NR>1 {print $1}' || true); do
        if [[ "$(ct_hostname_of "$id")" == "$CT_HOSTNAME" ]]; then
            echo "$id"
            return 0
        fi
    done
    return 0
}

find_free_id() {
    # Die nächste freie ID liefert Proxmox selbst; Fallback: kleinste unbenutzte ab 100.
    local id="" used
    if command -v pvesh >/dev/null 2>&1; then
        id=$(pvesh get /cluster/nextid 2>/dev/null | tr -d '[:space:]' || true)
    fi
    if [[ "$id" =~ ^[0-9]+$ && "$id" -ge 100 ]]; then
        echo "$id"
        return 0
    fi
    used=$({ pct list 2>/dev/null; qm list 2>/dev/null; } | awk 'NR>1 {print $1}' || true)
    id=100
    while grep -qx "$id" <<< "$used"; do
        id=$((id + 1))
    done
    echo "$id"
}

get_ct_ip() {
    # Grube (pipefail): || true INNERHALB von $() – sonst stirbt die Substitution.
    local ct_id="$1"
    if [[ "$CT_IP" != "dhcp" ]]; then
        echo "${CT_IP%%/*}"
        return 0
    fi
    pct exec "$ct_id" -- hostname -I 2>/dev/null | awk '{print $1}' || true
    return 0
}

get_env_value() { # CT-ID KEY – Wert aus /etc/netzblick/netzblick.env (leer = nicht gesetzt)
    pct exec "$1" -- sed -n "s/^$2=//p" "${CONF_DIR}/netzblick.env" 2>/dev/null | head -1 || true
}

wait_for_ct_network() {
    # Nach pct create --start nicht blind sleep – aktiv auf eine IP pollen.
    local id="$1" tries=0 ip=""
    info "Warte auf Netzwerk im Container (DHCP) ..."
    while true; do
        ip=$(pct exec "$id" -- hostname -I 2>/dev/null | awk '{print $1}' || true)
        if [[ -n "$ip" ]]; then
            ok "Container-IP: $ip"
            return 0
        fi
        tries=$((tries + 1))
        if [[ $tries -ge 60 ]]; then
            err "Container hat nach 60 s keine IP bekommen."
            info "Prüfe: pct exec $id -- ip a   und DHCP am Bridge-Interface ($CT_BRIDGE)"
            return 1
        fi
        sleep 1
    done
}

verify_ct_dns() {
    # pip + GitHub brauchen Namensauflösung. 3 Erfolge in Folge verlangen.
    local id="$1" ok_count=0 tries=0
    info "Prüfe DNS im Container (3x hintereinander) ..."
    while true; do
        if pct exec "$id" -- getent hosts github.com >/dev/null 2>&1; then
            ok_count=$((ok_count + 1))
            if [[ $ok_count -ge 3 ]]; then
                ok "DNS im Container funktioniert (3x bestätigt)"
                return 0
            fi
        else
            ok_count=0
        fi
        tries=$((tries + 1))
        if [[ $tries -ge 10 ]]; then
            break
        fi
        sleep 2
    done
    local host_ns ns_list
    host_ns=$(grep -h '^nameserver' /etc/resolv.conf 2>/dev/null | awk '{print $2}' | grep -v '^127\.' | head -1 || true)
    ns_list="1.1.1.1 8.8.8.8 9.9.9.9"
    if [[ -n "$host_ns" ]]; then
        ns_list="$host_ns $ns_list"
    fi
    warn "DNS im Container defekt – schreibe Fallback-Nameserver ($ns_list) nach /etc/resolv.conf"
    # shellcheck disable=SC2016  # Absicht: Container-Shell soll $ns_list expandieren
    pct exec "$id" -- sh -c 'printf "nameserver %s\n" '"$ns_list"' > /etc/resolv.conf' 2>/dev/null \
        || pct exec "$id" -- sh -c "printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' > /etc/resolv.conf" || true
    pct exec "$id" -- bash -c 'mkdir -p /etc/dhcp/dhclient-enter-hooks.d && printf "make_resolv_conf() { :; }\n" > /etc/dhcp/dhclient-enter-hooks.d/no-dns' 2>/dev/null || true
    if pct exec "$id" -- getent hosts github.com >/dev/null 2>&1; then
        ok "DNS-Fallback aktiv und gegen DHCP-Überschreiben geschützt"
        return 0
    fi
    die "DNS im Container weiterhin ohne Funktion (auch mit Fallback).\n  Prüfe: pct exec $id -- cat /etc/resolv.conf && pct exec $id -- ping -c2 1.1.1.1\n  Firewall/Router: ausgehende DNS-Anfragen (Port 53) am Bridge-Netz erlauben."
}

ensure_ct_running() {
    # pct exec auf gestopptem CT scheitert kryptisch (Exit 255).
    local ct_id="$1" state
    state=$(pct status "$ct_id" 2>/dev/null || echo "unknown")
    state="${state#status: }"
    if [[ "$state" == *"running"* ]]; then
        return 0
    fi
    warn "Container $ct_id läuft nicht (Status: ${state}) – starte ihn ..."
    if ! pct start "$ct_id" 2>&1 | tail -2; then
        die "Container $ct_id konnte nicht gestartet werden.\n  Manuell prüfen: pct start $ct_id && pct status $ct_id"
    fi
    info "Warte auf Netzwerk des Containers ..."
    local i ip=""
    for i in $(seq 1 60); do
        ip=$(pct exec "$ct_id" -- hostname -I 2>/dev/null | tr -d ' \n' || true)
        if [[ -n "$ip" ]]; then
            ok "Container läuft (IP: ${ip%% *})"
            return 0
        fi
        sleep 1
    done
    die "Container $ct_id hat nach 60 s keine IP (Bridge/Netz prüfen: pct exec $ct_id -- ip a)"
}

host_arch() {
    # Host-Architektur auf die Template-Suffixe mappen.
    case "$(uname -m 2>/dev/null || echo unbekannt)" in
        x86_64)          echo "amd64" ;;
        aarch64|arm64)   echo "arm64" ;;
        *)               echo "" ;;
    esac
}

verify_ct_started() {
    # Exit-0-Täuschung: pct create --start 1 kann Exit 0 liefern, obwohl der
    # Start intern scheitert (Architektur-Mismatch). Deshalb Status-Check.
    local id="$1" state out=""
    state=$(pct status "$id" 2>/dev/null | awk '{print $2}' || true)
    if [[ "$state" == "running" ]]; then
        ok "Container $id läuft (Status: running)"
        return 0
    fi
    warn "Container $id läuft NICHT (Status: ${state:-unbekannt}) – Versuche manuellen Start."
    out=$(pct start "$id" 2>&1 || true)
    if [[ -n "$out" ]]; then
        warn "pct start meldete: $out"
    fi
    if pct status "$id" 2>/dev/null | grep -q 'status: running'; then
        ok "Container $id läuft nach manuellem Start."
        return 0
    fi
    die "Container $id startet nicht.\n  Häufigste Ursache: Template-Architektur ≠ Host-Architektur ($(uname -m) → $(host_arch || echo unbekannt)).\n  Manuell prüfen: pct start $id && pct status $id && journalctl -u pveproxy -n 50"
}

# ── Storage-Wahl: Thin-Pools vor dir-Storages ──────────────────────────────
storage_rank() {
    case "$1" in
        lvmthin)                            echo 0 ;;
        zfspool)                            echo 1 ;;
        btrfs)                              echo 2 ;;
        lvm)                                echo 3 ;;
        cephfs)                             echo 4 ;;
        rbd)                                echo 5 ;;
        nfs|cifs|glusterfs|sheepdog)        echo 6 ;;
        dir)                                echo 9 ;;
        *)                                  echo 7 ;;
    esac
}

size_to_mb() {
    # pvesm-Größenangabe (157.00G, 512.00M, 900.00K, 12.50T, 0, -) → MB
    local v="$1" unit n
    unit="${v: -1}"
    n="${v%[A-Za-z]}"
    n="${n%%.*}"
    if ! [[ "$n" =~ ^[0-9]+$ ]]; then
        echo 0
        return 0
    fi
    case "$unit" in
        K|k) echo $(( n / 1024 )) ;;
        M|m) echo "$n" ;;
        G|g) echo $(( n * 1024 )) ;;
        T|t) echo $(( n * 1024 * 1024 )) ;;
        # pvesm status gibt Größen ohne Suffix in KiB aus (Spalte „Available (KiB)“)
        *)   echo $(( n / 1024 )) ;;
    esac
}

detect_storage() {
    # Thin-Pools (local-lvm, ZFS) statt dir-Storages → Container landen nie
    # aus Versehen auf der Host-Root-Platte. Bei gleichem Rang gewinnt der
    # Speicher mit dem meisten freien Platz. Storages, deren freier Platz nicht
    # für rootfs + 2 GB Reserve reicht, werden abgewertet (ein zu 95 % voller
    # Thin-Pool ist schlechter als ein dir-Storage mit Platz).
    local out="" best="" best_rank=999 best_avail=-1 need_mb
    local name type _total _used avail _pct rank mb
    need_mb=$(( CT_ROOTFS * 1024 + 2048 ))
    out=$(pvesm status --content rootdir 2>/dev/null || true)
    if [[ -z "$out" ]]; then
        out=$(pvesm status 2>/dev/null || true)
    fi
    # Spalten: Name Type Status Total Used Available % (Status nicht vergessen!)
    while read -r name type _status _total _used avail _pct; do
        if [[ -z "${name:-}" || "$name" == "Name" ]]; then
            continue
        fi
        mb=$(size_to_mb "${avail:--}")
        rank=$(storage_rank "$type")
        if [[ $mb -lt $need_mb ]]; then
            rank=$(( rank + 100 ))
        fi
        if [[ $rank -lt $best_rank || ( $rank -eq $best_rank && $mb -gt $best_avail ) ]]; then
            best="$name"
            best_rank=$rank
            best_avail=$mb
        fi
    done <<< "$out"
    echo "$best"
}

storage_free_mb() {
    # Spalten: Name Type Status Total Used Available % → Available ist $6
    local storage="$1" line avail
    line=$(pvesm status 2>/dev/null | awk -v s="$storage" '$1==s {print; exit}' || true)
    avail=$(awk '{print $6}' <<< "$line")
    size_to_mb "${avail:--}"
}

storage_type() {
    pvesm status 2>/dev/null | awk -v s="$1" '$1==s {print $2; exit}' || true
}

find_template_storage() {
    # Template-Speicher = Storage mit Inhaltstyp vmtmpl (meist „local“).
    local s=""
    s=$(pvesm status --content vmtmpl 2>/dev/null | awk 'NR>1 && $1=="local" {print $1; exit}' || true)
    if [[ -z "$s" ]]; then
        s=$(pvesm status --content vmtmpl 2>/dev/null | awk 'NR>1 {print $1; exit}' || true)
    fi
    echo "${s:-local}"
}

pick_template() {
    # Debian 13 bevorzugt, Fallback 12 – gefiltert auf die Host-Architektur.
    grep -o "debian-1[23]-standard[^ ]*_${1}\.tar[^ ]*" | sort -rV | head -1 || true
}

# ── Argumente parsen ───────────────────────────────────────────────────────
parse_args() {
    # Grube (bash -c): `bash -c "$(wget -qLO - URL)" --id 5` belegt das ERSTE
    # Argument nach dem Script-String mit $0, nicht $1. Fallback: startet $0
    # mit "-", ist es eine Option.
    local args=("$@")
    if [[ "$0" == -* ]]; then
        args=("$0" "$@")
    fi
    local i=0
    while [[ $i -lt ${#args[@]} ]]; do
        case "${args[$i]}" in
            --id)             CT_ID="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --hostname)       CT_HOSTNAME="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --storage)        CT_STORAGE="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --rootfs)         CT_ROOTFS="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --cores)          CT_CORES="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --memory)         CT_MEMORY="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --swap)           CT_SWAP="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --bridge)         CT_BRIDGE="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --ip)             CT_IP="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --gateway)        CT_GATEWAY="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --password)       CT_PASSWORD="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --sshkey)         CT_SSHKEY="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --port)           UI_PORT="${args[$((i+1))]:-}"; PORT_SET=1; i=$((i+2)) ;;
            --bind)           UI_BIND="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --model)          MODEL="${args[$((i+1))]:-}"; MODEL_SET=1; i=$((i+2)) ;;
            --openrouter-key) OPENROUTER_KEY="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --ref)            REPO_REF="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --repo)           REPO_OWNER="${args[$((i+1))]:-}"; i=$((i+2)) ;;
            --force)          FORCE_RECREATE=true; i=$((i+1)) ;;
            --yes|-y)         ASSUME_YES=true; i=$((i+1)) ;;
            --update)         UPDATE=true; i=$((i+1)) ;;
            --uninstall)      UNINSTALL=true; i=$((i+1)) ;;
            --status)         STATUS_CHECK=true; i=$((i+1)) ;;
            --non-interactive) NON_INTERACTIVE=1; i=$((i+1)) ;;
            --debug)          set -x; i=$((i+1)) ;;
            --)               i=$((i+1)) ;;
            --help|-h)        print_help; exit 0 ;;
            *) die "Unbekannte Option: ${args[$i]}  (--help zeigt alle Optionen)" ;;
        esac
    done
    if ! [[ "$UI_PORT" =~ ^[0-9]+$ ]] || [[ "$UI_PORT" -lt 1024 || "$UI_PORT" -gt 65535 ]]; then
        die "Ungültiger Port: '$UI_PORT' (1024–65535 erwartet, z. B. --port 8090)"
    fi
    if ! [[ "$UI_BIND" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]]; then
        die "Ungültige Bind-Adresse: '$UI_BIND' (IPv4 erwartet, z. B. 0.0.0.0 oder 127.0.0.1)"
    fi
    if ! [[ "$MODEL" =~ ^[A-Za-z0-9._:/-]{2,120}$ ]]; then
        die "Ungültiger Modellname: '$MODEL' (z. B. openrouter/auto)"
    fi
    if [[ -n "$OPENROUTER_KEY" && "$OPENROUTER_KEY" != sk-or-* ]]; then
        die "--openrouter-key: Ein OpenRouter-Key beginnt mit 'sk-or-'."
    fi
    if ! [[ "$REPO_REF" =~ ^[A-Za-z0-9._/-]+$ ]]; then
        die "Ungültiger Git-Ref: '$REPO_REF'"
    fi
    for p in "$CT_ROOTFS" "$CT_CORES" "$CT_MEMORY" "$CT_SWAP"; do
        if ! [[ "$p" =~ ^[0-9]+$ ]]; then
            die "Ungültiger Zahlenwert: '$p'"
        fi
    done
    if [[ "$CT_ROOTFS" -lt 4 ]]; then
        die "--rootfs: mindestens 4 GB (Python-venv + Abhängigkeiten + SQLite-Daten)."
    fi
    if [[ "$CT_MEMORY" -lt 512 ]]; then
        die "--memory: mindestens 512 MB (FastAPI + uvicorn)."
    fi
    if [[ "$CT_CORES" -lt 1 ]]; then
        die "--cores: mindestens 1."
    fi
    if ! [[ "$CT_HOSTNAME" =~ ^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$ ]]; then
        die "Ungültiger Hostname: '$CT_HOSTNAME' (Kleinbuchstaben, Ziffern, Bindestrich)"
    fi
    if [[ -n "$CT_ID" ]] && ! [[ "$CT_ID" =~ ^[0-9]+$ && "$CT_ID" -ge 100 ]]; then
        die "Ungültige CT-ID: '$CT_ID' (ab 100)"
    fi
    if [[ "$CT_IP" != "dhcp" ]] && ! [[ "$CT_IP" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}/[0-9]{1,2}$ ]]; then
        die "--ip muss 'dhcp' oder CIDR sein (z. B. 192.168.178.50/24)"
    fi
}

print_help() {
    cat <<'EOF'
🔎 NetzBlick – Proxmox-Installer (lesende Infrastruktur-Analyse, kein Pentest)

Installation:   bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/NetzBlickServer/main/install/netzblick.sh)"

Optionen (hinter dem schließenden Anführungszeichen anhängen, z. B. ... " --id 215):
  --id ID            Container-ID (Default: nächste freie ID)
  --hostname NAME    Container-Hostname (Default: netzblick)
  --storage NAME     Storage für rootfs (Default: automatisch – Thin-Pools vor dir)
  --rootfs GB        Disk-Größe (Default: 6, mindestens 4)
  --cores N          vCPUs (Default: 2)
  --memory MB        RAM (Default: 1024, mindestens 512)
  --swap MB          Swap (Default: 512)
  --bridge BR        Netzwerk-Bridge (Default: vmbr0)
  --ip CIDR          Statt DHCP, z. B. 192.168.178.50/24 (+ --gateway 192.168.178.1)
  --gateway GW       Gateway für statische IP
  --password PW      Root-Passwort (Default: automatisch generiert)
  --sshkey PFAD      Public-Key-Datei oder URL – ssh-key-Login als root im CT
  --port PORT        Weboberflächen-Port (Default: 8090)
  --bind ADDR        Bind-Adresse der Oberfläche (Default: 0.0.0.0; 127.0.0.1 = nur
                     im CT/Loopback, per SSH-Tunnel zugreifen)
  --model NAME       OpenRouter-Modell (Default: openrouter/auto)
  --openrouter-key K OpenRouter-Key (sk-or-…). Alternativ später im UI unter
                     Einstellungen setzen. Bleibt in /etc/netzblick/netzblick.env.
  --ref REF          Git-Ref des Repos (Default: main)
  --repo OWNER       GitHub-Owner des Repos (Default: HatchetMan111)
  --non-interactive  Keine Rückfragen; Defaults + Umgebungsvariablen verwenden
                     (CTID CPU RAM DISK STATIC_IP GATEWAY STORAGE CT_PASSWORD
                      PORT OPENROUTER_API_KEY)
  --force            Vorhandenen Container mit gleichem Hostnamen löschen und neu anlegen
  --yes / -y         Rückfragen überspringen
  --update           NetzBlick im bestehenden Container aktualisieren
                     (Code + Abhängigkeiten; .env und Daten bleiben)
  --uninstall        Container stoppen und löschen (ALLE Daten gehen verloren!)
  --status           Status anzeigen
  --debug            Vollständiges bash -x-Trace

  Modus:  Install (Default) / --update / --uninstall / --status
EOF
}

# ── In-Container-Setup-Script (idempotent) ─────────────────────────────────
# ACHTUNG: QUOTETER Heredoc ('INNEREOF') – nichts wird vom HOST-Script
# expandiert. Alle Werte kommen als Umgebungsvariablen via `pct exec -- env …`
# in den Container. Das vermeidet Escaping-Gruben komplett.
write_inner_script() {
    cat > "$TMP_DIR/setup-inner.sh" <<'INNEREOF'
#!/usr/bin/env bash
# =============================================================================
# NetzBlick In-Container-Setup (idempotent – sicher für Update & Re-Run)
# Variablen via env: APP_DIR, CONF_DIR, PORT, BIND_ADDR, PORT_SET, MODEL,
#   MODEL_SET, OPENROUTER_KEY, ARCHIVE_URL, UPDATE_MODE, INSTALLER_VERSION
# =============================================================================
set -Eeuo pipefail
trap 'echo "✘ Setup-Fehler: exit $? in Zeile $LINENO: $BASH_COMMAND" >&2' ERR
export DEBIAN_FRONTEND=noninteractive
export LC_ALL=C
export PATH="${PATH}:/usr/local/sbin:/usr/local/bin"

err(){ echo "✘ $1" >&2; }
ok(){ echo "✔ $1"; }
warn(){ echo "⚠ $1"; }
die(){ err "$1"; exit 1; }

: "${APP_DIR:?APP_DIR fehlt (env)}"
: "${CONF_DIR:?CONF_DIR fehlt (env)}"
: "${PORT:?PORT fehlt (env)}"
: "${ARCHIVE_URL:?ARCHIVE_URL fehlt (env)}"
: "${INSTALLER_VERSION:?INSTALLER_VERSION fehlt (env)}"
BIND_ADDR="${BIND_ADDR:-0.0.0.0}"
PORT_SET="${PORT_SET:-1}"
MODEL="${MODEL:-openrouter/auto}"
MODEL_SET="${MODEL_SET:-0}"
OPENROUTER_KEY="${OPENROUTER_KEY:-}"
UPDATE_MODE="${UPDATE_MODE:-0}"
DATA_DIR="/var/lib/netzblick"
ENV_FILE="${CONF_DIR}/netzblick.env"

# Resolver-Dateien für den apt-Sandbox-Benutzer _apt lesbar machen
chmod 0644 /etc/resolv.conf /etc/hosts /etc/hostname 2>/dev/null || true

apt_update() {
    # apt lädt als Benutzer _apt – kann der die Resolver-Dateien nicht lesen,
    # stirbt apt trotz funktionierendem DNS. Dann: Sandbox ab, erneut.
    if ! apt-get update -qq; then
        warn "apt-get update fehlgeschlagen – schalte die apt-Sandbox ab und versuche es erneut"
        mkdir -p /etc/apt/apt.conf.d
        echo 'APT::Sandbox::User "root";' > /etc/apt/apt.conf.d/99netzblick-sandbox
        apt-get update -qq || return 1
    fi
}

echo ">>> Basis-Pakete installieren (python3, venv, curl, openssl) ..."
apt_update || die "apt-get update schlägt auch mit abgeschalteter Sandbox fehl.\n  Debug: pct enter <CT> && apt-get update && cat /etc/resolv.conf"
pkgs=(curl ca-certificates openssl python3 python3-venv)
apt-get install -y -qq "${pkgs[@]}" >/dev/null \
    || die "Basis-Pakete lassen sich nicht installieren.\n  Debug: pct enter <CT> && apt-get install ${pkgs[*]}"
command -v python3 >/dev/null 2>&1 || die "python3 fehlt nach apt-get install."
ok "Basis-Pakete vorhanden ($(python3 --version 2>&1))"

echo ">>> DNS gegen DHCP-Überschreiben absichern ..."
mkdir -p /etc/dhcp/dhclient-enter-hooks.d
printf '# NetzBlick: resolv.conf nicht von DHCP überschreiben lassen\nmake_resolv_conf() { :; }\n' \
    > /etc/dhcp/dhclient-enter-hooks.d/no-dns
chmod 0644 /etc/resolv.conf /etc/hosts /etc/hostname 2>/dev/null || true

echo ">>> Repository-Archiv laden (${ARCHIVE_URL}) ..."
SRC="$(mktemp -d /tmp/netzblick-src.XXXXXX)"
fetch() { # URL OUTFILE
    curl -fsSL --proto-redir =https --retry 3 --retry-delay 2 -o "$2" "$1"
}
fetch "$ARCHIVE_URL" "$SRC/repo.tar.gz" \
    || die "Repository-Archiv nicht ladbar (${ARCHIVE_URL}).\n  Debug: pct enter <CT> && curl -fsSL --proto-redir =https --retry 3 -o /tmp/repo.tar.gz ${ARCHIVE_URL}\n  Prüfen: existiert das Repo/der Ref? DNS im Container? (getent hosts github.com)"
tar -xzf "$SRC/repo.tar.gz" -C "$SRC" --strip-components=1 \
    || die "Repository-Archiv lässt sich nicht entpacken.\n  Debug: ls -l $SRC/repo.tar.gz"
for f in app/main.py app/requirements.txt web/dist/index.html deploy/netzblick.service deploy/netzblick-run.sh deploy/netzblick.env.example; do
    if [[ ! -f "$SRC/$f" ]]; then
        die "Repository-Archiv unvollständig: $f fehlt."
    fi
done
ok "Repository-Archiv geladen (Installer v${INSTALLER_VERSION})"

echo ">>> Systembenutzer netzblick prüfen ..."
if ! id -u netzblick >/dev/null 2>&1; then
    useradd --system --home-dir "$DATA_DIR" --shell /usr/sbin/nologin netzblick \
        || die "Benutzer netzblick lässt sich nicht anlegen."
fi
ok "Benutzer netzblick vorhanden"

echo ">>> Dienst stoppen (Update-sicher) ..."
if systemctl is-active --quiet netzblick 2>/dev/null; then
    systemctl stop netzblick || true
fi

echo ">>> Dateien installieren (${APP_DIR}) ..."
install -d -m 0755 "$APP_DIR" "$APP_DIR/web"
install -d -m 0750 "$CONF_DIR"
install -d -m 0750 "$DATA_DIR"
rm -rf "$APP_DIR/app.new" "$APP_DIR/web/dist.new"
install -d -m 0755 "$APP_DIR/app.new"
cp -a "$SRC/app/." "$APP_DIR/app.new/"
install -d -m 0755 "$APP_DIR/web/dist.new"
cp -a "$SRC/web/dist/." "$APP_DIR/web/dist.new/"
rm -rf "$APP_DIR/app" "$APP_DIR/web/dist"
mv "$APP_DIR/app.new" "$APP_DIR/app"
mv "$APP_DIR/web/dist.new" "$APP_DIR/web/dist"
install -o root -g root -m 0755 "$SRC/deploy/netzblick-run.sh" "$APP_DIR/run.sh"
install -o root -g root -m 0644 "$SRC/deploy/netzblick.service" /etc/systemd/system/netzblick.service
install -o root -g root -m 0644 "$SRC/deploy/netzblick.env.example" "${CONF_DIR}/netzblick.env.example"
chown -R root:root "$APP_DIR/app" "$APP_DIR/web" 2>/dev/null || true
chown netzblick:netzblick "$DATA_DIR" 2>/dev/null || true
ok "Dateien installiert"

echo ">>> Python-Umgebung einrichten (venv) ..."
if [[ ! -x "$APP_DIR/venv/bin/python" ]]; then
    python3 -m venv "$APP_DIR/venv" || die "python3 -m venv fehlgeschlagen.\n  Debug: pct enter <CT> && python3 -m venv $APP_DIR/venv"
fi
"$APP_DIR/venv/bin/pip" install --quiet --upgrade pip >/dev/null 2>&1 || warn "pip-Upgrade übersprungen"
"$APP_DIR/venv/bin/pip" install --quiet --no-input -r "$APP_DIR/app/requirements.txt" \
    || die "pip install der Abhängigkeiten fehlgeschlagen.\n  Debug: pct enter <CT> && $APP_DIR/venv/bin/pip install -r $APP_DIR/app/requirements.txt"
ok "Abhängigkeiten installiert"

echo ">>> Konfiguration schreiben (${ENV_FILE}) ..."
touch "$ENV_FILE"
chmod 600 "$ENV_FILE"
if [[ -s "$ENV_FILE" && -n "$(tail -c 1 "$ENV_FILE")" ]]; then
    printf '\n' >> "$ENV_FILE"   # Datei ohne Zeilenende -> sonst klebt der nächste Eintrag dran
fi
dotenv_set() { # KEY VALUE – ersetzt vorhandene Zeile oder hängt an
    local key="$1" value="$2" found=0 line
    local tmp="${ENV_FILE}.tmp.$$"
    while IFS= read -r line || [[ -n "$line" ]]; do
        case "$line" in
            "$key"=*) printf '%s=%s\n' "$key" "$value"; found=1 ;;
            *)        printf '%s\n' "$line" ;;
        esac
    done < "$ENV_FILE" > "$tmp"
    if [[ "$found" -eq 0 ]]; then
        printf '%s=%s\n' "$key" "$value" >> "$tmp"
    fi
    chmod 600 "$tmp"
    mv -f "$tmp" "$ENV_FILE"
}
dotenv_set_if_missing() { # KEY VALUE
    if ! grep -q "^$1=" "$ENV_FILE"; then
        printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
    fi
}

if [[ "$UPDATE_MODE" == "0" ]]; then
    dotenv_set NETZBLICK_HOST "$BIND_ADDR"
    dotenv_set NETZBLICK_PORT "$PORT"
    dotenv_set NETZBLICK_DATA_DIR "$DATA_DIR"
    dotenv_set NETZBLICK_WEB_DIST "$APP_DIR/web/dist"
    dotenv_set NETZBLICK_ADMIN_USER "admin"
    dotenv_set NETZBLICK_SEED_DEMO "1"
    dotenv_set NETZBLICK_MODEL "$MODEL"
    dotenv_set_if_missing NETZBLICK_ADMIN_PASSWORD ""
    dotenv_set_if_missing OPENROUTER_API_KEY ""
else
    dotenv_set_if_missing NETZBLICK_HOST "$BIND_ADDR"
    dotenv_set_if_missing NETZBLICK_PORT "$PORT"
    dotenv_set_if_missing NETZBLICK_DATA_DIR "$DATA_DIR"
    dotenv_set_if_missing NETZBLICK_WEB_DIST "$APP_DIR/web/dist"
    dotenv_set_if_missing NETZBLICK_ADMIN_USER "admin"
    dotenv_set_if_missing NETZBLICK_SEED_DEMO "1"
    dotenv_set_if_missing NETZBLICK_MODEL "$MODEL"
    dotenv_set_if_missing NETZBLICK_ADMIN_PASSWORD ""
    dotenv_set_if_missing OPENROUTER_API_KEY ""
    if [[ "$PORT_SET" == "1" ]]; then
        dotenv_set NETZBLICK_PORT "$PORT"
    fi
    if [[ "$MODEL_SET" == "1" ]]; then
        dotenv_set NETZBLICK_MODEL "$MODEL"
    fi
fi
if [[ -n "$OPENROUTER_KEY" ]]; then
    dotenv_set OPENROUTER_API_KEY "$OPENROUTER_KEY"
fi
chmod 600 "$ENV_FILE"
ok "Konfiguration geschrieben"

echo ">>> systemd-Dienst aktivieren und starten ..."
systemctl daemon-reload
systemctl enable netzblick >/dev/null 2>&1 || true
systemctl restart netzblick || die "netzblick.service startet nicht.\n  Debug: pct enter <CT> && systemctl status netzblick && journalctl -u netzblick -e"
ok "Dienst netzblick gestartet"

echo ">>> Health prüfen (http://127.0.0.1:${PORT}/health) ..."
tries=0
until curl -fsS --max-time 4 "http://127.0.0.1:${PORT}/health" 2>/dev/null | grep -q '"ok": *true'; do
    tries=$((tries + 1))
    if [[ $tries -ge 30 ]]; then
        systemctl status netzblick --no-pager 2>&1 | tail -n 20 || true
        die "NetzBlick antwortet nicht auf /health.\n  Debug: pct enter <CT> && journalctl -u netzblick -n 80 --no-pager && cat ${ENV_FILE}"
    fi
    sleep 1
done
ok "Health-Endpunkt meldet ok=true"
rm -rf "$SRC"
INNEREOF
    chmod 700 "$TMP_DIR/setup-inner.sh"
}

run_inner_setup() {
    local ct_id="$1" update_mode="0"
    header "⚙️  Richte NetzBlick im Container $ct_id ein"
    if $UPDATE; then
        update_mode="1"
    fi
    write_inner_script
    local archive_url="$ARCHIVE_URL"
    if [[ -z "$archive_url" ]]; then
        archive_url="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/${REPO_REF}.tar.gz"
    fi
    pct push "$ct_id" "$TMP_DIR/setup-inner.sh" /root/netzblick-setup.sh
    # Variablen via env in den Container (kein Expansion-Heredoc → keine
    # Escaping-Gruben). set -o pipefail: ein Crash im Inner-Script darf nicht
    # durch `tee` maskiert werden.
    # shellcheck disable=SC2016  # Absicht: Container-Shell expandiert $?
    pct exec "$ct_id" -- env \
        APP_DIR="$APP_DIR" CONF_DIR="$CONF_DIR" \
        PORT="$UI_PORT" BIND_ADDR="$UI_BIND" PORT_SET="$PORT_SET" \
        MODEL="$MODEL" MODEL_SET="$MODEL_SET" OPENROUTER_KEY="$OPENROUTER_KEY" \
        ARCHIVE_URL="$archive_url" INSTALLER_VERSION="$INSTALLER_VERSION" \
        UPDATE_MODE="$update_mode" \
        bash -c 'set -o pipefail; bash /root/netzblick-setup.sh 2>&1 | tee /var/log/netzblick-setup.log'
}

# ── Verifikation ───────────────────────────────────────────────────────────
verify_installation() {
    local ct_id="$1" tries=0 code=""

    header "✅ Verifikation"

    # systemd-Service aktiv?
    while true; do
        if pct exec "$ct_id" -- systemctl is-active --quiet netzblick 2>/dev/null; then
            ok "Service netzblick läuft (systemctl is-active)"
            break
        fi
        tries=$((tries + 1))
        if [[ $tries -ge 30 ]]; then
            die "Service netzblick läuft nicht.\n  Debug: pct exec $ct_id -- journalctl -u netzblick -e && pct exec $ct_id -- systemctl status netzblick"
        fi
        sleep 1
    done

    # Web-UI im CT? (curl -w gibt bei Verbindungsfehler bereits 000 aus –
    # NIE zusätzlich || echo 000 anhängen, sonst falsch-positiv.)
    tries=0
    code="000"
    while true; do
        code=$(pct exec "$ct_id" -- curl -s -o /dev/null --max-time 4 -L -w '%{http_code}' \
               "http://127.0.0.1:${UI_PORT}/" || true)
        if [[ "$code" =~ ^[2][0-9][0-9]$ ]]; then
            ok "Web-UI antwortet im Container (HTTP ${code} auf Port ${UI_PORT})"
            break
        fi
        tries=$((tries + 1))
        if [[ $tries -ge 30 ]]; then
            die "Web-UI antwortet nicht (letzter HTTP-Code: ${code:-unbekannt}).\n  Debug: pct exec $ct_id -- journalctl -u netzblick -n 80 --no-pager"
        fi
        sleep 2
    done
    if pct exec "$ct_id" -- curl -fsS --max-time 5 "http://127.0.0.1:${UI_PORT}/health" 2>/dev/null \
            | grep -q '"ok": *true'; then
        ok "Health-Endpunkt meldet ok=true"
    else
        die "Health-Endpunkt liefert kein ok=true.\n  Debug: pct exec $ct_id -- curl -s http://127.0.0.1:${UI_PORT}/health"
    fi

    # Erreichbarkeit vom PROXMOX-HOST aus (die Nutzer-URL läuft über die CT-IP).
    local ct_ip="" host_code=""
    ct_ip=$(get_ct_ip "$ct_id")
    if [[ -n "$ct_ip" ]]; then
        host_code=$(curl -s -o /dev/null -L -w '%{http_code}' --max-time 5 \
                    "http://${ct_ip}:${UI_PORT}/health" || true)
        if [[ "$host_code" == "200" ]]; then
            ok "Vom Host erreichbar: http://${ct_ip}:${UI_PORT} (HTTP ${host_code})"
        else
            warn "Im CT OK, aber vom Proxmox-Host nicht erreichbar (HTTP ${host_code:-000} über http://${ct_ip}:${UI_PORT})."
            info "Prüfe CT-Firewall (pct config $ct_id | grep -E 'net0|firewall') und Bridge-Setup."
        fi
    fi
}

# ── Zusammenfassung ────────────────────────────────────────────────────────
print_summary() {
    local ct_id="$1" ct_ip="" initial_pw=""
    ct_ip=$(get_ct_ip "$ct_id")
    if [[ -z "$ct_ip" ]]; then
        ct_ip="<CT-IP>"
    fi
    # shellcheck disable=SC2016  # Absicht: Container-Shell expandiert den Pfad
    initial_pw=$(pct exec "$ct_id" -- sh -c 'cat /var/lib/netzblick/initial-admin-password.txt 2>/dev/null' 2>/dev/null | tr -d '[:space:]' || true)

    header "🔎  NetzBlick ist bereit!"
    echo ""
    echo "  Oberfläche:  http://${ct_ip}:${UI_PORT}"
    echo "  Container:   CT ${ct_id} (${CT_HOSTNAME}), ${CT_CORES} vCPU, ${CT_MEMORY} MB RAM, ${CT_ROOTFS} GB Disk"
    echo "  Dienst:      ${SERVICE_NAME}.service (User netzblick, StateDirectory /var/lib/netzblick)"
    echo "  Konfig:      /etc/netzblick/netzblick.env"
    echo ""
    echo "  Anmeldung:   Benutzer admin"
    if [[ -n "$initial_pw" ]]; then
        echo -e "               Passwort (einmalig): ${BOLD}${initial_pw}${NC}"
        echo "               → bitte unter Einstellungen → Passwort sofort ändern."
    else
        echo "               Passwort: beim ersten Start erzeugt unter"
        echo "               /var/lib/netzblick/initial-admin-password.txt (0600)"
        echo -e "               Lesen:          pct exec ${ct_id} -- cat /var/lib/netzblick/initial-admin-password.txt"
    fi
    echo ""
    echo "  Nächste Schritte:"
    echo "  1. Oberfläche öffnen und anmelden. Demo-Assets zeigen die Oberfläche, ohne"
    echo "     etwas zu senden (Einstellungen → Demo-Daten löschen)."
    echo "  2. „Selbsttest starten“ prüft nur 127.0.0.1 (den Container selbst) – nichts geht kaputt."
    echo "  3. Eigene Geräte als Assets anlegen (private IPs sofort nutzbar)."
    echo "     Öffentliche Ziele brauchen einen DNS-TXT- oder Datei-Nachweis."
    echo "  4. Optional: OpenRouter-Key unter Einstellungen eintragen – erst dann wird"
    echo "     ein KI-Bericht erzeugt; die Anfrage ist vorher einsehbar."
    echo ""
    echo -e "  ${CYAN}Nützliche Befehle (exakt kopierbar):${NC}"
    echo "  Status:      ${ONE_LINER} --status"
    echo "  Update:      ${ONE_LINER} --update"
    echo "  Deinstall:   ${ONE_LINER} --uninstall"
    echo "  Logs:        pct exec ${ct_id} -- journalctl -u netzblick -f"
    echo "  Setup-Log:   pct exec ${ct_id} -- tail -n 50 /var/log/netzblick-setup.log"
    echo ""
    warn "Die Oberfläche ist ohne TLS nur fürs LAN gedacht – nicht ungeschützt ins"
    warn "Internet öffnen. Für Fernzugriff: Reverse-Proxy mit HTTPS oder SSH-Tunnel"
    warn "(ssh -L ${UI_PORT}:127.0.0.1:${UI_PORT} root@<proxmox-host>)."
    warn "NetzBlick prüft rein lesend – es ist kein vollständiger Pentest und keine"
    warn "Garantie, dass nichts übersehen wurde. Nur eigene Ziele oder mit Freigabe."
    if [[ "$CT_IP" == "dhcp" ]]; then
        warn "CT hat DHCP – die IP kann sich ändern. Empfohlen: DHCP-Reservierung im"
        warn "Router oder Neuinstallation mit --ip 192.168.x.y/24 --gateway 192.168.x.1."
    fi
}

# ── Install ────────────────────────────────────────────────────────────────
do_install() {
    header "🔎 Installiere NetzBlick (LXC)"
    info "Installer-Version: v${INSTALLER_VERSION}"

    if [[ $EUID -ne 0 ]]; then
        die "Bitte als root ausführen (auf dem Proxmox-Host)."
    fi
    if ! command -v pct >/dev/null 2>&1; then
        die "pct nicht gefunden – das Script muss auf einem Proxmox-VE-Host laufen."
    fi
    # Bereits vorhanden?
    local existing
    existing=$(find_ct_id_by_hostname)
    if [[ -n "$existing" ]]; then
        if $FORCE_RECREATE; then
            if ! $ASSUME_YES; then
                if [[ "$NON_INTERACTIVE" == "1" ]]; then
                    die "--force ohne --yes im nicht-interaktiven Modus – nichts gelöscht.\n  Erzwingen:  ${ONE_LINER} --force --yes"
                fi
                local answer=""
                warn "Container $existing ($CT_HOSTNAME) wird mit ALLEN Daten gelöscht."
                if ! read -r -t 60 -p "Wirklich neu aufsetzen? (ja/NEIN): " answer; then
                    die "Keine Bestätigung erhalten – nichts gelöscht.\n  Erzwingen:  ${ONE_LINER} --force --yes"
                fi
                if [[ "$answer" != "ja" ]]; then
                    die "Abgebrochen – nichts gelöscht."
                fi
            fi
            warn "--force: stoppe und lösche Container $existing."
            pct stop "$existing" || true
            pct destroy "$existing" --purge
        else
            die "Container $existing ($CT_HOSTNAME) existiert bereits.\n  Update:  ${ONE_LINER} --update\n  Neu aufsetzen:  ${ONE_LINER} --force"
        fi
    fi
    if [[ -n "$CT_ID" ]]; then
        if pct status "$CT_ID" &>/dev/null || qm status "$CT_ID" &>/dev/null; then
            die "Die ID $CT_ID ist bereits vergeben.\n  Frei lassen (nächste freie ID) oder eine andere --id wählen."
        fi
    fi

    # Debian-Template sicherstellen (13 bevorzugt; Arch-Filter gegen Fremd-Arch!)
    header "🧱 Container-Template"
    local arch template="" t_arch tmpl_storage
    arch=$(host_arch)
    if [[ -z "$arch" ]]; then
        die "Host-Architektur $(uname -m) wird nicht unterstützt (amd64/arm64 erwartet)."
    fi
    info "Host-Architektur: $(uname -m) → Template-Suffix '${arch}'"
    tmpl_storage=$(find_template_storage)
    template=$(pveam list "$tmpl_storage" 2>/dev/null | pick_template "$arch")
    if [[ -z "$template" ]]; then
        info "Kein passendes Debian-12/13-Template (${arch}) auf '${tmpl_storage}' vorhanden – lade es herunter ..."
        pveam update
        template=$(pveam available --section system 2>/dev/null | pick_template "$arch")
        if [[ -z "$template" ]]; then
            die "Kein debian-12/13-standard-Template für ${arch} gefunden (pveam available leer?)."
        fi
        pveam download "$tmpl_storage" "$template"
    fi
    ok "Template: $tmpl_storage:$template"

    # Gegenprobe: geladenes Template muss zur Host-Architektur passen.
    t_arch="${template%.tar*}"      # debian-13-standard_13.6-1_amd64
    t_arch="${t_arch##*_}"          # amd64
    if [[ "$t_arch" != "$arch" ]]; then
        die "Template '${template}' passt nicht zur Host-Architektur ($(uname -m) → ${arch}).\n  Bitte ein ${arch}-Template bereitstellen: pveam available --section system | grep ${arch}"
    fi

    # Storage: automatisch (Thin-Pool vor dir) oder --storage
    header "💾 Storage"
    if [[ -z "$CT_STORAGE" ]]; then
        CT_STORAGE=$(detect_storage)
        if [[ -z "$CT_STORAGE" ]]; then
            die "Kein Storage für Container (rootdir) gefunden.\n  Übersicht: pvesm status   – dann: ${ONE_LINER} --storage NAME"
        fi
        info "Automatisch gewählt: ${CT_STORAGE} (Typ $(storage_type "$CT_STORAGE"))"
    fi
    if [[ "$(storage_type "$CT_STORAGE")" == "dir" ]]; then
        warn "Storage '${CT_STORAGE}' ist ein dir-Storage (liegt auf dem Dateisystem des Hosts,"
        warn "meist der Host-Root-Platte). Kein Thin-Pool (local-lvm/ZFS) gefunden –"
        warn "bei Bedarf: ${ONE_LINER} --storage local-lvm"
    fi
    if ! pvesm status 2>/dev/null | awk -v s="$CT_STORAGE" '$1==s {f=1} END {exit f ? 0 : 1}'; then
        die "Storage '$CT_STORAGE' existiert nicht auf diesem Host.\n  Übersicht: pvesm status"
    fi
    local free_mb
    free_mb=$(storage_free_mb "$CT_STORAGE")
    if [[ "$free_mb" -gt 0 && "$free_mb" -lt $(( CT_ROOTFS * 1024 )) ]]; then
        warn "Storage '${CT_STORAGE}' hat nur ~${free_mb} MB frei – ${CT_ROOTFS} GB angefragt."
    fi
    ok "Container-Disk: ${CT_STORAGE}, ${CT_ROOTFS} GB"

    # ID & Passwort
    if [[ -z "$CT_ID" ]]; then
        CT_ID=$(find_free_id)
        info "Nächste freie CT-ID: $CT_ID"
    fi
    if [[ -z "$CT_PASSWORD" ]]; then
        CT_PASSWORD=$(openssl rand -base64 12 2>/dev/null || true)
        if [[ -z "$CT_PASSWORD" ]]; then
            CT_PASSWORD="netzblick-$(date +%s)"
        fi
    fi

    # Container anlegen
    header "🚀 Erzeuge Container $CT_ID ($CT_HOSTNAME)"
    local net0="name=eth0,bridge=${CT_BRIDGE},ip=${CT_IP}"
    if [[ -n "$CT_GATEWAY" ]]; then
        net0+=",gateway=${CT_GATEWAY}"
    fi
    net0+=",firewall=0"
    local ssh_keys_args=()
    if [[ -n "$CT_SSHKEY" ]]; then
        if [[ "$CT_SSHKEY" == http://* || "$CT_SSHKEY" == https://* ]]; then
            info "Lade SSH-Public-Key herunter ..."
            if command -v curl >/dev/null 2>&1; then
                curl -fsSL --retry 3 -o "$TMP_DIR/sshkey.pub" "$CT_SSHKEY" \
                    || die "SSH-Key-URL nicht ladbar: $CT_SSHKEY"
            elif command -v wget >/dev/null 2>&1; then
                wget -q --tries=3 -O "$TMP_DIR/sshkey.pub" "$CT_SSHKEY" \
                    || die "SSH-Key-URL nicht ladbar: $CT_SSHKEY"
            else
                die "Weder curl noch wget vorhanden – SSH-Key-URL nicht ladbar.\n  curl/wget installieren oder --sshkey mit einer lokalen Datei nutzen."
            fi
        elif [[ -f "$CT_SSHKEY" ]]; then
            cp "$CT_SSHKEY" "$TMP_DIR/sshkey.pub"
        else
            die "SSH-Key-Datei nicht gefunden: $CT_SSHKEY"
        fi
        if [[ ! -s "$TMP_DIR/sshkey.pub" ]]; then
            die "SSH-Key-Datei ist leer: $CT_SSHKEY"
        fi
        SSH_KEY_FILE="$TMP_DIR/sshkey.pub"
        ok "SSH-Public-Key wird in den Container installiert (ssh-key-Login als root)"
        ssh_keys_args=(--ssh-public-keys "$SSH_KEY_FILE")
    fi
    pct create "$CT_ID" "${tmpl_storage}:vztmpl/${template}" \
        --hostname "$CT_HOSTNAME" \
        --cores "$CT_CORES" \
        --memory "$CT_MEMORY" \
        --swap "$CT_SWAP" \
        --rootfs "${CT_STORAGE}:${CT_ROOTFS}" \
        --net0 "$net0" \
        --unprivileged 1 \
        --features nesting=1,keyctl=1 \
        --onboot 1 \
        --start 1 \
        --password "$CT_PASSWORD" \
        "${ssh_keys_args[@]}"
    verify_ct_started "$CT_ID"

    wait_for_ct_network "$CT_ID"
    verify_ct_dns "$CT_ID"

    run_inner_setup "$CT_ID"
    verify_installation "$CT_ID"
    print_summary "$CT_ID"
}

# ── Update ─────────────────────────────────────────────────────────────────
do_update() {
    header "🔄 Update NetzBlick (Code + Abhängigkeiten; .env und Daten bleiben)"
    if [[ $EUID -ne 0 ]]; then
        die "Bitte als root ausführen (auf dem Proxmox-Host)."
    fi
    local ct_id
    ct_id=$(resolve_ct_id)
    if [[ -z "$ct_id" ]]; then
        die "Kein Container mit Hostname '$CT_HOSTNAME' gefunden.\n  Erst installieren:  ${ONE_LINER}\n  Oder per ID:  ${ONE_LINER} --update --id <CT-ID>"
    fi
    CT_ID="$ct_id"
    UPDATE=true

    ensure_ct_running "$ct_id"
    verify_ct_dns "$ct_id"

    # Bei --update ohne --port den konfigurierten Port aus der .env übernehmen,
    # sonst würde die Health-Prüfung gegen den Default-Port laufen.
    if [[ "$PORT_SET" != "1" ]]; then
        local env_port
        env_port=$(get_env_value "$ct_id" NETZBLICK_PORT)
        if [[ "$env_port" =~ ^[0-9]+$ ]]; then
            UI_PORT="$env_port"
        fi
    fi

    run_inner_setup "$ct_id"
    verify_installation "$ct_id"

    ok "Update abgeschlossen – Konfiguration und Daten blieben erhalten."
    print_summary "$ct_id"
}

# ── CT finden (Hostname oder --id) ─────────────────────────────────────────
resolve_ct_id() {
    if [[ -n "$CT_ID" ]]; then
        if pct status "$CT_ID" &>/dev/null; then
            echo "$CT_ID"
        else
            warn "Kein Container mit ID $CT_ID gefunden."
        fi
        return 0
    fi
    find_ct_id_by_hostname
}

# ── Uninstall ──────────────────────────────────────────────────────────────
do_uninstall() {
    header "🗑️  Deinstalliere NetzBlick"
    if [[ $EUID -ne 0 ]]; then
        die "Bitte als root ausführen (auf dem Proxmox-Host)."
    fi
    local ct_id
    ct_id=$(resolve_ct_id)
    if [[ -z "$ct_id" ]]; then
        warn "Kein Container mit Hostname '$CT_HOSTNAME' gefunden – nichts zu tun."
        return 0
    fi
    CT_ID="$ct_id"

    warn "Container $ct_id wird GESTOPPT und GELÖSCHT."
    warn "ALLE Daten gehen verloren: SQLite-DB, Assets, Scans, Berichte, Setup-Logs."
    if ! $ASSUME_YES; then
        if [[ "$NON_INTERACTIVE" == "1" ]]; then
            die "Nicht-interaktiv ohne --yes – nichts gelöscht.\n  Erzwingen:  ${ONE_LINER} --uninstall --yes"
        fi
        local answer=""
        if ! read -r -t 60 -p "Wirklich löschen? (ja/NEIN): " answer; then
            die "Keine Bestätigung erhalten (nicht-interaktiv?) – nichts gelöscht.\n  Erzwingen:  ${ONE_LINER} --uninstall --yes"
        fi
        if [[ "$answer" != "ja" ]]; then
            info "Abgebrochen – nichts gelöscht."
            return 0
        fi
    fi
    pct stop "$ct_id" || true
    pct destroy "$ct_id" --purge
    ok "Container $ct_id entfernt."
}

# ── Status ─────────────────────────────────────────────────────────────────
do_status() {
    header "📊 Status NetzBlick"
    info "Installer-Version: v${INSTALLER_VERSION}"

    local ct_id
    ct_id=$(resolve_ct_id)
    if [[ -z "$ct_id" ]]; then
        warn "Kein Container mit Hostname '$CT_HOSTNAME' gefunden."
        info "Installieren:  ${ONE_LINER}"
        return 0
    fi
    CT_ID="$ct_id"

    pct list 2>/dev/null | awk -v id="$ct_id" '$1==id {print "Container:  " $1 " (" $2 ") – " $NF}'

    local state
    state=$(pct status "$ct_id" 2>/dev/null | awk '{print $2}' || true)
    if [[ "$state" != "running" ]]; then
        warn "Container $ct_id ist nicht gestartet (${state:-unbekannt}) – Service/Web-UI ohne Start nicht prüfbar."
        info "Starten:    pct start $ct_id"
        return 0
    fi

    if pct exec "$ct_id" -- systemctl is-active --quiet netzblick 2>/dev/null; then
        ok "Service:    netzblick läuft (systemctl is-active)"
    else
        err "Service:    netzblick läuft NICHT"
        info "Logs:       pct exec $ct_id -- journalctl -u netzblick -e"
    fi

    local port bind ct_ip
    port=$(get_env_value "$ct_id" NETZBLICK_PORT)
    port="${port:-$DEFAULT_PORT}"
    bind=$(get_env_value "$ct_id" NETZBLICK_HOST)
    bind="${bind:-$DEFAULT_BIND}"
    ct_ip=$(get_ct_ip "$ct_id")

    local health=""
    health=$(pct exec "$ct_id" -- curl -fsS --max-time 5 "http://127.0.0.1:${port}/health" 2>/dev/null || true)
    if grep -q '"ok": *true' <<< "$health"; then
        ok "Health:     /health meldet ok=true (Port ${port}, Bind ${bind})"
    else
        err "Health:     /health antwortet nicht wie erwartet (Port ${port})"
    fi
    if [[ -n "$ct_ip" ]]; then
        info "Adresse:    http://${ct_ip}:${port}"
    fi
    info "Konfig:     /etc/netzblick/netzblick.env (Port ${port}, Bind ${bind})"
    info "Update:     ${ONE_LINER} --update"
}

# ── Hauptprogramm ──────────────────────────────────────────────────────────
TMP_DIR=$(mktemp -d "/tmp/${APP_NAME}-installer.XXXXXX")
parse_args "$@"

if $STATUS_CHECK; then
    do_status
    exit 0
fi
if $UNINSTALL; then
    do_uninstall
    exit 0
fi
if $UPDATE; then
    do_update
    exit 0
fi
do_install
