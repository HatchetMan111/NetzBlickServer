#!/usr/bin/env bash
# Startet NetzBlick im Vordergrund (systemd-ExecStart). Host/Port kommen aus
# /etc/netzblick/netzblick.env; sinnvolle Defaults, falls die Datei fehlt.
set -Eeuo pipefail

APP_DIR="${APP_DIR:-/opt/netzblick}"
export NETZBLICK_DATA_DIR="${NETZBLICK_DATA_DIR:-/var/lib/netzblick}"
export NETZBLICK_WEB_DIST="${NETZBLICK_WEB_DIST:-${APP_DIR}/web/dist}"

exec "${APP_DIR}/venv/bin/uvicorn" main:app \
    --app-dir "${APP_DIR}/app" \
    --host "${NETZBLICK_HOST:-0.0.0.0}" \
    --port "${NETZBLICK_PORT:-8090}" \
    --log-level warning
