@echo off
title Facial Recognition System - Frontend Launcher
color 0A
setlocal

echo.
echo ============================================================
echo   FACIAL RECOGNITION SYSTEM - FRONTEND LAUNCHER
echo ============================================================
echo.

:: ── All paths are derived dynamically from this file's location ──────────────
:: ── Works regardless of folder name, username, or drive letter  ──────────────
set "ROOT=%~dp0"
set "BACKEND_DIR=%ROOT%program\backend_V2"
set "FRONTEND_DIR=%ROOT%program\frontend\electron"
set "VENV_DIR=%BACKEND_DIR%\.venv"
set "VENV_PYTHON=%VENV_DIR%\Scripts\python.exe"
set "VENV_PIP=%VENV_DIR%\Scripts\pip.exe"

:: ── [1/5] Check Python 3.9 ───────────────────────────────────────────────────
echo [1/5] Checking Python 3.9...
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

:: ── [2/5] Check Node.js ──────────────────────────────────────────────────────
echo [2/5] Checking Node.js...
node --version >nul 2>&1
if errorlevel 1 (
    echo.
    echo  ERROR: Node.js is not installed or not found.
    echo  Please install Node.js from: https://nodejs.org/
    echo.
    pause
    exit /b 1
)
echo        Found.

:: ── [3/5] Create or repair Python virtual environment ────────────────────────
echo [3/5] Setting up Python virtual environment...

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

:: ── [4/5] Install Python dependencies ───────────────────────────────────────
:pip_install
echo [4/5] Installing Python dependencies...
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

:: ── [5/5] Install Node.js dependencies (first time only) ────────────────────
echo [5/5] Setting up Node.js packages...
if not exist "%FRONTEND_DIR%\node_modules" (
    echo        Installing packages - this is a one-time setup...
    cd /d "%FRONTEND_DIR%"
    npm install
    if errorlevel 1 (
        echo.
        echo  ERROR: Failed to install Node.js dependencies.
        echo.
        pause
        exit /b 1
    )
    echo        Done.
) else (
    echo        Already installed. Skipping.
)

:: ── Launch ───────────────────────────────────────────────────────────────────
echo.
echo ============================================================
echo   All set! Launching the Facial Recognition app...
echo   This window will close once the app has started.
echo ============================================================
echo.

cd /d "%FRONTEND_DIR%"
set "BACKEND_PYTHON=%VENV_PYTHON%"
npm start

echo.
echo  The application has closed.
pause
