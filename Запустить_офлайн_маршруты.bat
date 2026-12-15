@echo off
setlocal
cd /d "%~dp0"
if defined ROUTE_PYTHON (
    set "route_python="%ROUTE_PYTHON%""
) else if exist "%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe" (
    set "route_python="%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe""
) else (
    set "route_python=py -3.12"
)

%route_python% -B -c "import sys, tkinter; sys.exit(sys.version_info < (3, 12))"
if errorlevel 1 (
    echo Python 3.12 x64 with Tkinter is required. Set ROUTE_PYTHON to the full path of python.exe if needed.
    pause
    exit /b 1
)

%route_python% -B -c "import sys; sys.path[:0] = ['.offline-runtime/python-libs']; import valhalla, osmium" > nul 2>&1
if errorlevel 1 (
    %route_python% -m pip install --disable-pip-version-check --only-binary=:all: --target ".offline-runtime/python-libs" -r offline-requirements.txt
    if errorlevel 1 (
        pause
        exit /b 1
    )
)
%route_python% -B offline_routing.py desktop
if errorlevel 1 pause
