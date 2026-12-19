@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
title Zembla - 微火开发模式
cd /d "%~dp0" || goto :failed

rem 通过环境变量传递文件名，避免把路径直接拼进 PowerShell 源码。
set "ZEMBLA_LAUNCHER=%~f0"
set "ZEMBLA_RELAUNCHED="
if /i "%~1"=="--elevated" set "ZEMBLA_RELAUNCHED=1"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command ^
  "$user = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent());" ^
  "if ($user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 10 };" ^
  "if ($env:ZEMBLA_RELAUNCHED) { exit 1 };" ^
  "$q = [char]34; $command = '/d /s /c ' + $q + $q + $env:ZEMBLA_LAUNCHER + $q + ' --elevated' + $q;" ^
  "try { Start-Process -FilePath ($env:SystemRoot + '\System32\cmd.exe') -ArgumentList $command -Verb RunAs -WorkingDirectory ([IO.Path]::GetDirectoryName($env:ZEMBLA_LAUNCHER)) -ErrorAction Stop; exit 0 } catch { Write-Host $_.Exception.Message; exit 1 }"
if "%errorlevel%"=="0" exit /b 0
if not "%errorlevel%"=="10" (
    echo 未获得管理员权限，启动已取消。
    pause
    exit /b 1
)

rem 仅在当前开发窗口中设置工具链、编译输出与缓存位置。
set "TEMP=%CD%\.tmp\dev"
set "TMP=%TEMP%"
set "TMPDIR=%TEMP%"
set "npm_config_cache=%CD%\.npm-cache"
set "XDG_CACHE_HOME=%TEMP%\cache"
set "WEBVIEW2_USER_DATA_FOLDER=%CD%\.tmp\webview2-dev"
set "CARGO_TARGET_DIR=%CD%\Build\rust"
set "CARGO_BUILD_BUILD_DIR=%CARGO_TARGET_DIR%"
set "CARGO_INCREMENTAL=0"
if not exist "%TEMP%\" mkdir "%TEMP%"
if not exist "%TEMP%\" goto :failed
if not exist "linktmp\" mkdir "linktmp"
if not exist "linktmp\" goto :failed
if exist ".toolchain\cargo\bin\cargo.exe" set "CARGO_HOME=%CD%\.toolchain\cargo"
if exist ".toolchain\rustup\toolchains\" set "RUSTUP_HOME=%CD%\.toolchain\rustup"
if exist ".toolchain\npm-global\pnpm.cmd" set "PNPM_HOME=%CD%\.toolchain\npm-global"
set "PATH=%CD%\.toolchain\npm-global;%CD%\.toolchain\cargo\bin;%PATH%"
if not exist "node_modules\.bin\tauri.cmd" (
    echo 缺少项目依赖，请先在项目目录执行 pnpm install。
    goto :failed
)

echo 正在以管理员权限编译并启动微火，请保留此窗口。按 Ctrl+C 可停止开发服务。
call pnpm.cmd dev
if errorlevel 1 goto :failed
exit /b 0

:failed
echo 微火未能正常启动或已停止，请查看上方提示。
pause
exit /b 1
