@echo off
rem Serves this folder on your local network and opens the studio.
rem
rem The recorded drum kit lives in samples\ as separate audio files, and a
rem browser refuses to read files off disk from a file:// page. Opening
rem index.html directly still works — the drums just fall back to the
rem synthesised kit. Run this instead to hear the real one.
rem
rem The server listens on every interface, so anything on the same Wi-Fi
rem can reach it at the address printed below. Windows will most likely
rem ask to let Python through the firewall the first time — say yes, and
rem tick the "private networks" box.

set PORT=8123

where python >nul 2>&1
if errorlevel 1 (
  echo Python was not found on PATH.
  echo Serve this folder any other way you like, or open index.html
  echo directly to use the synthesised kit.
  pause
  exit /b 1
)

rem Whichever address this machine actually reaches the network on.
set LANIP=
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command ^
  "try { (Find-NetRoute -RemoteIPAddress 1.1.1.1 -ErrorAction Stop)[0].IPAddress } catch { '' }"`) do set LANIP=%%i

echo.
echo   Loopsmith is serving on port %PORT%
echo.
echo     this machine   http://localhost:%PORT%/index.html
if defined LANIP (
  echo     phone/tablet   http://%LANIP%:%PORT%/index.html
) else (
  echo     phone/tablet   run ipconfig, take the IPv4 address, port %PORT%
)
echo.
echo   Both devices have to be on the same network. Ctrl+C stops the server.
echo.

start "" http://localhost:%PORT%/index.html
python -m http.server %PORT% --bind 0.0.0.0
