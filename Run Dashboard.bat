@echo off
title Facial Recognition System - Dashboard
color 0A
setlocal

echo.
echo ============================================================
echo   FACIAL RECOGNITION SYSTEM - DASHBOARD LAUNCHER
echo ============================================================
echo.

:: ── All paths are derived dynamically from this file's location ──────────────
:: ── Works regardless of folder name, username, or drive letter  ──────────────
set "ROOT=%~dp0"
set "BACKEND_DIR=%ROOT%program\backend_V2"
set "VENV_DIR=%BACKEND_DIR%\.venv"
set "VENV_PYTHON=%VENV_DIR%\Scripts\python.exe"
set "VENV_PIP=%VENV_DIR%\Scripts\pip.exe"

:: ── [1/3] Check Python 3.9 ───────────────────────────────────────────────────
echo [1/3] Checking Python 3.9...
py -3.9 --version >nul 2>&1
if errorlevel 1 (
    echo.
    echo  ERROR: Python 3.9 is not installed or not found.
    echo  Please install Python 3.9.13 from:
    echo  https://www.python.org/downloads/release/python-3913/
    echo  Make sure to check "Add Python to PATH" during installation.
    echo.
    pause
    exit /b 1
)
echo        Found.

:: ── [2/3] Create or repair Python virtual environment ────────────────────────
echo [2/3] Setting up Python virtual environment...

:: If venv exists, verify it actually works (it could be stale from a
:: different folder location if the project was copied or moved).
if exist "%VENV_PYTHON%" (
    "%VENV_PYTHON%" --version >nul 2>&1
    if errorlevel 1 (
        echo        Existing virtual environment is broken or was moved.
        echo        Removing and recreating it...
        rmdir /s /q "%VENV_DIR%"
    ) else (
        echo        Already exists and working. Skipping.
        goto :pip_install
    )
)

echo        Creating virtual environment - this is a one-time setup...
py -3.9 -m venv "%VENV_DIR%"
if errorlevel 1 (
    echo.
    echo  ERROR: Failed to create virtual environment.
    echo.
    pause
    exit /b 1
)
echo        Virtual environment created successfully.

:: ── [3/3] Install Python dependencies ───────────────────────────────────────
:pip_install
echo [3/3] Installing Python dependencies...
echo        This may take several minutes on the first run. Please wait...
"%VENV_PIP%" install -r "%BACKEND_DIR%\requirements.txt"
if errorlevel 1 (
    echo.
    echo  ERROR: Failed to install Python dependencies.
    echo.
    echo  If you see an error about "insightface" or "failed building wheel":
    echo    1. Install Microsoft C++ Build Tools from:
    echo       https://visualstudio.microsoft.com/visual-cpp-build-tools/
    echo    2. Select "Desktop development with C++" and install.
    echo    3. Restart your PC, then double-click this file again.
    echo.
    pause
    exit /b 1
)
echo        Done.

:: ── Start the dashboard ──────────────────────────────────────────────────────
echo.
echo ============================================================
echo   Starting Dashboard server...
echo   Your browser will open automatically in a few seconds.
echo.
echo   Dashboard URL : http://localhost:8000
echo.
echo   KEEP THIS WINDOW OPEN while using the Dashboard.
echo   To stop the server, simply close this window.
echo ============================================================
echo.

:: Open the user's default browser after 4 seconds (in background)
start "" cmd /c "timeout /t 4 /nobreak >nul && start http://localhost:8000"

:: Run the server in the foreground.
:: Closing this window kills the server cleanly.
cd /d "%BACKEND_DIR%"
"%VENV_PYTHON%" run_api.py --host 0.0.0.0 --port 8000

echo.
echo  Dashboard server has stopped.
pause
