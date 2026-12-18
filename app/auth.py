"""Login, Sessions und Setup des ersten Benutzers."""
from __future__ import annotations

import os
import secrets
import time
from datetime import datetime, timedelta, timezone

import db
from crypto import hash_password, token_hash, verify_password
from fastapi import HTTPException, Request

COOKIE = "nb_session"
SESSION_DAYS = 7
_USERNAME = os.environ.get("NETZBLICK_ADMIN_USER", "admin")
_FAILS: dict[str, list[float]] = {}


def ensure_admin() -> None:
    if db.one("SELECT id FROM users LIMIT 1"):
        return
    password = os.environ.get("NETZBLICK_ADMIN_PASSWORD", "").strip()
    generated = not password
    if generated:
        password = secrets.token_urlsafe(12)
        path = os.path.join(db.DATA_DIR, "initial-admin-password.txt")
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(password + "\n")
        print(f"[netzblick] Erstes Admin-Passwort: {password}", flush=True)
        print(f"[netzblick] gespeichert in {path}", flush=True)
    db.insert(
        "users",
        {
            "id": db.new_id("u_"),
            "username": _USERNAME,
            "pwhash": hash_password(password),
            "created_at": db.now(),
        },
    )
    db.add_audit("setup.admin", f"Benutzer {_USERNAME} angelegt" + (" (generiertes Passwort)" if generated else ""))


def _rate_limited(ip: str) -> bool:
    stamps = [t for t in _FAILS.get(ip, []) if time.time() - t < 300]
    _FAILS[ip] = stamps
    return len(stamps) >= 10


def login(username: str, password: str, ip: str) -> str:
    if _rate_limited(ip):
        raise HTTPException(status_code=429, detail="Zu viele Fehlversuche. Bitte 5 Minuten warten.")
    row = db.one("SELECT * FROM users WHERE username = ?", (username.strip(),))
    if not row or not verify_password(password, row["pwhash"]):
        _FAILS.setdefault(ip, []).append(time.time())
        db.add_audit("auth.failed", f"Benutzer {username[:60]}", ip)
        raise HTTPException(status_code=401, detail="Benutzername oder Passwort stimmt nicht.")
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + timedelta(days=SESSION_DAYS)).isoformat(timespec="seconds")
    db.insert("sessions", {"token": token_hash(token), "user_id": row["id"], "expires_at": expires})
    db.add_audit("auth.login", f"Benutzer {row['username']}", ip)
    return token


def logout(token: str, ip: str = "") -> None:
    if token:
        db.execute("DELETE FROM sessions WHERE token = ?", (token_hash(token),))
        db.add_audit("auth.logout", "", ip)


def change_password(user_id: str, current: str, new: str) -> None:
    if len(new) < 10:
        raise HTTPException(status_code=400, detail="Das neue Passwort braucht mindestens 10 Zeichen.")
    row = db.one("SELECT * FROM users WHERE id = ?", (user_id,))
    if not row or not verify_password(current, row["pwhash"]):
        raise HTTPException(status_code=400, detail="Das aktuelle Passwort ist falsch.")
    db.execute("UPDATE users SET pwhash = ? WHERE id = ?", (hash_password(new), user_id))
    db.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    db.add_audit("auth.password", "Passwort geändert")


def current_user(request: Request) -> dict:
    token = request.cookies.get(COOKIE, "")
    if not token:
        raise HTTPException(status_code=401, detail="Nicht angemeldet.")
    row = db.one(
        "SELECT u.id, u.username, s.expires_at FROM sessions s "
        "JOIN users u ON u.id = s.user_id WHERE s.token = ?",
        (token_hash(token),),
    )
    if not row:
        raise HTTPException(status_code=401, detail="Sitzung abgelaufen.")
    if row["expires_at"] < datetime.now(timezone.utc).isoformat(timespec="seconds"):
        db.execute("DELETE FROM sessions WHERE token = ?", (token_hash(token),))
        raise HTTPException(status_code=401, detail="Sitzung abgelaufen.")
    return {"id": row["id"], "username": row["username"]}


def cleanup_sessions() -> None:
    db.execute("DELETE FROM sessions WHERE expires_at < ?", (datetime.now(timezone.utc).isoformat(timespec="seconds"),))
