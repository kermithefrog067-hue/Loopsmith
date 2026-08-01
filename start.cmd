@echo off
rem Serves this folder and opens the studio.
rem
rem The recorded drum kit lives in samples\ as separate audio files, and a
rem browser refuses to read files off disk from a file:// page. Opening
rem index.html directly still works — the drums just fall back to the
rem synthesised kit. Run this instead to hear the real one.

set PORT=8123

where python >nul 2>&1
if errorlevel 1 (
  echo Python was not found on PATH.
  echo Serve this folder any other way you like, or open index.html
  echo directly to use the synthesised kit.
  pause
  exit /b 1
)

start "" http://localhost:%PORT%/index.html
python -m http.server %PORT%
