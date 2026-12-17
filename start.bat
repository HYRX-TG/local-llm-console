@echo off
chcp 65001 >nul
title Local LLM Console (8788)
REM One-click launcher for Windows: starts server.py on 8788 and opens the browser.
REM Requires Python 3.9+ on PATH (or set PY below to a full path).
setlocal
if not defined PY set "PY=python"
"%PY%" "%~dp0server.py" --port 8788
if errorlevel 1 (
  echo.
  echo [ERROR] server.py failed to start. Is Python installed and on PATH?
  echo         Try:  python --version
  pause
)
