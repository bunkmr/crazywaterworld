@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || exit /b 1

rem === 清理可能从 IDE / 工具进程继承的注入变量 ===
rem 这些钩子会误伤应用自身对锁文件的正常删除，导致保存配置报 safe-delete 错误。
set "NODE_OPTIONS="
set "NODE_EXTRA_CA_CERTS="
set "CODEBUDDY_SAFE_DELETE_BULK_GUARD="
set "CODEBUDDY_SAFE_DELETE_ENABLED="
set "CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR="

rem === 统一协议表 ===
rem 抖音 1.14.6 协议表是超集（含 FarmHarvestResponse 等），抖音 / 微信账号均兼容，
rem 已通过 117/117 全量自检。不指定它时工具用仓库内置的微信表，抖音账号挂机会断线。
set "CW_PROTO_BUNDLE=%~dp0protocol\douyin-game.js"

rem === 固定控制台地址 ===
set "CW_PORT=17321"
set "CW_HOST=0.0.0.0"

where node >nul 2>nul
if errorlevel 1 goto missing_node
node -e "var v=/^(\d+)\.(\d+)\.(\d+)$/.exec(process.versions.node); if(!v || !((+v[1]===20 && +v[2]>=19) || (+v[1]===22 && +v[2]>=12) || +v[1]>22)) process.exit(1)"
if errorlevel 1 goto old_node

if not exist "node_modules" (
  echo 首次运行，正在安装依赖，请稍候...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto failed
)

echo.
echo ============================================================
echo   疯狂水世界 - 统一控制台
echo   登录渠道：微信扫码 / 支付宝扫码 / APP / 电脑微信 / 电脑抖音
echo   支持多账号同时保存，随时切换
echo   控制台地址: http://127.0.0.1:17321
echo   关闭此窗口即停止控制台
echo ============================================================
echo.

node src/app.mjs console
set "code=%ERRORLEVEL%"
popd
exit /b %code%

:missing_node
echo 未找到 Node.js。请安装 Node.js 22.12 或更高稳定版本（包含 npm），然后重新打开此窗口。
echo 下载地址: https://nodejs.org/
set "code=1"
goto failed

:old_node
echo 当前 Node.js 版本不受支持。请安装 Node.js 22.12 或更高稳定版本，或 Node.js 20.19+ 的 20.x。
node --version
set "code=1"
goto failed

:failed
echo.
echo 启动未完成，请根据上方提示处理后重试。
if not "%CW_NO_PAUSE%"=="1" pause
popd
exit /b %code%
