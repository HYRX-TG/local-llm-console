@echo off
chcp 65001 >nul
title Stop Local LLM Console (8788)
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
echo Stopped Local LLM Console on port 8788.
timeout /t 2 >nul
