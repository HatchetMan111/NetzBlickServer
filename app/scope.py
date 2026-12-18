"""Zielprüfung, Scope-Regeln und Eigentums-Verifikation.

Grundsatz: NetzBlick testet nur Ziele, die eindeutig dem Betreiber gehören.
Private Adressen sind ohne DNS-Nachweis erlaubt (Heim-/Firmennetz), öffentliche
Ziele erst nach einem TXT- oder well-known-Nachweis. Cloud-Metadaten-Adressen
und Multicast/Broadcast sind immer gesperrt.
"""
from __future__ import annotations

import ipaddress
import secrets
import socket
from dataclasses import dataclass
from urllib.parse import urlsplit

import dns.exception
import dns.resolver

METADATA = {
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("fd00:ec2::254"),
}
UNSPECIFIED = {
    ipaddress.ip_address("0.0.0.0"),
    ipaddress.ip_address("::"),
}


class ScopeError(ValueError):
    pass


@dataclass
class TargetInfo:
    target: str
    kind: str          # ip | hostname
    scope: str         # localhost | private | public
    ips: list[str]
    needs_verification: bool


def normalize_target(raw: str) -> tuple[str, str]:
    """Akzeptiert IP, Hostname oder URL und gibt (host, kind) zurück."""
    value = (raw or "").strip()
    if not value:
        raise ScopeError("Bitte ein Ziel angeben.")
    if "://" in value:
        value = urlsplit(value).hostname or ""
    value = value.strip().strip("/").rstrip(".")
    if not value or len(value) > 253:
        raise ScopeError("Ungültiges Ziel.")
    if any(ch in value for ch in " \t\r\n/\\'\"`;$|&<>"):
        raise ScopeError("Das Ziel enthält unerlaubte Zeichen.")
    try:
        ip = ipaddress.ip_address(value)
        return str(ip), "ip"
    except ValueError:
        pass
    try:
        ascii_host = value.encode("idna").decode("ascii").lower()
    except UnicodeError as exc:
        raise ScopeError("Hostname ist nicht gültig.") from exc
    if "." not in ascii_host and ascii_host != "localhost":
        raise ScopeError("Bitte eine vollständige IP oder einen Hostnamen mit Punkt angeben.")
    return ascii_host, "hostname"


def resolve(host: str) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, None, socket.AF_UNSPEC, socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ScopeError(f"'{host}' ließ sich nicht auflösen.") from exc
    ips: list[str] = []
    for info in infos:
        ip = info[4][0].split("%", 1)[0]
        if ip not in ips:
            ips.append(ip)
    if not ips:
        raise ScopeError(f"'{host}' ließ sich nicht auflösen.")
    return ips


def _blocked(ip: ipaddress._BaseAddress) -> bool:
    return (
        ip in METADATA
        or ip in UNSPECIFIED
        or ip.is_multicast
        or ip.is_reserved
        or (ip.version == 4 and ip == ipaddress.ip_address("255.255.255.255"))
    )


def classify(raw: str) -> TargetInfo:
    host, kind = normalize_target(raw)
    if kind == "ip":
        ips = [host]
    else:
        ips = resolve(host)

    parsed = [ipaddress.ip_address(ip) for ip in ips]
    if any(_blocked(ip) for ip in parsed):
        raise ScopeError("Diese Adresse ist gesperrt (Metadaten, Multicast oder reserviert).")

    if all(ip.is_loopback for ip in parsed):
        scope = "localhost"
    elif all(not ip.is_global for ip in parsed):
        scope = "private"
    else:
        scope = "public"

    needs = scope == "public"
    return TargetInfo(host, kind, scope, ips, needs)


def new_verify_token() -> str:
    return "netzblick-" + secrets.token_hex(10)


def _txt_values(name: str) -> list[str]:
    try:
        answer = dns.resolver.resolve(name, "TXT", lifetime=4)
    except (dns.exception.DNSException, OSError):
        return []
    values: list[str] = []
    for record in answer:
        try:
            values.append(b"".join(record.strings).decode("utf-8", "replace"))
        except AttributeError:
            values.append(str(record))
    return values


def verify_dns_txt(target: str, token: str) -> tuple[bool, str]:
    name = f"_netzblick.{target}"
    values = _txt_values(name)
    if token in values:
        return True, f"TXT-Eintrag {name} gefunden."
    if values:
        return False, f"TXT-Eintrag {name} existiert, enthält aber nicht das Token."
    return False, f"Kein TXT-Eintrag unter {name} gefunden."


def _http_token(target: str, scheme: str, token: str) -> bool:
    import httpx

    url = f"{scheme}://{target}/.well-known/netzblick-verify.txt"
    try:
        with httpx.Client(timeout=5, follow_redirects=False, verify=False) as client:
            response = client.get(url, headers={"User-Agent": "NetzBlick/1.0 Verifikation"})
        return response.status_code == 200 and response.text.strip() == token
    except Exception:  # noqa: BLE001 – Verifikation ist best effort (Timeout, TLS, DNS)
        return False


def verify_http_file(target: str, token: str) -> tuple[bool, str]:
    for scheme in ("http", "https"):
        if _http_token(target, scheme, token):
            return True, f"Nachweisdatei unter {scheme}://{target}/.well-known/netzblick-verify.txt gefunden."
    return False, "Keine passende Nachweisdatei unter /.well-known/netzblick-verify.txt gefunden."


def verify_asset(asset: dict) -> tuple[bool, str]:
    token = asset.get("verify_token", "")
    target = asset["target"]
    if not token:
        return False, "Kein Verifikations-Token vorhanden."
    try:
        classify(target)
    except ScopeError as exc:
        return False, f"Ziel ist nicht mehr zulässig: {exc}"
    messages: list[str] = []
    if asset["scope"] == "public":
        ok, msg = verify_dns_txt(target, token)
        messages.append(msg)
        if ok:
            return True, msg
    ok, msg = verify_http_file(target, token)
    messages.append(msg)
    return ok, " ".join(messages)


def guard(asset: dict) -> list[str]:
    """Prüft unmittelbar vor einem Scan erneut, ob das Ziel noch im Scope liegt."""
    target = asset["target"]
    scope = asset["scope"]
    info = classify(target)
    if scope == "localhost" and info.scope != "localhost":
        raise ScopeError("Das Ziel zeigt nicht mehr auf localhost.")
    if scope == "private" and info.scope == "public":
        raise ScopeError("Das Ziel löst inzwischen auf eine öffentliche Adresse auf – Scan abgebrochen.")
    if scope == "public" and not asset.get("verified"):
        raise ScopeError("Öffentliches Ziel ist nicht verifiziert.")
    return info.ips
