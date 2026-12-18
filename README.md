# 🔎 NetzBlick – Proxmox-Installer

Ein-Klick-Installer für **NetzBlick** – eine selbst gehostete, **rein lesende**
Infrastruktur-Analyse auf Proxmox VE – im Stil der
[Proxmox VE Community Scripts](https://community-scripts.github.io/ProxmoxVE).

NetzBlick zeigt verständlich, was in deinem eigenen Netz oder auf deiner eigenen
Domain von außen sichtbar ist: offene Ports, TLS-Zertifikate, HTTP-Sicherheitsheader
und DNS-Hygiene (SPF/DMARC). Auf Wunsch erklärt ein OpenRouter-Modell die Befunde
und schlägt eine Reihenfolge vor. Es gibt **einen Demo-Datensatz**, einen
**Selbsttest gegen `127.0.0.1`** und eine **harte Scope-Prüfung** – damit man
eigene Infrastruktur ausprobieren kann, ohne etwas kaputt zu machen.

> Bewusst **kein** ARTEX-/Pentest-Wrapper: NetzBlick sendet keine Exploits, rät keine
> Passwörter, schreibt nichts und braucht weder Docker noch Root im Container.

## Der Einzeiler

Auf dem Proxmox-Host als root:

```bash
bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/NetzBlickServer/main/install/netzblick.sh)"
```

Danach ist NetzBlick erreichbar unter `http://<CT-IP>:8090`. Beim ersten Start wird ein
Admin-Passwort erzeugt und am Ende der Installation einmal angezeigt
(ablesbar unter `/var/lib/netzblick/initial-admin-password.txt` im Container).

## Was der Container bekommt

| | |
|---|---|
| Container | Unprivilegiert, `nesting=1,keyctl=1`, `onboot=1`, Hostname `netzblick`, nächste freie ID |
| Ressourcen | 2 vCPU, 1024 MB RAM, 512 MB Swap, 6 GB Disk (Thin-Pool bevorzugt) |
| Stack | Python 3 + venv (`fastapi`, `uvicorn`, `dnspython`, `cryptography`, `httpx`), SQLite |
| Web-UI | Port **8090** (FastAPI liefert das gebaute React/Vite-Bundle aus – kein Node im Container) |
| systemd | `netzblick.service` (User `netzblick`, `Restart=always`, `ProtectSystem=full`, `NoNewPrivileges=yes`, leere `CapabilityBoundingSet`), nginx/Docker nicht nötig |

### Ressourcen-Tabelle

| Lastprofil | vCPU | RAM | Disk |
|---|---|---|---|
| leicht (Demo ansehen, Oberfläche) | 1 | 512–1024 MB | 4 GB |
| mittel (Standard, mehrere Assets scannen) | 2 | 1024 MB | 6 GB |
| dauerhaft viele Ziele | 2 | 2048 MB | 8–12 GB |

Die Voreinstellung ist „mittel“.

## Optionen

Hinter das schließende Anführungszeichen anhängen, z. B. `... " --id 215`:

```
--id ID            Container-ID (Default: nächste freie)
--hostname NAME    Hostname (Default: netzblick)
--storage NAME     Storage (Default: automatisch – Thin-Pool vor dir)
--rootfs GB        Disk (Default: 6, mindestens 4)
--cores N          vCPUs (Default: 2)
--memory MB        RAM (Default: 1024, mindestens 512)
--swap MB          Swap (Default: 512)
--bridge BR        Bridge (Default: vmbr0)
--ip CIDR          Statische IP statt DHCP (+ --gateway)
--password PW      Root-Passwort (Default: generiert)
--sshkey PFAD      Public-Key-Datei/URL für ssh-Login als root
--port PORT        Weboberflächen-Port (Default: 8090)
--bind ADDR        Bind-Adresse (Default: 0.0.0.0; 127.0.0.1 = nur Loopback/SSH-Tunnel)
--model NAME       OpenRouter-Modell (Default: openrouter/auto)
--openrouter-key K OpenRouter-Key (sk-or-…), landet in /etc/netzblick/netzblick.env (0600)
--ref REF          Git-Ref des Repos (Default: main)
--repo OWNER       GitHub-Owner des Repos (Default: HatchetMan111)
--non-interactive  Keine Rückfragen; Defaults + Umgebungsvariablen (CTID CPU RAM DISK
                   STATIC_IP GATEWAY STORAGE CT_PASSWORD PORT OPENROUTER_API_KEY)
--force            Vorhandenen Container mit gleichem Hostnamen löschen und neu anlegen
--yes / -y         Rückfragen überspringen
--update           Code + Abhängigkeiten aktualisieren (.env und Daten bleiben)
--uninstall        Container stoppen und löschen (ALLE Daten gehen verloren!)
--status           Status anzeigen
--debug            Vollständiges bash -x-Trace
```

## Schritt für Schritt nach dem Paste

1. **Prüfungen**: root, `pct`, Host-Architektur (amd64/arm64).
2. **Template**: sucht Debian-13/12-standard passend zur Architektur auf `local`
   (lädt es bei Bedarf mit `pveam`), prüft die Architektur gegen.
3. **Storage**: bevorzugt Thin-Pools (`lvmthin`/`zfspool`/`btrfs`) vor `dir`, wählt
   aber nur einen Storage mit genug freiem Platz (rootfs + 2 GB Reserve). Ein fast
   voller Thin-Pool wird zugunsten eines `dir`-Storage mit Platz übersprungen; bei
   explizit gewähltem `dir`-Storage (z. B. `--storage local`) gibt es eine Warnung.
4. **Container**: erzeugt unprivilegierten LXC mit `--onboot 1 --start 1`, wartet auf
   Netzwerk und prüft DNS (mit Fallback).
5. **Installation im CT**: `curl`, `openssl`, `python3`, `python3-venv`; legt Benutzer
   `netzblick` an, lädt das Repo-Archiv, installiert Backend + gebautes Frontend nach
   `/opt/netzblick`, richtet das venv ein, schreibt `/etc/netzblick/netzblick.env` (0600),
   installiert und startet `netzblick.service`.
6. **Verifikation**: `systemctl is-active`, HTTP-Check auf `/` im CT, `/health` im CT
   und vom Proxmox-Host aus über die CT-IP.
7. **Zusammenfassung**: URL, CT-ID, Ressourcen, Admin-Benutzer und einmalig das
   generierte Passwort, Update-/Uninstall-/Status-Befehle, Sicherheitshinweise.

## OpenRouter & Datenschutz

- **Ohne Key** bleiben Befunde, Karte, Dienstliste und Markdown-Export vollständig
  nutzbar – nur der KI-Bericht entfällt.
- Der Key kann per `--openrouter-key`, als `OPENROUTER_API_KEY` in der `.env` oder im
  UI unter **Einstellungen** gesetzt werden. Er wird mit `cryptography.Fernet`
  verschlüsselt in SQLite abgelegt (`secret.key` daneben, 0600); ein aus der Umgebung
  gelesener Key bleibt in der Env-Datei.
- **Vor dem Senden** zeigt „KI-Anfrage“ die komplette System-Anweisung und das JSON-Payload.
- Übertragen werden **nur**: Assetname, Ziel, Ports/Dienstnamen/Titel, normalisierte
  Befunde (Schweregrad, Kategorie, Titel, Beobachtung, Empfehlung). **Nie** HTTP-Rohantworten,
  Cookies, Zugangsdaten oder Antwort-Header im Rohformat.
- Die KI erklärt und priorisiert; sie erzeugt keine Befunde und führt keine Tests aus.
- Wer keine Daten an Dritte geben will, deaktiviert „KI-Berichte erlauben“ und nutzt die
  regelbasierten Befunde.

## Sicherheitsmodell

**Was NetzBlick tut (nur lesend):**
- TCP-Verbindungen auf ein **festes, kleines Port-Set** (Standard 9, Web 10, LAN 23 Ports)
- Banner lesen (nicht-HTTP-Ports), TLS-Handshake + Zertifikatsauswertung
- Je Webdienst **ein** `GET /` (keine Cookies, keine Weiterleitungen, kein Body-Upload)
- SPF-/DMARC-Abfrage für öffentliche Domains mit MX-Eintrag
- Pro Ziel höchstens ein Scan, Abbrechen sofort wirksam, Ergebnisse werden gespeichert

**Was NetzBlick nie tut:**
- Exploits, Payloads, Fuzzing, Passwort-Logins, schreibende Requests, UDP-Scans, Lasttests
- Cloud-Metadaten (`169.254.169.254`, `fd00:ec2::254`), Multicast, Broadcast, reservierte Adressen

**Scope-Regeln:**
- Private Ziele (`localhost`, `10/8`, `172.16/12`, `192.168/16`, ULA) sind direkt nutzbar.
- **Öffentliche Ziele** brauchen einen Eigentumsnachweis: DNS-TXT unter
  `_netzblick.<ziel>` **oder** Datei `/.well-known/netzblick-verify.txt` mit dem angezeigten
  Token. Ohne Nachweis bleibt der Scan-Knopf gesperrt; vor jedem Scan wird die Auflösung
  erneut geprüft (ändert sich die IP ins Öffentliche, bricht der Scan ab).
- Das Anlegen eines Assets erfordert eine ausdrückliche Bestätigung („gehört mir oder
  schriftliche Freigabe“).
- Demo-Assets (`is_demo=1`) werden **nie** gescannt – sie sind feste Beispieldaten.

**Empfehlung:** Oberfläche nur im LAN oder über HTTPS-Reverse-Proxy/SSH-Tunnel erreichbar
machen. Der Dienst läuft als eigener User ohne Capabilities und ohne Docker-Socket.

## Demo & Selbsttest

- **Demo ansehen**: 6 simulierte Assets (NAS, FRITZ!Box, Team-Wiki, Drucker, Testserver,
  Laptop) mit 43 Knoten in der Angriffsflächen-Karte – zeigt die Oberfläche, ohne ein
  Paket zu senden. Entfernen unter Einstellungen → Demo-Daten löschen.
- **Selbsttest starten**: legt `127.0.0.1` (den Container selbst) als Asset an und
  scannt es. So testet man den kompletten Ablauf ohne jedes Risiko für andere Geräte.
- Eigene Geräte danach als Assets anlegen (private IP). Tipp: mit dem Router/NAS beginnen,
  die man ohnehin kennt, und die Befunde mit den Empfehlungen abgleichen.

## Update, Uninstall, Status, Backup

```bash
# Update (Code + Abhängigkeiten; .env, Daten, Passwort bleiben)
bash -c "$(wget -qLO - https://raw.githubusercontent.com/HatchetMan111/NetzBlickServer/main/install/netzblick.sh)" --update

# Status
... " --status

# Deinstallieren (Container + alle Daten; Rückfrage, oder --yes)
... " --uninstall
```

- **Backup**: `vzdump <CTID> --mode snapshot --storage <backup-storage>` oder
  `pct exec <CTID> -- tar czf - /var/lib/netzblick /etc/netzblick | cat > netzblick-backup.tgz`.
  Wichtig: `secret.key` **und** `netzblick.db` zusammen sichern – ohne Schlüssel sind
  gespeicherte Secrets nicht entschlüsselbar.
- **Port ändern**: `--update --port 9091` (schreibt `NETZBLICK_PORT` in die .env).
- **Logs**: `pct exec <CTID> -- journalctl -u netzblick -f` · Setup: `/var/log/netzblick-setup.log`.

## Bekannte Stolpersteine (LXC)

| Thema | Hinweis |
|---|---|
| systemd | Debian-Template bringt systemd mit – Voraussetzung. |
| Python-venv | `python3-venv` wird vor dem Anlegen installiert; ohne das schlägt `ensurepip` fehl. |
| DNS im CT | Installer prüft 3× `getent hosts github.com`, setzt bei Bedarf Fallback-Nameserver und schützt `/etc/resolv.conf` vor DHCP-Überschreiben. |
| Öffentliche Ziele | Brauchen einen TXT-/Datei-Nachweis; private IPs/Prefixe sofort. |
| DHCP-IP | Kann sich ändern → DHCP-Reservierung oder `--ip CIDR --gateway GW`. |
| Firewall | CT-Firewall (`net0`, `firewall=1`) bzw. PVE-Firewall muss Port 8090 ins LAN erlauben. Von außen nur über HTTPS-Proxy. |
| Scannen anderer LAN-Hosts | Der CT braucht Route ins Zielnetz (Standard: `vmbr0` mit DHCP). Bei isoliertem VLAN sind nur erreichbare Ziele scanbar. |
| Reverse-Proxy | Für HTTPS vor NetzBlick: Proxy auf 443 → `http://<CT-IP>:8090`; HSTS/Header dort setzen. |
| `--bind 127.0.0.1` | Oberfläche nur im CT erreichbar; Zugriff per `ssh -L 8090:127.0.0.1:8090 root@<pve-host>` → `http://localhost:8090`. |

## Status

Getestet auf Proxmox VE 9.1.1 (unprivilegierter LXC, Debian 13): Installation per
Einzeiler, Verifikation, `--status`, `--update` (Konfiguration und Daten bleiben) sowie
UI/API end-to-end gegen die laufende Instanz (Demo-Daten, Selbsttest-Scan, Karte, Export,
KI-Fehlerpfad ohne Key). Der KI-Bericht mit echtem OpenRouter-Key ist noch nicht gegen die
Live-API getestet.

## Entwicklung

```bash
# Backend (Python ≥3.10)
python3 -m venv .venv && .venv/bin/pip install -r app/requirements.txt
cd app && NETZBLICK_DATA_DIR=../data NETZBLICK_ADMIN_PASSWORD=test-password-123 ../.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8099

# Frontend (Node 22) – Vite proxyt /api auf 127.0.0.1:8099
cd web && npm install && npm run dev
npm run build   # erzeugt web/dist (wird committet und im Container ausgeliefert)

# Tests
bash harness/run.sh        # Installer-Harness gegen gemocktes Proxmox (66 Checks)
bash harness/test-api.sh   # API-Smoke-Test inkl. Scan gegen 127.0.0.1 (19 Checks)
shellcheck -S warning install/netzblick.sh deploy/netzblick-run.sh harness/*.sh
```

Backend-Dateien: `app/main.py` (API/Static), `app/scanner.py` (lesende Checks + Regeln),
`app/scope.py` (Ziel-/Scope-Prüfung, Verifikation), `app/ai.py` (OpenRouter),
`app/auth.py`, `app/crypto.py`, `app/db.py`, `app/demo.py`.
UI: `web/src/pages/*` (Übersicht, Assets, Scans, Befunde, Angriffsfläche, KI-Bericht,
Sicherheit, Einstellungen), `web/src/components/SurfaceGraph.tsx` (Karte).

## Lizenz

MIT (siehe `LICENSE`). NetzBlick ist kein vollständiger Pentest und keine Garantie, dass
nichts übersehen wurde; nutze es nur an eigenen Systemen oder mit schriftlicher Freigabe.
