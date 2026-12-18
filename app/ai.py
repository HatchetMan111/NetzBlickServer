"""OpenRouter-Anbindung: erklärt Befunde, entscheidet sie nicht.

Es werden ausschließlich normalisierte Befunde und Dienst-Eckdaten übertragen –
keine HTTP-Rohantworten, keine Cookies, keine Zugangsdaten. Der Key liegt
verschlüsselt in der Datenbank oder als OPENROUTER_API_KEY in der Umgebung.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any

import db
import httpx
from crypto import decrypt

API = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = os.environ.get("NETZBLICK_MODEL", "openrouter/auto")

SYSTEM = (
    "Du bist nüchterner IT-Sicherheitsberater für kleine Unternehmen und Privatnetze. "
    "Du bekommst ausschließlich regelbasierte, rein lesende Befunde einer NetzBlick-Prüfung. "
    "Erfinde keine Befunde, keine CVEs, keine Angriffswege und keine Zugangsdaten. "
    "Ein offener Port ist kein Einbruch: bewerte vorsichtig und verhältnismäßig. "
    "Antworte auf Deutsch und ausschließlich mit gültigem JSON in genau diesem Schema: "
    '{"summary": "3-5 Sätze", "assessment": "Risiko in einfachen Worten", '
    '"top_actions": [{"title": "…", "why": "…", "how": "…", "effort": "sofort|diese Woche|diesen Monat"}], '
    '"quick_wins": ["…"], "positives": ["…"]}. '
    "top_actions: 3 bis 5 Einträge, nach Wirkung sortiert. quick_wins: 0 bis 3 kurze Sätze. "
    "positives: 0 bis 3 Dinge, die bereits gut sind."
)


class AIError(Exception):
    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def _key() -> tuple[str, str]:
    stored = db.get_setting("openrouter_key", "")
    if stored:
        value = decrypt(stored).strip()
        if value:
            return value, "ui"
    env = os.environ.get("OPENROUTER_API_KEY", "").strip()
    if env:
        return env, "env"
    return "", "none"


def key_info() -> dict[str, Any]:
    key, source = _key()
    if not key:
        return {"has_key": False, "key_hint": "", "key_source": "none"}
    return {"has_key": True, "key_hint": "…" + key[-4:], "key_source": source}


def model() -> str:
    return db.get_setting("openrouter_model", DEFAULT_MODEL) or DEFAULT_MODEL


def enabled() -> bool:
    return db.get_setting("ai_enabled", "1") != "0"


def _normalize_report(data: dict[str, Any]) -> dict[str, Any]:
    def text(value: Any, limit: int) -> str:
        return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]

    actions: list[dict[str, str]] = []
    raw_actions = data.get("top_actions") or []
    if isinstance(raw_actions, list):
        for item in raw_actions[:5]:
            if not isinstance(item, dict):
                continue
            effort = text(item.get("effort"), 40)
            if effort not in ("sofort", "diese Woche", "diesen Monat"):
                effort = "diese Woche"
            actions.append({
                "title": text(item.get("title"), 140),
                "why": text(item.get("why"), 400),
                "how": text(item.get("how"), 500),
                "effort": effort,
            })

    def strings(value: Any, limit: int = 3) -> list[str]:
        if not isinstance(value, list):
            return []
        return [text(v, 300) for v in value[:limit] if text(v, 300)]

    return {
        "summary": text(data.get("summary"), 1200),
        "assessment": text(data.get("assessment"), 900),
        "top_actions": [a for a in actions if a["title"]],
        "quick_wins": strings(data.get("quick_wins")),
        "positives": strings(data.get("positives")),
        "parsed": True,
    }


def build_payload(asset: dict, scan: dict, services: list[dict], findings: list[dict]) -> dict[str, Any]:
    order = {"high": 0, "medium": 1, "low": 2, "info": 3}
    rows = sorted(findings, key=lambda f: order.get(f["severity"], 9))[:40]
    return {
        "asset": {
            "name": asset["name"][:120],
            "ziel": asset["target"],
            "umgebung": asset["scope"],
        },
        "pruefung": {
            "profil": scan["profile"],
            "risiko": scan["risk"],
            "dauer_hinweis": "rein lesende Prüfung, keine Ausnutzung",
        },
        "dienste": [
            {"port": s["port"], "dienst": s["service"], "tls": bool(s["tls"]),
             "titel": (s["title"] or "")[:80]}
            for s in services[:40]
        ],
        "befunde": [
            {
                "schweregrad": f["severity"],
                "kategorie": f["category"],
                "titel": f["title"][:160],
                "beobachtung": f["evidence"][:400],
                "empfehlung": f["remediation"][:400],
            }
            for f in rows
        ],
    }


def preview(asset: dict, scan: dict, services: list[dict], findings: list[dict]) -> dict[str, Any]:
    return {
        "model": model(),
        "system": SYSTEM,
        "payload": build_payload(asset, scan, services, findings),
        "hinweis": "Diese Daten werden an OpenRouter und den gewählten Modellanbieter übertragen. "
                   "Keine Rohantworten, keine Cookies, keine Passwörter.",
    }


def _headers(key: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/HatchetMan111/NetzBlickServer",
        "X-Title": "NetzBlick",
    }


def test_key(candidate: str | None = None) -> dict[str, Any]:
    key = (candidate or _key()[0]).strip()
    if not key:
        raise AIError("Kein OpenRouter-Key hinterlegt.", 400)
    try:
        with httpx.Client(timeout=20) as client:
            response = client.get(f"{API}/models", headers=_headers(key))
    except httpx.HTTPError as exc:
        raise AIError(f"OpenRouter nicht erreichbar: {type(exc).__name__}", 502) from exc
    if response.status_code == 401:
        raise AIError("OpenRouter lehnt den Key ab (401).", 400)
    if response.status_code >= 400:
        raise AIError(f"OpenRouter antwortet mit HTTP {response.status_code}.", 502)
    try:
        models = response.json().get("data", [])
    except ValueError:
        models = []
    return {"ok": True, "models": len(models), "model": model()}


def generate(asset: dict, scan: dict, services: list[dict], findings: list[dict]) -> dict[str, Any]:
    if not enabled():
        raise AIError("KI-Berichte sind in den Einstellungen deaktiviert.", 400)
    key, _ = _key()
    if not key:
        raise AIError("Kein OpenRouter-Key hinterlegt. Einstellungen → OpenRouter.", 400)
    payload = build_payload(asset, scan, services, findings)
    body: dict[str, Any] = {
        "model": model(),
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
        ],
        "temperature": 0.2,
        "max_tokens": 1400,
        "response_format": {"type": "json_object"},
    }
    try:
        with httpx.Client(timeout=90) as client:
            response = client.post(f"{API}/chat/completions", headers=_headers(key), json=body)
            if response.status_code == 400:
                body.pop("response_format", None)
                response = client.post(f"{API}/chat/completions", headers=_headers(key), json=body)
    except httpx.TimeoutException as exc:
        raise AIError("OpenRouter hat nicht rechtzeitig geantwortet (90 s).", 504) from exc
    except httpx.HTTPError as exc:
        raise AIError(f"OpenRouter nicht erreichbar: {type(exc).__name__}", 502) from exc

    if response.status_code == 401:
        raise AIError("OpenRouter lehnt den Key ab (401).", 400)
    if response.status_code == 402:
        raise AIError("OpenRouter-Guthaben reicht nicht aus (402).", 402)
    if response.status_code == 429:
        raise AIError("OpenRouter-Rate-Limit erreicht (429). Bitte kurz warten.", 429)
    if response.status_code >= 400:
        detail = response.text[:300]
        raise AIError(f"OpenRouter-Fehler HTTP {response.status_code}: {detail}", 502)

    try:
        content = response.json()["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise AIError("OpenRouter lieferte keine verwertbare Antwort.", 502) from exc

    cleaned = content.strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE)
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            report = _normalize_report(parsed)
            report["model"] = body["model"]
            report["raw"] = False
            return report
    except (ValueError, TypeError):
        pass

    return {
        "summary": re.sub(r"\s+", " ", content).strip()[:1800],
        "assessment": "",
        "top_actions": [],
        "quick_wins": [],
        "positives": [],
        "parsed": False,
        "model": body["model"],
        "raw": True,
    }
