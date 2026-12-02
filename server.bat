@echo off
setlocal

call pnpm install
call pnpm run build
rem "server.bat --local-only" lets only this computer connect (it listens on 127.0.0.1).
if /i "%~1"=="--local-only" (
    call pnpm run server:local-only
) else (
    call pnpm run server
)
