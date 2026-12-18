"""Sichere, rein lesende Prüfungen.

NetzBlick öffnet TCP-Verbindungen, liest Banner, handelt TLS aus, holt eine
HTTP-Seite und fragt DNS-Einträge ab. Es sendet keine Exploits, keine
Passwörter, keine schreibenden Requests, keine Fuzzing-Payloads und keine
UDP-Pakete. Jede Verbindung hat Timeouts, pro Ziel gilt ein festes Port-Set.
"""
from __future__ import annotations

import ipaddress
import random
import re
import socket
import ssl
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

import db
import dns.exception
import dns.resolver
import scope
from cryptography import x509

UA = "NetzBlick/1.0 (lesender Sicherheitscheck; +self-hosted)"
MAX_BODY = 96 * 1024

PROFILES: dict[str, dict[str, Any]] = {
    "standard": {
        "label": "Standard",
        "ports": [22, 80, 443, 445, 3389, 5000, 8080, 8443, 9090],
        "http": True,
        "dns": True,
    },
    "web": {
        "label": "Web",
        "ports": [80, 443, 3000, 5000, 8000, 8080, 8443, 8888, 9090, 10000],
        "http": True,
        "dns": True,
    },
    "lan": {
        "label": "LAN",
        "ports": [21, 22, 23, 25, 53, 80, 139, 443, 445, 631, 3306, 3389, 5000,
                  5001, 5432, 6379, 8000, 8080, 8443, 9090, 9100, 10000, 27017],
        "http": True,
        "dns": True,
    },
}

SERVICES = {
    21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 80: "HTTP",
    139: "SMB", 443: "HTTPS", 445: "SMB", 631: "IPP", 3000: "HTTP-Dev",
    3306: "MySQL", 3389: "RDP", 5000: "HTTP", 5001: "HTTPS-Alt", 5432: "PostgreSQL", 6379: "Redis",
    8000: "HTTP", 8080: "HTTP-Alt", 8443: "HTTPS-Alt", 8888: "HTTP",
    9090: "HTTP-Admin", 9100: "Raw-Print", 10000: "Webmin", 27017: "MongoDB",
}
TLS_PORTS = {443, 8443, 5001}
HTTP_PORTS = {80, 3000, 5000, 8000, 8080, 8888, 9090, 10000}

SEV_WEIGHT = {"high": 20, "medium": 8, "low": 3, "info": 0}


@dataclass
class Finding:
    severity: str
    category: str
    title: str
    evidence: str
    remediation: str


@dataclass
class Service:
    port: int
    service: str
    banner: str = ""
    title: str = ""
    tls: bool = False
    cert: dict[str, Any] = field(default_factory=dict)


class Cancelled(Exception):
    pass


# ── Netz-Helfer ────────────────────────────────────────────────────────────

def _tcp(ip: str, port: int, timeout: float = 1.2) -> socket.socket | None:
    try:
        sock = socket.create_connection((ip, port), timeout=timeout)
        sock.settimeout(timeout)
        return sock
    except OSError:
        return None


def _banner(sock: socket.socket) -> str:
    try:
        sock.settimeout(1.0)
        data = sock.recv(512)
        return data.decode("utf-8", "replace").strip().replace("\r", " ").replace("\n", " ")[:200]
    except OSError:
        return ""


def _tls_cert_info(der: bytes) -> dict[str, Any]:
    try:
        cert = x509.load_der_x509_certificate(der)
        not_after = cert.not_valid_after_utc if hasattr(cert, "not_valid_after_utc") else cert.not_valid_after.replace(tzinfo=timezone.utc)
        san: list[str] = []
        try:
            ext = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName)
            san = ext.value.get_values_for_type(x509.DNSName)[:12]
        except x509.ExtensionNotFound:
            pass
        subject = cert.subject.rfc4514_string()
        issuer = cert.issuer.rfc4514_string()
        return {
            "subject": subject,
            "issuer": issuer,
            "not_after": not_after.isoformat(timespec="seconds"),
            "san": san,
            "self_signed": subject == issuer,
        }
    except Exception:  # noqa: BLE001 – kaputtes Zertifikat = keine Zertifikatsdaten
        return {}


def tls_probe(ip: str, host: str, port: int) -> dict[str, Any] | None:
    """Handshake ohne Verifikation, danach separater Vertrauens-Test."""
    sock = _tcp(ip, port, timeout=3.0)
    if not sock:
        return None
    info: dict[str, Any] = {}
    try:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        with ctx.wrap_socket(sock, server_hostname=host) as tls_sock:
            info["version"] = tls_sock.version() or ""
            info["cipher"] = (tls_sock.cipher() or ("",))[0]
            info["cert"] = _tls_cert_info(tls_sock.getpeercert(binary_form=True) or b"")
    except (OSError, ssl.SSLError, ValueError):
        try:
            sock.close()
        except OSError:
            pass
        return None

    trusted, trust_error = False, ""
    check = _tcp(ip, port, timeout=3.0)
    if check:
        try:
            ctx2 = ssl.create_default_context()
            with ctx2.wrap_socket(check, server_hostname=host):
                trusted = True
        except ssl.SSLCertVerificationError as exc:
            trust_error = exc.verify_message or str(exc)
        except (OSError, ssl.SSLError, ValueError) as exc:
            trust_error = str(exc)
        finally:
            try:
                check.close()
            except OSError:
                pass
    info["trusted"] = trusted
    info["trust_error"] = trust_error[:200]
    return info


def _host_header(host: str) -> str:
    try:
        if ipaddress.ip_address(host).version == 6:
            return f"[{host}]"
    except ValueError:
        pass
    return host


def http_probe(ip: str, host: str, port: int, tls: bool) -> dict[str, Any] | None:
    """Ein GET / über eine gepinnte IP. Keine Cookies, keine Weiterleitungen."""
    sock = _tcp(ip, port, timeout=5.0)
    if not sock:
        return None
    cert_info: dict[str, Any] = {}
    version = ""
    try:
        if tls:
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            sock = ctx.wrap_socket(sock, server_hostname=host)
            cert_info = _tls_cert_info(sock.getpeercert(binary_form=True) or b"")
            version = sock.version() or ""
        host_hdr = _host_header(host)
        request = (
            f"GET / HTTP/1.1\r\nHost: {host_hdr}\r\n"
            f"User-Agent: {UA}\r\nAccept: text/html,application/xhtml+xml\r\n"
            "Accept-Language: de-DE,de;q=0.8\r\nConnection: close\r\n\r\n"
        )
        sock.sendall(request.encode())
        sock.settimeout(3.0)
        chunks: list[bytes] = []
        size = 0
        while size < MAX_BODY:
            try:
                chunk = sock.recv(8192)
            except TimeoutError:
                break
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        raw = b"".join(chunks)
        head, _, body = raw.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        if not lines or not lines[0].startswith(b"HTTP/"):
            return None
        parts = lines[0].split()
        status = int(parts[1]) if len(parts) > 1 else 0
        headers: dict[str, list[str]] = {}
        for line in lines[1:]:
            key, sep, val = line.partition(b":")
            if sep:
                headers.setdefault(key.decode("latin-1").strip().lower(), []).append(
                    val.decode("latin-1").strip()
                )
        charset = "utf-8"
        ctype = " ".join(headers.get("content-type", []))
        if "charset=" in ctype.lower():
            charset = ctype.lower().split("charset=", 1)[1].split(";", 1)[0].strip() or "utf-8"
        text = body.decode(charset, "replace")[:MAX_BODY]
        title = ""
        match = re.search(r"<title[^>]*>(.*?)</title>", text, re.IGNORECASE | re.DOTALL)
        if match:
            title = re.sub(r"\s+", " ", match.group(1)).strip()[:120]
        return {
            "status": status,
            "headers": headers,
            "body": text,
            "title": title,
            "tls_version": version,
            "cert": cert_info,
        }
    except (OSError, ssl.SSLError, ValueError):
        return None
    finally:
        try:
            sock.close()
        except OSError:
            pass


# ── Befundregeln ───────────────────────────────────────────────────────────

def _dedupe(findings: list[Finding]) -> list[Finding]:
    """Gleiche Regelbefunde von mehreren Diensten zu einem Eintrag bündeln."""
    merged: dict[tuple[str, str, str], Finding] = {}
    for finding in findings:
        key = (finding.severity, finding.category, finding.title)
        if key not in merged:
            merged[key] = finding
        elif finding.evidence not in merged[key].evidence:
            merged[key].evidence = (merged[key].evidence + " " + finding.evidence)[:700]
    order = {"high": 0, "medium": 1, "low": 2, "info": 3}
    return sorted(merged.values(), key=lambda f: order.get(f.severity, 9))


def _score(findings: list[Finding]) -> int:
    return min(100, sum(SEV_WEIGHT.get(f.severity, 0) for f in findings))


def _port_findings(services: list[Service]) -> list[Finding]:
    out: list[Finding] = []
    for svc in services:
        p = svc.port
        if p == 23:
            out.append(Finding("high", "exposure", "Telnet ist erreichbar",
                               f"Port 23/tcp auf {svc.service or 'Telnet'} ist offen.",
                               "Telnet abschalten und SSH mit Schlüssel-Authentifizierung verwenden."))
        elif p == 21:
            out.append(Finding("medium", "exposure", "FTP ist erreichbar",
                               "Port 21/tcp ist offen; FTP überträgt Zugangsdaten im Klartext.",
                               "FTP durch SFTP oder FTPS ersetzen und den Dienst deaktivieren."))
        elif p in (139, 445):
            out.append(Finding("medium", "exposure", "SMB-Freigabe ist im Netz erreichbar",
                               f"Port {p}/tcp ist offen (SMB). Es wurden keine Freigaben aufgezählt.",
                               "SMB nur auf notwendigen Hosts erlauben, SMB1 deaktivieren, Firewall-Regeln setzen."))
        elif p == 3389:
            out.append(Finding("medium", "exposure", "RDP ist im Netz erreichbar",
                               "Port 3389/tcp ist offen. Es wurde kein Login versucht.",
                               "RDP nur über VPN/Firewall erlauben, NLA aktivieren, starke Passwörter."))
        elif p in (3306, 5432, 6379, 27017):
            out.append(Finding("high", "exposure", f"Datenbank-Port {p} ist erreichbar",
                               f"Port {p}/tcp ({SERVICES.get(p, 'DB')}) antwortet. Es wurde keine Anmeldung versucht.",
                               "Datenbank nur an localhost binden oder per Firewall auf die App-Hosts begrenzen."))
        elif p == 9100:
            out.append(Finding("medium", "exposure", "Drucker-Rohport 9100 ist erreichbar",
                               "Port 9100/tcp ist offen; viele Drucker akzeptieren dort unauthentifizierte Aufträge.",
                               "Port 9100 nur im Drucker-VLAN erlauben und den Drucker vom übrigen Netz trennen."))
        elif p == 631:
            out.append(Finding("low", "exposure", "IPP-Druckerdienst ist erreichbar",
                               "Port 631/tcp ist offen.",
                               "Wenn nicht benötigt, IPP deaktivieren oder auf das Drucker-VLAN beschränken."))
        elif p == 22:
            out.append(Finding("info", "exposure", "SSH ist erreichbar",
                               "Port 22/tcp ist offen. Es wurde kein Login versucht.",
                               "Schlüssel-Authentifizierung erzwingen, Passwort-Login deaktivieren, Fail2ban erwägen."))
        elif p not in (80, 443):
            out.append(Finding("info", "exposure", f"Offener Port {p}/tcp",
                               f"Dienst {SERVICES.get(p, 'unbekannt')} ist erreichbar.",
                               "Prüfen, ob der Dienst benötigt wird; sonst deaktivieren."))
    return out


def _header_findings(url: str, response: dict[str, Any]) -> list[Finding]:
    out: list[Finding] = []
    headers = response["headers"]
    status = response["status"]
    title = response.get("title", "")
    admin = bool(re.search(r"(login|anmeld|admin|konsole|konfigur|router|interface)", title, re.IGNORECASE))

    if url.startswith("https") and "strict-transport-security" not in headers:
        out.append(Finding(
            "medium" if admin else "low", "http", "HSTS fehlt",
            f"{url} liefert keinen Strict-Transport-Security-Header.",
            "Header `Strict-Transport-Security: max-age=31536000; includeSubDomains` setzen "
            "und HTTP dauerhaft auf HTTPS umleiten."))
    if "content-security-policy" not in headers:
        out.append(Finding(
            "low", "http", "Content-Security-Policy fehlt",
            f"{url} liefert keinen Content-Security-Policy-Header.",
            "Mindestens `default-src 'self'` setzen und die Policy schrittweise verschärfen."))
    if "x-content-type-options" not in headers:
        out.append(Finding(
            "low", "http", "X-Content-Type-Options fehlt",
            f"{url} liefert keinen `X-Content-Type-Options: nosniff`-Header.",
            "Header `X-Content-Type-Options: nosniff` ergänzen."))
    csp = " ".join(headers.get("content-security-policy", [])).lower()
    if "x-frame-options" not in headers and "frame-ancestors" not in csp:
        out.append(Finding(
            "low", "http", "Clickjacking-Schutz fehlt",
            f"{url} setzt weder X-Frame-Options noch CSP frame-ancestors.",
            "`X-Frame-Options: DENY` oder `Content-Security-Policy: frame-ancestors 'none'` setzen."))
    if "referrer-policy" not in headers:
        out.append(Finding(
            "info", "http", "Referrer-Policy fehlt",
            f"{url} liefert keinen Referrer-Policy-Header.",
            "`Referrer-Policy: strict-origin-when-cross-origin` setzen."))
    server = " ".join(headers.get("server", []))
    if server and re.search(r"\d", server):
        out.append(Finding(
            "info", "http", "Server-Header nennt eine Version",
            f"{url} meldet `Server: {server[:120]}`.",
            "Versionsangabe im Server-Header entfernen (z. B. `server_tokens off` bei nginx)."))
    cookies = headers.get("set-cookie", [])
    if cookies:
        missing = []
        for cookie in cookies:
            low = cookie.lower()
            if "secure" not in low:
                missing.append("Secure")
            if "httponly" not in low:
                missing.append("HttpOnly")
        if missing:
            out.append(Finding(
                "low", "http", "Cookie ohne Schutzflags",
                f"{url} setzt Cookies ohne: {', '.join(sorted(set(missing)))}.",
                "Session-Cookies mit `Secure; HttpOnly; SameSite=Lax` (oder Strict) ausliefern."))
    if status and 300 <= status < 400:
        location = " ".join(headers.get("location", []))
        if location.startswith("http://"):
            out.append(Finding(
                "low", "http", "Weiterleitung auf HTTP",
                f"{url} leitet auf {location[:160]} weiter.",
                "Nur auf HTTPS weiterleiten."))
    if "index of /" in response.get("body", "")[:4000].lower() or \
            "directory listing for" in response.get("body", "")[:4000].lower():
        out.append(Finding(
            "medium", "http", "Verzeichnislisting aktiv",
            f"{url} zeigt eine Verzeichnisübersicht („Index of /“).",
            "Autoindex deaktivieren (`autoindex off`) und Verzeichnisse mit Indexdatei schützen."))
    return out


def _http_findings_for_plain(url: str, response: dict[str, Any]) -> list[Finding]:
    admin = bool(re.search(
        r"(login|anmeld|admin|konsole|konfigur|router|interface)", response.get("title", ""), re.IGNORECASE))
    out = _header_findings(url, response)
    if response.get("status", 0) < 400:
        out.append(Finding(
            "medium" if admin else "low", "http", "Web-Oberfläche ohne TLS",
            f"{url} antwortet über HTTP (Status {response['status']}, Titel „{response.get('title') or 'ohne Titel'}“).",
            "HTTPS aktivieren, HTTP per 301 auf HTTPS umleiten und HSTS setzen."))
    return out


def _tls_findings(host: str, port: int, info: dict[str, Any]) -> list[Finding]:
    out: list[Finding] = []
    cert = info.get("cert") or {}
    label = f"{host}:{port}"
    if not cert:
        out.append(Finding("low", "tls", "TLS-Zertifikat nicht lesbar",
                           f"Der TLS-Handshake auf {label} lieferte kein auswertbares Zertifikat.",
                           "Zertifikat und TLS-Konfiguration des Dienstes prüfen."))
        return out
    if not info.get("trusted"):
        reason = "eigene/zunächst nicht vertrauenswürdige CA" if not cert.get("self_signed") else "self-signed"
        out.append(Finding(
            "medium", "tls", "TLS-Zertifikat wird nicht vertraut",
            f"{label} nutzt ein Zertifikat, das der Prüfhost nicht als vertrauenswürdig akzeptiert "
            f"({reason}). Aussteller: {cert.get('issuer', 'unbekannt')[:160]}.",
            "Vertrauenswürdiges Zertifikat einsetzen (z. B. Let's Encrypt) oder das interne "
            "CA-Zertifikat kontrolliert auf den Clients verteilen."))
    try:
        expires = datetime.fromisoformat(cert.get("not_after", ""))
        days = (expires - datetime.now(timezone.utc)).days
        if days < 0:
            out.append(Finding("high", "tls", "TLS-Zertifikat ist abgelaufen",
                               f"Das Zertifikat auf {label} ist seit {abs(days)} Tagen abgelaufen.",
                               "Zertifikat sofort erneuern und die automatische Erneuerung überwachen."))
        elif days < 21:
            out.append(Finding("medium", "tls", "TLS-Zertifikat läuft bald ab",
                               f"Das Zertifikat auf {label} läuft in {days} Tagen ab.",
                               "Erneuerung jetzt einplanen bzw. ACME-Automatik prüfen."))
    except (ValueError, TypeError):
        pass
    version = info.get("version", "")
    if version in ("TLSv1", "TLSv1.1"):
        out.append(Finding("high", "tls", "Veraltetes TLS",
                           f"{label} handelt {version} aus.",
                           "Nur TLS 1.2 und 1.3 erlauben; TLS 1.0/1.1 in der Serverkonfiguration abschalten."))
    return out


def _dns_findings(domain: str) -> list[Finding]:
    out: list[Finding] = []
    try:
        mx = dns.resolver.resolve(domain, "MX", lifetime=4)
    except (dns.exception.DNSException, OSError):
        mx = []
    if not mx:
        return out

    def txt(name: str) -> list[str]:
        try:
            answer = dns.resolver.resolve(name, "TXT", lifetime=4)
        except (dns.exception.DNSException, OSError):
            return []
        values = []
        for rec in answer:
            try:
                values.append(b"".join(rec.strings).decode("utf-8", "replace"))
            except AttributeError:
                values.append(str(rec))
        return values

    spf = [v for v in txt(domain) if v.lower().startswith("v=spf1")]
    if not spf:
        out.append(Finding(
            "medium", "dns", "Kein SPF-Eintrag",
            f"{domain} hat MX-Einträge, aber keinen SPF-TXT-Eintrag.",
            "SPF anlegen, z. B. `v=spf1 include:_spf.<provider> -all`; alle Sender eintragen."))
    dmarc = [v for v in txt(f"_dmarc.{domain}") if v.lower().startswith("v=dmarc1")]
    if not dmarc:
        out.append(Finding(
            "medium", "dns", "Kein DMARC-Eintrag",
            f"Für {domain} existiert kein DMARC-Eintrag unter _dmarc.{domain}.",
            "DMARC anlegen, z. B. `v=DMARC1; p=quarantine; rua=mailto:dmarc@domain`."))
    elif any("p=none" in v.lower().replace(" ", "") for v in dmarc):
        out.append(Finding(
            "low", "dns", "DMARC nur im Beobachtungsmodus",
            f"DMARC für {domain} steht auf p=none.",
            "Nach der Auswertung auf `p=quarantine` und später `p=reject` erhöhen."))
    return out


# ── Scan-Lauf ──────────────────────────────────────────────────────────────

def _counts(services: list[Service], findings: list[Finding]) -> dict[str, int]:
    counts = {sev: sum(1 for f in findings if f.severity == sev)
              for sev in ("high", "medium", "low", "info")}
    counts["ports"] = len(services)
    return counts


def _store_results(scan_id: str, asset_id: str, services: list[Service], findings: list[Finding]) -> None:
    with db.connect() as conn:
        for svc in services:
            conn.execute(
                "INSERT INTO services(id, scan_id, asset_id, port, proto, state, service, banner, title, tls, cert) "
                "VALUES(?, ?, ?, ?, 'tcp', 'open', ?, ?, ?, ?, ?)",
                (db.new_id("s_"), scan_id, asset_id, svc.port, svc.service,
                 svc.banner[:300], svc.title[:200], int(svc.tls), db.dumps(svc.cert)),
            )
        for finding in findings:
            conn.execute(
                "INSERT INTO findings(id, scan_id, asset_id, severity, category, title, evidence, remediation, created_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (db.new_id("f_"), scan_id, asset_id, finding.severity, finding.category,
                 finding.title, finding.evidence, finding.remediation, db.now()),
            )


class ScanManager:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._events: dict[str, threading.Event] = {}

    def active(self) -> dict[str, Any] | None:
        return db.one("SELECT id, asset_id FROM scans WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")

    def cancel(self, scan_id: str) -> bool:
        db.execute("UPDATE scans SET cancel = 1 WHERE id = ?", (scan_id,))
        event = self._events.get(scan_id)
        if event:
            event.set()
        return bool(event)

    def start(self, scan_id: str, asset: dict, profile: str) -> None:
        event = threading.Event()
        self._events[scan_id] = event
        thread = threading.Thread(
            target=self._run, args=(scan_id, asset, profile, event), daemon=True, name=f"scan-{scan_id}"
        )
        thread.start()

    def _log(self, scan_id: str, message: str, log: list[dict[str, str]]) -> None:
        entry = {"t": datetime.now(timezone.utc).strftime("%H:%M:%S"), "m": message}
        log.append(entry)
        db.execute("UPDATE scans SET log = ? WHERE id = ?", (db.dumps(log[-80:]), scan_id))

    def _progress(self, scan_id: str, progress: int, stage: str) -> None:
        db.execute("UPDATE scans SET progress = ?, stage = ? WHERE id = ?", (progress, stage, scan_id))

    def _run(self, scan_id: str, asset: dict, profile: str, event: threading.Event) -> None:
        log: list[dict[str, str]] = []
        services: list[Service] = []
        findings: list[Finding] = []
        cfg = PROFILES.get(profile, PROFILES["standard"])

        def check_cancel() -> None:
            row = db.one("SELECT cancel FROM scans WHERE id = ?", (scan_id,))
            if event.is_set() or (row and row["cancel"]):
                raise Cancelled

        stored = False

        def persist() -> tuple[int, dict[str, int]]:
            """Ergebnisse genau einmal speichern – auch bei Abbruch oder Fehler."""
            nonlocal stored, findings
            findings = _dedupe(findings)
            if not stored:
                _store_results(scan_id, asset["id"], services, findings)
                stored = True
            return _score(findings), _counts(services, findings)

        try:
            self._log(scan_id, f"Starte {cfg['label']}-Scan für {asset['name']} ({asset['target']}).", log)
            self._progress(scan_id, 4, "Scope prüfen")
            ips = scope.guard(asset)
            check_cancel()
            ip = next((i for i in ips if ipaddress.ip_address(i).version == 4), ips[0])
            self._log(scan_id, f"Ziel aufgelöst: {', '.join(ips)} – verwende {ip}.", log)

            ports = cfg["ports"]
            open_ports: list[int] = []
            for index, port in enumerate(ports):
                check_cancel()
                sock = _tcp(ip, port)
                if sock:
                    open_ports.append(port)
                    name = SERVICES.get(port, "unbekannt")
                    banner = "" if port in HTTP_PORTS | TLS_PORTS else _banner(sock)
                    services.append(Service(port=port, service=name, banner=banner,
                                            tls=port in TLS_PORTS))
                    self._log(scan_id, f"Port {port}/tcp offen ({name}).", log)
                    sock.close()
                pct = 8 + int(52 * (index + 1) / len(ports))
                self._progress(scan_id, pct, f"Ports prüfen ({index + 1}/{len(ports)})")
                time.sleep(0.12 + random.random() * 0.08)

            if not open_ports:
                self._log(scan_id, "Keine der geprüften Ports waren offen.", log)

            findings.extend(_port_findings(services))

            if cfg["http"]:
                self._progress(scan_id, 64, "TLS und HTTP prüfen")
                for svc in services:
                    check_cancel()
                    if svc.port not in HTTP_PORTS and svc.port not in TLS_PORTS:
                        continue
                    tls = svc.port in TLS_PORTS
                    url = f"{'https' if tls else 'http'}://{_host_header(asset['target'])}:{svc.port}"
                    if tls:
                        info = tls_probe(ip, asset["target"], svc.port)
                        if not info:
                            self._log(scan_id, f"Port {svc.port}: TLS-Handshake fehlgeschlagen.", log)
                            plain = http_probe(ip, asset["target"], svc.port, False)
                            if plain:
                                svc.title = plain.get("title", "")
                                findings.extend(_http_findings_for_plain(url, plain))
                            else:
                                findings.append(Finding(
                                    "low", "tls", "TLS-Port antwortet nicht mit TLS",
                                    f"Auf {asset['target']}:{svc.port} kam kein TLS-Handshake zustande.",
                                    "Dienstkonfiguration prüfen oder den Port schließen."))
                            continue
                        svc.cert = info.get("cert", {})
                        svc.tls = True
                        findings.extend(_tls_findings(asset["target"], svc.port, info))
                        response = http_probe(ip, asset["target"], svc.port, True)
                        if response:
                            svc.title = response.get("title", "")
                            findings.extend(_header_findings(url, response))
                            self._log(scan_id, f"{url} → HTTP {response['status']}"
                                               f"{' „' + response['title'] + '“' if response.get('title') else ''}.", log)
                    else:
                        response = http_probe(ip, asset["target"], svc.port, False)
                        if response:
                            svc.title = response.get("title", "")
                            findings.extend(_http_findings_for_plain(url, response))
                            self._log(scan_id, f"{url} → HTTP {response['status']}"
                                               f"{' „' + response['title'] + '“' if response.get('title') else ''}.", log)

            if cfg["dns"] and asset["scope"] == "public" and asset.get("kind", "hostname") == "hostname":
                self._progress(scan_id, 86, "DNS-Hygiene prüfen")
                findings.extend(_dns_findings(asset["target"]))
                self._log(scan_id, "DNS-Einträge (SPF/DMARC) geprüft.", log)

            self._progress(scan_id, 94, "Befunde bewerten")
            risk, counts = persist()
            db.execute(
                "UPDATE scans SET status = 'done', progress = 100, stage = 'Abgeschlossen', "
                "finished_at = ?, risk = ?, counts = ? WHERE id = ?",
                (db.now(), risk, db.dumps(counts), scan_id),
            )
            self._log(scan_id, f"Fertig: {len(services)} Dienste, {len(findings)} Befunde, Risiko {risk}/100.", log)
        except Cancelled:
            try:
                risk, counts = persist()
            except Exception:  # noqa: BLE001 – Abbruch darf nicht am Speichern scheitern
                risk, counts = 0, {"ports": len(services)}
            db.execute(
                "UPDATE scans SET status = 'cancelled', stage = 'Abgebrochen', finished_at = ?, "
                "risk = ?, counts = ?, error = 'Vom Benutzer abgebrochen.' WHERE id = ?",
                (db.now(), risk, db.dumps(counts), scan_id),
            )
            self._log(scan_id, "Scan vom Benutzer abgebrochen. Bisherige Ergebnisse gespeichert.", log)
        except scope.ScopeError as exc:
            db.execute(
                "UPDATE scans SET status = 'failed', stage = 'Scope-Fehler', finished_at = ?, error = ? WHERE id = ?",
                (db.now(), str(exc), scan_id),
            )
            self._log(scan_id, f"Scope-Fehler: {exc}", log)
        except Exception as exc:  # noqa: BLE001 – dem Nutzer die Ursache zeigen
            try:
                risk, counts = persist()
            except Exception:  # noqa: BLE001 – der ursprüngliche Fehler ist wichtiger
                risk, counts = 0, {"ports": len(services)}
            db.execute(
                "UPDATE scans SET status = 'failed', stage = 'Fehler', finished_at = ?, "
                "risk = ?, counts = ?, error = ? WHERE id = ?",
                (db.now(), risk, db.dumps(counts), f"{type(exc).__name__}: {exc}"[:400], scan_id),
            )
            self._log(scan_id, f"Scan-Fehler: {type(exc).__name__}: {exc}", log)
        finally:
            self._events.pop(scan_id, None)


manager = ScanManager()
