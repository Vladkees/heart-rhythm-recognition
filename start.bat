@echo off
rem Starts the local server (server.ps1) and opens the app in the default browser
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
