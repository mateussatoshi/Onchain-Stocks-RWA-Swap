#!/usr/bin/env bash
# Sobe front + PHP na mesma origem: http://localhost:8000
# Requer PHP 8.1+ com a extensão curl.
set -e
cd "$(dirname "$0")"
if [ -f .env ]; then set -a; . ./.env; set +a; fi
PORT="${PORT:-8000}"
echo "Onshare em http://localhost:${PORT}  (Ctrl+C para parar)"
exec php -S "localhost:${PORT}" -t .
