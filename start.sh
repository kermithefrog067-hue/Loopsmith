#!/bin/sh
# Serves this folder and opens the studio.
#
# The recorded drum kit lives in samples/ as separate audio files, and a
# browser refuses to read files off disk from a file:// page. Opening
# index.html directly still works — the drums just fall back to the
# synthesised kit. Run this instead to hear the real one.

PORT=8123
URL="http://localhost:$PORT/index.html"

if command -v python3 >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1; then
  PY=python
else
  echo "Python was not found on PATH."
  echo "Serve this folder any other way you like, or open index.html"
  echo "directly to use the synthesised kit."
  exit 1
fi

cd "$(dirname "$0")" || exit 1

# Open the browser once the server is actually accepting connections,
# otherwise the tab races the socket and lands on a refused page.
( sleep 1
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"
  elif command -v open >/dev/null 2>&1; then open "$URL"
  else echo "Open $URL"
  fi ) >/dev/null 2>&1 &

exec "$PY" -m http.server "$PORT"
