"""Demo-Datensatz: zeigt die Oberfläche, ohne ein einziges Paket zu senden.

Alle Demo-Zeilen tragen is_demo=1. Der Scan-Modus ist 'demo' und wird vom
Scanner nie ausgeführt; die Daten sind fest hinterlegt und als Demo markiert.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

import db


def _ago(hours: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat(timespec="seconds")


def _cert(issuer: str, days: int, self_signed: bool = False) -> dict[str, Any]:
    return {
        "subject": issuer,
        "issuer": issuer,
        "not_after": (datetime.now(timezone.utc) + timedelta(days=days)).isoformat(timespec="seconds"),
        "san": [],
        "self_signed": self_signed,
    }


def _asset(name: str, target: str, kind: str, scope: str, notes: str, hours: float) -> dict[str, Any]:
    return {
        "id": db.new_id("a_"),
        "name": name,
        "target": target,
        "kind": kind,
        "scope": scope,
        "verified": 1,
        "verify_token": "",
        "notes": notes,
        "is_demo": 1,
        "created_at": _ago(hours),
    }


def seed() -> bool:
    if db.one("SELECT id FROM assets WHERE is_demo = 1 LIMIT 1"):
        return False
    if db.get_setting("demo_seeded", "") == "1":
        return False

    nas = _asset("NAS (Synology DS220+)", "192.168.178.20", "ip", "private",
                 "Backups, Fotos, Team-Ordner", 72)
    fritz = _asset("FRITZ!Box 7590", "192.168.178.1", "ip", "private",
                   "Router und Gast-WLAN", 70)
    wiki = _asset("Team-Wiki", "wiki.example.org", "hostname", "public",
                  "Dokumentation, öffentlich erreichbar (Demo)", 50)
    printer = _asset("Laserdrucker", "192.168.178.42", "ip", "private",
                     "HP LaserJet im Büro", 44)
    oldbox = _asset("Testserver (alt)", "192.168.178.50", "ip", "private",
                    "Alter Datenbankserver, Abschaltung geplant", 30)
    laptop = _asset("Arbeitslaptop", "192.168.178.33", "ip", "private",
                    "Mobiles Gerät im Heimnetz", 20)

    for asset in (nas, fritz, wiki, printer, oldbox, laptop):
        db.insert("assets", asset)

    specs: list[tuple[dict[str, Any], float, str, int, list[tuple], list[dict]]] = [
        (
            nas, 27, 6.5, "lan",
            [
                (22, "SSH", "SSH-2.0-OpenSSH_8.4p1 Debian-5+deb11u3", "", False, {}),
                (445, "SMB", "", "", False, {}),
                (5000, "HTTP", "", "Synology DiskStation", False, {}),
                (5001, "HTTPS-Alt", "", "Synology DiskStation", True, _cert("CN=Synology DiskStation", 640, True)),
            ],
            [
                ("medium", "exposure", "SMB-Freigabe ist im Netz erreichbar",
                 "Port 445/tcp ist offen (SMB). Es wurden keine Freigaben aufgezählt.",
                 "SMB nur auf notwendigen Hosts erlauben, SMB1 deaktivieren, Firewall-Regeln setzen."),
                ("medium", "tls", "TLS-Zertifikat wird nicht vertraut",
                 ("192.168.178.20:5001 nutzt das selbst ausgestellte Synology-Zertifikat. "
                  "Der Prüfhost akzeptiert es nicht als vertrauenswürdig."),
                 ("Synology-Zertifikat durch ein vertrauenswürdiges Zertifikat ersetzen oder die "
                  "eigene CA kontrolliert auf den Clients verteilen.")),
                ("medium", "http", "HSTS fehlt",
                 "https://192.168.178.20:5001 liefert keinen Strict-Transport-Security-Header.",
                 "Header `Strict-Transport-Security: max-age=31536000; includeSubDomains` setzen."),
                ("low", "http", "Content-Security-Policy fehlt",
                 "Die DSM-Anmeldeseite liefert keinen Content-Security-Policy-Header.",
                 "Mindestens `default-src 'self'` setzen, soweit DSM das unterstützt."),
                ("info", "exposure", "SSH ist erreichbar",
                 "Port 22/tcp ist offen. Es wurde kein Login versucht.",
                 "Schlüssel-Authentifizierung erzwingen, Passwort-Login deaktivieren."),
                ("info", "http", "Server-Header nennt eine Version",
                 "Der Webserver meldet `Server: nginx/1.20.1`.",
                 "Versionsangabe im Server-Header entfernen."),
            ],
        ),
        (
            fritz, 22, 30, "standard",
            [
                (80, "HTTP", "", "FRITZ!Box 7590", False, {}),
                (443, "HTTPS", "", "FRITZ!Box 7590", True, _cert("CN=fritz.box", 900, True)),
            ],
            [
                ("medium", "tls", "TLS-Zertifikat wird nicht vertraut",
                 "192.168.178.1:443 nutzt das selbst ausgestellte FRITZ!Box-Zertifikat.",
                 ("Für die Weboberfläche ist das im LAN üblich; bei Fernzugriff ein "
                  "vertrauenswürdiges Zertifikat oder VPN verwenden.")),
                ("medium", "http", "HSTS fehlt",
                 "https://192.168.178.1:443 liefert keinen Strict-Transport-Security-Header.",
                 "HSTS setzen, sobald die Oberfläche dauerhaft über HTTPS erreichbar ist."),
                ("low", "http", "Clickjacking-Schutz fehlt",
                 "Die FRITZ!Box setzt weder X-Frame-Options noch CSP frame-ancestors.",
                 "X-Frame-Options: DENY ergänzen, falls die Firmware das erlaubt."),
                ("low", "http", "X-Content-Type-Options fehlt",
                 "Die FRITZ!Box liefert keinen nosniff-Header.",
                 "X-Content-Type-Options: nosniff ergänzen."),
                ("info", "http", "Server-Header nennt eine Version",
                 "Die Oberfläche meldet `Server: AVM Webserver`.",
                 "Keine Aktion nötig, solange die Firmware aktuell bleibt."),
            ],
        ),
        (
            wiki, 17, 3, "web",
            [
                (80, "HTTP", "", "Team-Wiki", False, {}),
                (443, "HTTPS", "", "Team-Wiki – Anmeldung", True,
                 {"subject": "CN=wiki.example.org", "issuer": "C=US, O=Let's Encrypt, CN=R3",
                  "not_after": (datetime.now(timezone.utc) + timedelta(days=12)).isoformat(timespec="seconds"),
                  "san": ["wiki.example.org"], "self_signed": False}),
            ],
            [
                ("medium", "tls", "TLS-Zertifikat läuft bald ab",
                 "Das Zertifikat auf wiki.example.org:443 läuft in 12 Tagen ab.",
                 "Erneuerung jetzt einplanen bzw. ACME-Automatik prüfen."),
                ("low", "http", "Content-Security-Policy fehlt",
                 "https://wiki.example.org:443 liefert keinen Content-Security-Policy-Header.",
                 "Mindestens `default-src 'self'` setzen und schrittweise verschärfen."),
                ("low", "http", "Clickjacking-Schutz fehlt",
                 "Die Wiki-Anmeldung setzt weder X-Frame-Options noch frame-ancestors.",
                 "X-Frame-Options: DENY oder CSP frame-ancestors 'none' setzen."),
                ("low", "dns", "DMARC nur im Beobachtungsmodus",
                 "DMARC für example.org steht auf p=none.",
                 "Nach der Auswertung auf p=quarantine und später p=reject erhöhen."),
                ("info", "http", "Referrer-Policy fehlt",
                 "Die Antwort enthält keinen Referrer-Policy-Header.",
                 "`Referrer-Policy: strict-origin-when-cross-origin` setzen."),
            ],
        ),
        (
            printer, 23, 26, "lan",
            [
                (80, "HTTP", "", "HP LaserJet M404dn", False, {}),
                (631, "IPP", "", "", False, {}),
                (9100, "Raw-Print", "", "", False, {}),
            ],
            [
                ("medium", "exposure", "Drucker-Rohport 9100 ist erreichbar",
                 "Port 9100/tcp ist offen; viele Drucker akzeptieren dort unauthentifizierte Aufträge.",
                 "Port 9100 nur im Drucker-VLAN erlauben und den Drucker vom übrigen Netz trennen."),
                ("low", "exposure", "IPP-Druckerdienst ist erreichbar",
                 "Port 631/tcp ist offen.",
                 "Wenn nicht benötigt, IPP deaktivieren oder auf das Drucker-VLAN beschränken."),
                ("low", "http", "Web-Oberfläche ohne TLS",
                 "http://192.168.178.42:80 antwortet über HTTP (Titel „HP LaserJet M404dn“).",
                 "HTTPS in der Druckerkonfiguration aktivieren; HTTP nur im Drucker-VLAN."),
                ("low", "http", "Content-Security-Policy fehlt",
                 "Die Druckeroberfläche liefert keinen Content-Security-Policy-Header.",
                 "Firmware aktuell halten; die Oberfläche nur im Drucker-VLAN erreichbar machen."),
                ("low", "http", "Clickjacking-Schutz fehlt",
                 "Die Druckeroberfläche setzt weder X-Frame-Options noch frame-ancestors.",
                 "X-Frame-Options: DENY setzen, falls die Firmware das erlaubt."),
                ("low", "http", "X-Content-Type-Options fehlt",
                 "Die Druckeroberfläche liefert keinen nosniff-Header.",
                 "X-Content-Type-Options: nosniff ergänzen."),
            ],
        ),
        (
            oldbox, 28, 50, "lan",
            [
                (22, "SSH", "SSH-2.0-OpenSSH_7.4", "", False, {}),
                (3306, "MySQL", "", "", False, {}),
                (8080, "HTTP-Alt", "", "phpMyAdmin", False, {}),
            ],
            [
                ("high", "exposure", "Datenbank-Port 3306 ist erreichbar",
                 "Port 3306/tcp (MySQL) antwortet. Es wurde keine Anmeldung versucht.",
                 "MySQL nur an localhost binden oder per Firewall auf die App-Hosts begrenzen."),
                ("medium", "http", "Web-Oberfläche ohne TLS",
                 "http://192.168.178.50:8080 antwortet über HTTP (Titel „phpMyAdmin“).",
                 "HTTPS erzwingen und die Administration nur über VPN erreichbar machen."),
                ("info", "exposure", "SSH ist erreichbar",
                 "Port 22/tcp ist offen. Es wurde kein Login versucht.",
                 "Schlüssel-Authentifizierung erzwingen, Passwort-Login deaktivieren."),
            ],
        ),
        (
            laptop, 0, 1, "standard",
            [],
            [],
        ),
    ]

    for asset, risk, hours, profile, services, findings in specs:
        scan_id = db.new_id("sc_")
        counts = {sev: sum(1 for f in findings if f[0] == sev) for sev in ("high", "medium", "low", "info")}
        counts["ports"] = len(services)
        log = [{"t": (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime("%H:%M:%S"),
                "m": f"Starte {profile}-Scan für {asset['name']} ({asset['target']})."}]
        for port, service, *_ in services:
            log.append({"t": log[0]["t"], "m": f"Port {port}/tcp offen ({service})."})
        log.append({"t": log[0]["t"], "m": f"Fertig: {len(services)} Dienste, {len(findings)} Befunde, Risiko {risk}/100."})
        db.insert("scans", {
            "id": scan_id,
            "asset_id": asset["id"],
            "profile": profile,
            "mode": "demo",
            "status": "done",
            "progress": 100,
            "stage": "Abgeschlossen",
            "started_at": _ago(hours + 0.2),
            "finished_at": _ago(hours),
            "error": "",
            "risk": risk,
            "counts": db.dumps(counts),
            "log": db.dumps(log),
            "ai_report": "",
            "ai_model": "",
            "ai_at": "",
            "cancel": 0,
        })
        for port, service, banner, title, tls, cert in services:
            db.insert("services", {
                "id": db.new_id("s_"),
                "scan_id": scan_id,
                "asset_id": asset["id"],
                "port": port,
                "proto": "tcp",
                "state": "open",
                "service": service,
                "banner": banner,
                "title": title,
                "tls": int(tls),
                "cert": db.dumps(cert),
            })
        for severity, category, title, evidence, remediation in findings:
            db.insert("findings", {
                "id": db.new_id("f_"),
                "scan_id": scan_id,
                "asset_id": asset["id"],
                "severity": severity,
                "category": category,
                "title": title,
                "evidence": evidence,
                "remediation": remediation,
                "created_at": _ago(hours),
            })

    db.set_setting("demo_seeded", "1")
    db.add_audit("demo.seed", "Demo-Datensatz angelegt")
    return True


def remove() -> int:
    rows = db.query("SELECT id FROM assets WHERE is_demo = 1")
    for row in rows:
        db.execute("DELETE FROM assets WHERE id = ?", (row["id"],))
    db.add_audit("demo.remove", f"{len(rows)} Demo-Assets entfernt")
    return len(rows)
