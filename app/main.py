"""NetzBlick – API und Auslieferung der React-Oberfläche."""
from __future__ import annotations

import os
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import ai
import auth
import db
import demo
import scanner
import scope
from crypto import encrypt
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

APP_VERSION = "1.0.0"
BASE = Path(__file__).resolve().parent
WEB_DIST = Path(os.environ.get("NETZBLICK_WEB_DIST", str(BASE.parent / "web" / "dist")))
SEV_ORDER = {"high": 0, "medium": 1, "low": 2, "info": 3}


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.init()
    db.execute(
        "UPDATE scans SET status = 'failed', stage = 'Abgebrochen', "
        "error = 'Server wurde während des Scans neu gestartet.', finished_at = ? "
        "WHERE status = 'running'",
        (db.now(),),
    )
    auth.ensure_admin()
    auth.cleanup_sessions()
    if os.environ.get("NETZBLICK_SEED_DEMO", "1") != "0":
        demo.seed()
    yield


app = FastAPI(title="NetzBlick", version=APP_VERSION, lifespan=lifespan, docs_url=None, redoc_url=None)
protected = APIRouter(prefix="/api", dependencies=[Depends(auth.current_user)])
public = APIRouter(prefix="/api")


# ── Schemas ────────────────────────────────────────────────────────────────

class LoginIn(BaseModel):
    username: str = Field(max_length=80)
    password: str = Field(max_length=200)


class AssetIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    target: str = Field(min_length=1, max_length=253)
    notes: str = Field(default="", max_length=500)
    confirm_ownership: bool = False


class ScanIn(BaseModel):
    asset_id: str
    profile: str = "standard"


class SettingsIn(BaseModel):
    api_key: str | None = None
    model: str | None = None
    ai_enabled: bool | None = None


class PasswordIn(BaseModel):
    current: str
    new: str


class TestKeyIn(BaseModel):
    api_key: str | None = None


# ── Helfer ─────────────────────────────────────────────────────────────────

def _client(request: Request) -> str:
    return request.client.host if request.client else ""


def _asset_or_404(asset_id: str) -> dict[str, Any]:
    row = db.one("SELECT * FROM assets WHERE id = ?", (asset_id,))
    if not row:
        raise HTTPException(status_code=404, detail="Asset nicht gefunden.")
    return row


def _scan_or_404(scan_id: str) -> dict[str, Any]:
    row = db.one("SELECT * FROM scans WHERE id = ?", (scan_id,))
    if not row:
        raise HTTPException(status_code=404, detail="Scan nicht gefunden.")
    return row


def _scan_json(row: dict[str, Any]) -> dict[str, Any]:
    data = dict(row)
    data["counts"] = db.loads(data.get("counts"), {})
    data["log"] = db.loads(data.get("log"), [])
    data["ai"] = db.loads(data.get("ai_report"), None)
    data.pop("ai_report", None)
    return data


def _asset_json(row: dict[str, Any]) -> dict[str, Any]:
    data = dict(row)
    data["risk"] = int(row.get("scan_risk") or 0)
    data["counts"] = db.loads(row.get("scan_counts"), {})
    data["last_scan"] = {
        "id": row.get("scan_id"),
        "status": row.get("scan_status"),
        "finished_at": row.get("scan_finished"),
        "risk": int(row.get("scan_risk") or 0),
    } if row.get("scan_id") else None
    for key in ("scan_risk", "scan_counts", "scan_status", "scan_finished", "scan_ai"):
        data.pop(key, None)
    data["verified"] = bool(data.get("verified"))
    data["is_demo"] = bool(data.get("is_demo"))
    return data


def _asset_query(extra: str = "") -> str:
    return (
        "SELECT a.*, s.id AS scan_id, s.status AS scan_status, s.risk AS scan_risk, "
        "s.counts AS scan_counts, s.finished_at AS scan_finished, s.ai_report AS scan_ai "
        "FROM assets a LEFT JOIN scans s ON s.id = "
        "(SELECT id FROM scans WHERE asset_id = a.id ORDER BY started_at DESC LIMIT 1) "
        + extra
    )


def _overview() -> dict[str, Any]:
    rows = db.query(_asset_query("ORDER BY a.name COLLATE NOCASE"))
    totals = {"high": 0, "medium": 0, "low": 0, "info": 0, "ports": 0, "open": 0}
    max_risk = 0
    last_at = ""
    for row in rows:
        counts = db.loads(row.get("scan_counts"), {})
        for key in ("high", "medium", "low", "info", "ports"):
            totals[key] += int(counts.get(key, 0) or 0)
        totals["open"] += int(counts.get("high", 0)) + int(counts.get("medium", 0))
        max_risk = max(max_risk, int(row.get("scan_risk") or 0))
        last_at = max(last_at, row.get("scan_finished") or "")
    active = scanner.manager.active()
    return {
        "assets": [_asset_json(r) for r in rows],
        "totals": totals,
        "max_risk": max_risk,
        "last_scan_at": last_at or None,
        "demo_count": sum(1 for r in rows if r.get("is_demo")),
        "active_scan": active,
        "version": APP_VERSION,
    }


def _detail(scan_id: str) -> dict[str, Any]:
    scan = _scan_or_404(scan_id)
    asset = _asset_or_404(scan["asset_id"])
    services = db.query("SELECT * FROM services WHERE scan_id = ? ORDER BY port", (scan_id,))
    for svc in services:
        svc["cert"] = db.loads(svc.get("cert"), {})
        svc["tls"] = bool(svc["tls"])
    findings = db.query("SELECT * FROM findings WHERE scan_id = ?", (scan_id,))
    findings.sort(key=lambda f: (SEV_ORDER.get(f["severity"], 9), f["title"]))
    return {
        "scan": _scan_json(scan),
        "asset": _asset_json(asset),
        "services": services,
        "findings": findings,
    }


@public.post("/auth/login")
def login(body: LoginIn, request: Request, response: Response):
    token = auth.login(body.username, body.password, _client(request))
    response.set_cookie(auth.COOKIE, token, max_age=60 * 60 * 24 * auth.SESSION_DAYS,
                        httponly=True, samesite="lax", path="/")
    return {"ok": True}


@protected.post("/auth/logout")
def logout(request: Request, response: Response):
    auth.logout(request.cookies.get(auth.COOKIE, ""), _client(request))
    response.delete_cookie(auth.COOKIE, path="/")
    return {"ok": True}


@protected.get("/auth/me")
def me(user: dict = Depends(auth.current_user)):  # noqa: B008
    return {"username": user["username"], "version": APP_VERSION}


@protected.post("/auth/password")
def change_password(body: PasswordIn, response: Response, user: dict = Depends(auth.current_user)):  # noqa: B008
    auth.change_password(user["id"], body.current, body.new)
    response.delete_cookie(auth.COOKIE, path="/")
    return {"ok": True}


# ── Übersicht & Assets ─────────────────────────────────────────────────────

@protected.get("/overview")
def overview():
    return _overview()


@protected.get("/assets")
def list_assets():
    rows = db.query(_asset_query("ORDER BY a.name COLLATE NOCASE"))
    return {"assets": [_asset_json(r) for r in rows]}


@protected.post("/assets")
def create_asset(body: AssetIn, request: Request):
    name = body.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Bitte einen Namen angeben.")
    if not body.confirm_ownership:
        raise HTTPException(
            status_code=400,
            detail="Bitte bestätigen: Das Ziel gehört dir oder du hast eine schriftliche Freigabe.",
        )
    try:
        info = scope.classify(body.target)
    except scope.ScopeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    existing = db.one("SELECT id FROM assets WHERE lower(target) = lower(?)", (info.target,))
    if existing:
        raise HTTPException(status_code=409, detail="Dieses Ziel ist bereits angelegt.")
    asset_id = db.new_id("a_")
    token = scope.new_verify_token() if info.needs_verification else ""
    db.insert("assets", {
        "id": asset_id,
        "name": name,
        "target": info.target,
        "kind": info.kind,
        "scope": info.scope,
        "verified": 0 if info.needs_verification else 1,
        "verify_token": token,
        "notes": body.notes.strip(),
        "is_demo": 0,
        "created_at": db.now(),
    })
    db.add_audit("asset.create", f"{name} → {info.target} ({info.scope})", _client(request))
    row = db.one(_asset_query("WHERE a.id = ?"), (asset_id,))
    result = _asset_json(row)
    result["verification"] = None if not token else {
        "token": token,
        "dns_name": f"_netzblick.{info.target}",
        "http_url": f"http://{info.target}/.well-known/netzblick-verify.txt",
        "note": "Öffentliche Ziele brauchen einen Nachweis. Alternativ als private Adresse im eigenen Netz anlegen.",
    }
    return result


@protected.post("/assets/self")
def create_self_asset(request: Request):
    row = db.one("SELECT id FROM assets WHERE target IN ('127.0.0.1', '::1')")
    if row:
        full = db.one(_asset_query("WHERE a.id = ?"), (row["id"],))
        return _asset_json(full)
    asset_id = db.new_id("a_")
    db.insert("assets", {
        "id": asset_id,
        "name": "Dieser Server",
        "target": "127.0.0.1",
        "kind": "ip",
        "scope": "localhost",
        "verified": 1,
        "verify_token": "",
        "notes": "Selbsttest: prüft nur die Loopback-Adresse des Containers.",
        "is_demo": 0,
        "created_at": db.now(),
    })
    db.add_audit("asset.create.self", "Loopback-Selbsttest angelegt", _client(request))
    full = db.one(_asset_query("WHERE a.id = ?"), (asset_id,))
    return _asset_json(full)


@protected.get("/assets/{asset_id}")
def asset_detail(asset_id: str):
    _asset_or_404(asset_id)
    row = db.one(_asset_query("WHERE a.id = ?"), (asset_id,))
    scans = db.query(
        "SELECT id, profile, mode, status, progress, stage, started_at, finished_at, risk, counts "
        "FROM scans WHERE asset_id = ? ORDER BY started_at DESC LIMIT 12", (asset_id,),
    )
    for item in scans:
        item["counts"] = db.loads(item.get("counts"), {})
    return {"asset": _asset_json(row), "scans": scans}


@protected.post("/assets/{asset_id}/verify")
def verify_asset(asset_id: str, request: Request):
    asset = _asset_or_404(asset_id)
    if asset["scope"] != "public":
        return {"verified": True, "message": "Private Ziele brauchen keinen Nachweis."}
    ok, message = scope.verify_asset(asset)
    if ok:
        db.execute("UPDATE assets SET verified = 1 WHERE id = ?", (asset_id,))
        db.add_audit("asset.verify", f"{asset['target']}: {message}", _client(request))
    return {"verified": bool(ok), "message": message}


@protected.delete("/assets/{asset_id}")
def delete_asset(asset_id: str, request: Request):
    asset = _asset_or_404(asset_id)
    active = scanner.manager.active()
    if active and active["asset_id"] == asset_id:
        raise HTTPException(status_code=409, detail="Für dieses Asset läuft gerade ein Scan.")
    db.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
    db.add_audit("asset.delete", f"{asset['name']} ({asset['target']})", _client(request))
    return {"ok": True}


# ── Scans ─────────────────────────────────────────────────────────────────

@protected.post("/scans")
def start_scan(body: ScanIn, request: Request):
    asset = _asset_or_404(body.asset_id)
    if asset["is_demo"]:
        raise HTTPException(status_code=400, detail="Demo-Assets sind simuliert und werden nicht gescannt.")
    if asset["scope"] == "public" and not asset["verified"]:
        raise HTTPException(status_code=400, detail="Öffentliches Ziel ist noch nicht verifiziert.")
    if body.profile not in scanner.PROFILES:
        raise HTTPException(status_code=400, detail="Unbekanntes Profil.")
    if scanner.manager.active():
        raise HTTPException(status_code=409, detail="Es läuft bereits ein Scan. Bitte warten oder abbrechen.")
    scan_id = db.new_id("sc_")
    db.insert("scans", {
        "id": scan_id,
        "asset_id": asset["id"],
        "profile": body.profile,
        "mode": "live",
        "status": "running",
        "progress": 0,
        "stage": "Start",
        "started_at": db.now(),
        "finished_at": None,
        "error": "",
        "risk": 0,
        "counts": "{}",
        "log": "[]",
        "ai_report": "",
        "ai_model": "",
        "ai_at": "",
        "cancel": 0,
    })
    db.add_audit("scan.start", f"{asset['name']} ({asset['target']}), Profil {body.profile}", _client(request))
    scanner.manager.start(scan_id, asset, body.profile)
    return {"scan": _scan_or_404(scan_id)}


@protected.get("/scans")
def list_scans(asset_id: str | None = None):
    if asset_id:
        rows = db.query(
            "SELECT s.*, a.name AS asset_name, a.target AS asset_target FROM scans s "
            "JOIN assets a ON a.id = s.asset_id WHERE s.asset_id = ? "
            "ORDER BY s.started_at DESC LIMIT 50", (asset_id,),
        )
    else:
        rows = db.query(
            "SELECT s.*, a.name AS asset_name, a.target AS asset_target FROM scans s "
            "JOIN assets a ON a.id = s.asset_id ORDER BY s.started_at DESC LIMIT 50"
        )
    return {"scans": [_scan_json(r) for r in rows]}


@protected.get("/scans/{scan_id}")
def scan_detail(scan_id: str):
    return _detail(scan_id)


@protected.post("/scans/{scan_id}/cancel")
def cancel_scan(scan_id: str, request: Request):
    scan = _scan_or_404(scan_id)
    if scan["status"] != "running":
        raise HTTPException(status_code=400, detail="Dieser Scan läuft nicht.")
    scanner.manager.cancel(scan_id)
    db.add_audit("scan.cancel", scan_id, _client(request))
    return {"ok": True}


# ── Befunde & Graph ───────────────────────────────────────────────────────

@protected.get("/findings")
def list_findings(severity: str | None = None, asset_id: str | None = None,
                  scan_id: str | None = None):
    sql = ("SELECT f.*, a.name AS asset_name, a.target AS asset_target FROM findings f "
           "JOIN assets a ON a.id = f.asset_id WHERE 1=1")
    params: list[Any] = []
    if severity:
        levels = [s for s in severity.split(",") if s in SEV_ORDER]
        if levels:
            sql += " AND f.severity IN (" + ",".join("?" for _ in levels) + ")"
            params.extend(levels)
    if asset_id:
        sql += " AND f.asset_id = ?"
        params.append(asset_id)
    if scan_id:
        sql += " AND f.scan_id = ?"
        params.append(scan_id)
    sql += " LIMIT 600"
    rows = db.query(sql, params)
    rows.sort(key=lambda f: (SEV_ORDER.get(f["severity"], 9), f["asset_name"].lower(), f["title"]))
    return {"findings": rows}


@protected.get("/graph")
def graph():
    rows = db.query(
        "SELECT a.id, a.name, a.target, a.scope, a.is_demo, s.id AS scan_id, s.risk, s.counts "
        "FROM assets a JOIN scans s ON s.id = "
        "(SELECT id FROM scans WHERE asset_id = a.id AND status = 'done' ORDER BY started_at DESC LIMIT 1)"
    )
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, str]] = []
    for row in rows:
        asset_node = f"a:{row['id']}"
        nodes.append({
            "id": asset_node, "kind": "asset", "label": row["name"],
            "sub": row["target"], "risk": int(row["risk"] or 0),
            "scope": row["scope"], "demo": bool(row["is_demo"]),
        })
        services = db.query("SELECT * FROM services WHERE scan_id = ? ORDER BY port", (row["scan_id"],))
        for svc in services:
            svc_node = f"s:{svc['id']}"
            nodes.append({
                "id": svc_node, "kind": "service", "label": str(svc["port"]),
                "sub": svc["service"], "port": svc["port"], "tls": bool(svc["tls"]),
            })
            edges.append({"source": asset_node, "target": svc_node})
        findings = db.query("SELECT * FROM findings WHERE scan_id = ?", (row["scan_id"],))
        findings.sort(key=lambda f: SEV_ORDER.get(f["severity"], 9))
        for finding in findings[:5]:
            find_node = f"f:{finding['id']}"
            nodes.append({
                "id": find_node, "kind": "finding", "label": finding["title"],
                "severity": finding["severity"],
            })
            edges.append({"source": asset_node, "target": find_node})
    return {"nodes": nodes, "edges": edges}


# ── KI-Bericht ────────────────────────────────────────────────────────────

def _ai_context(scan_id: str) -> tuple[dict, dict, list[dict], list[dict]]:
    scan = _scan_or_404(scan_id)
    if scan["status"] != "done":
        raise HTTPException(status_code=400, detail="Der Scan ist noch nicht abgeschlossen.")
    asset = _asset_or_404(scan["asset_id"])
    services = db.query("SELECT * FROM services WHERE scan_id = ? ORDER BY port", (scan_id,))
    findings = db.query("SELECT * FROM findings WHERE scan_id = ?", (scan_id,))
    findings.sort(key=lambda f: SEV_ORDER.get(f["severity"], 9))
    return asset, scan, services, findings


@protected.get("/scans/{scan_id}/ai/preview")
def ai_preview(scan_id: str):
    asset, scan, services, findings = _ai_context(scan_id)
    return ai.preview(asset, scan, services, findings)


@protected.post("/scans/{scan_id}/ai")
def ai_generate(scan_id: str, request: Request):
    asset, scan, services, findings = _ai_context(scan_id)
    try:
        report = ai.generate(asset, scan, services, findings)
    except ai.AIError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc
    db.execute(
        "UPDATE scans SET ai_report = ?, ai_model = ?, ai_at = ? WHERE id = ?",
        (db.dumps(report), report.get("model", ai.model()), db.now(), scan_id),
    )
    db.add_audit("ai.report", f"{asset['name']}, Modell {report.get('model', '')}", _client(request))
    return {"report": report}


# ── Einstellungen ─────────────────────────────────────────────────────────

@protected.get("/settings")
def get_settings():
    return {
        **ai.key_info(),
        "model": ai.model(),
        "ai_enabled": ai.enabled(),
        "demo_count": (db.one("SELECT COUNT(*) AS n FROM assets WHERE is_demo = 1") or {"n": 0})["n"],
        "version": APP_VERSION,
    }


@protected.put("/settings")
def put_settings(body: SettingsIn, request: Request):
    if body.api_key is not None:
        key = body.api_key.strip()
        if key and not key.startswith("sk-or-"):
            raise HTTPException(status_code=400, detail="Ein OpenRouter-Key beginnt mit „sk-or-“.")
        db.set_setting("openrouter_key", encrypt(key) if key else "")
        db.add_audit("settings.key", "OpenRouter-Key gesetzt" if key else "OpenRouter-Key entfernt", _client(request))
    if body.model is not None:
        model = body.model.strip()
        if model and not re.fullmatch(r"[A-Za-z0-9._:/-]{2,120}", model):
            raise HTTPException(status_code=400, detail="Ungültiger Modellname.")
        db.set_setting("openrouter_model", model)
        db.add_audit("settings.model", model, _client(request))
    if body.ai_enabled is not None:
        db.set_setting("ai_enabled", "1" if body.ai_enabled else "0")
        db.add_audit("settings.ai", "KI aktiviert" if body.ai_enabled else "KI deaktiviert", _client(request))
    return get_settings()


@protected.post("/settings/test-ai")
def test_ai(body: TestKeyIn):
    try:
        return ai.test_key(body.api_key)
    except ai.AIError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.message) from exc


# ── Audit, Demo, Export ───────────────────────────────────────────────────

@protected.get("/audit")
def audit_log(limit: int = 100):
    limit = max(1, min(limit, 500))
    return {"entries": db.query("SELECT * FROM audit ORDER BY id DESC LIMIT ?", (limit,))}


@protected.post("/demo/seed")
def seed_demo():
    created = demo.seed()
    return {"created": created, **({"message": "Demo bereits vorhanden."} if not created else {})}


@protected.delete("/demo")
def delete_demo():
    return {"removed": demo.remove()}


@protected.get("/export/{scan_id}.md")
def export_markdown(scan_id: str):
    data = _detail(scan_id)
    scan, asset, services, findings = data["scan"], data["asset"], data["services"], data["findings"]
    lines: list[str] = []
    lines.append(f"# NetzBlick-Bericht: {asset['name']}")
    lines.append("")
    lines.append(f"- Ziel: `{asset['target']}`")
    lines.append(f"- Umgebung: {asset['scope']}")
    lines.append(f"- Scan: {scan['started_at']} · Profil {scan['profile']} · Modus {scan['mode']}")
    lines.append(f"- Risiko: **{scan['risk']}/100**")
    lines.append(f"- Befunde: {scan['counts'].get('high', 0)} hoch, {scan['counts'].get('medium', 0)} mittel, "
                 f"{scan['counts'].get('low', 0)} niedrig, {scan['counts'].get('info', 0)} Info")
    lines.append("")
    lines.append("> Rein lesende Prüfung ohne Ausnutzung. Kein vollständiger Pentest, keine Garantie auf Vollständigkeit.")
    lines.append("")
    if services:
        lines.append("## Dienste")
        lines.append("")
        lines.append("| Port | Dienst | TLS | Titel |")
        lines.append("|---|---|---|---|")
        for svc in services:
            title = (svc.get("title") or "").replace("|", "/")
            lines.append(f"| {svc['port']}/tcp | {svc['service']} | {'ja' if svc['tls'] else 'nein'} | {title} |")
        lines.append("")
    if findings:
        lines.append("## Befunde")
        lines.append("")
        for finding in findings:
            lines.append(f"### [{finding['severity'].upper()}] {finding['title']}")
            lines.append("")
            lines.append(f"**Beobachtung:** {finding['evidence']}")
            lines.append("")
            lines.append(f"**Empfehlung:** {finding['remediation']}")
            lines.append("")
    report = scan.get("ai")
    if report and report.get("summary"):
        lines.append("## KI-Einschätzung")
        lines.append("")
        lines.append(report.get("summary", ""))
        lines.append("")
        if report.get("assessment"):
            lines.append(report["assessment"])
            lines.append("")
        for action in report.get("top_actions", []):
            lines.append(f"- **{action.get('title', '')}** ({action.get('effort', '')}): "
                         f"{action.get('why', '')} {action.get('how', '')}")
        lines.append("")
        lines.append(f"_Modell: {report.get('model', 'unbekannt')}. KI erklärt Befunde, sie erzeugt sie nicht._")
    content = "\n".join(lines).strip() + "\n"
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", asset["target"]).strip("-") or "ziel"
    return PlainTextResponse(
        content,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="netzblick-{safe}.md"'},
    )


# ── Health, Demo-Auto, Middleware, Static ─────────────────────────────────

@app.get("/health")
def health():
    db.one("SELECT 1 AS ok")
    return {"ok": True, "version": APP_VERSION}


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.method in ("POST", "PUT", "DELETE", "PATCH") and request.url.path.startswith("/api/"):
        origin = request.headers.get("origin")
        if origin and urlsplit(origin).netloc != request.headers.get("host", ""):
            return JSONResponse({"detail": "Origin nicht erlaubt."}, status_code=403)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "connect-src 'self'; font-src 'self'; frame-ancestors 'none'",
    )
    return response


app.include_router(public)
app.include_router(protected)

if WEB_DIST.is_dir():
    assets_dir = WEB_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        if path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Nicht gefunden.")
        candidate = (WEB_DIST / path).resolve()
        try:
            inside = WEB_DIST.resolve() in candidate.parents
        except OSError:
            inside = False
        if path and inside and candidate.is_file():
            return FileResponse(candidate)
        index = WEB_DIST / "index.html"
        if index.is_file():
            return FileResponse(index, headers={"Cache-Control": "no-store"})
        raise HTTPException(status_code=404, detail="Oberfläche nicht gebaut.")
else:
    @app.get("/", include_in_schema=False)
    def missing_ui():
        return JSONResponse(
            {"detail": "Web-UI nicht gebaut. Im Projektordner: cd web && npm ci && npm run build."},
            status_code=503,
        )
