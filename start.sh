#!/bin/sh
# Serves this folder on your local network and opens the studio.
#
# The recorded drum kit lives in samples/ as separate audio files, and a
# browser refuses to read files off disk from a file:// page. Opening
# index.html directly still works — the drums just fall back to the
# synthesised kit. Run this instead to hear the real one.
#
# The server listens on every interface, so anything on the same Wi-Fi can
# reach it at the address printed below.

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

# Whichever address this machine actually reaches the network on. Every
# route here is best-effort; falling through to none is not fatal.
LANIP=$(
  { ip route get 1.1.1.1 2>/dev/null | sed -n 's/.*src \([0-9.]*\).*/\1/p'; } ||
  { route -n get 1.1.1.1 2>/dev/null | sed -n 's/.*interface: \(.*\)/\1/p' | xargs -I{} ipconfig getifaddr {} 2>/dev/null; }
)
[ -z "$LANIP" ] && LANIP=$(hostname -I 2>/dev/null | awk '{print $1}')

echo
echo "  Loopsmith is serving on port $PORT"
echo
echo "    this machine   $URL"
if [ -n "$LANIP" ]; then
  echo "    phone/tablet   http://$LANIP:$PORT/index.html"
else
  echo "    phone/tablet   find this machine's LAN address, then port $PORT"
fi
echo
echo "  Both devices have to be on the same network. Ctrl+C stops the server."
echo

# Open the browser once the server is actually accepting connections,
# otherwise the tab races the socket and lands on a refused page.
( sleep 1
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"
  elif command -v open >/dev/null 2>&1; then open "$URL"
  else echo "Open $URL"
  fi ) >/dev/null 2>&1 &

exec "$PY" -m http.server "$PORT" --bind 0.0.0.0
