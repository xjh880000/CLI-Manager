# 一键更新本机安装版（E:\CLI-Manager）到当前源码构建的 release 产物。
#
# 为什么需要它：主程序 E:\CLI-Manager\cli-manager.exe 正在运行时文件被锁死，
# 无法覆盖；必须在应用退出后替换。本脚本只做「备份 → 替换 → 启动」，
# 不会主动杀任何进程 —— 检测到应用还在跑就退出并提示你先退出。
#
# 用法（任选其一）：
#   1) 双击 scripts\update-local.bat（推荐）
#   2) 应用退出后运行：
#      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-local.ps1
#   3) 指定目录：-TargetDir "D:\其他安装目录"

param(
    [string]$TargetDir = "E:\CLI-Manager",
    [string]$ReleaseExe = (Join-Path $PSScriptRoot "..\src-tauri\target\release\cli-manager.exe"),
    [string]$DistDir = (Join-Path $PSScriptRoot "..\dist"),
    [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"

function Fail($msg) {
    Write-Host "[失败] $msg" -ForegroundColor Red
    exit 1
}

Write-Host "== CLI-Manager 本机更新 ==" -ForegroundColor Cyan

# 1) 前置检查：应用必须已退出，否则 exe 被占用
$running = Get-Process -Name "cli-manager" -ErrorAction SilentlyContinue
if ($running) {
    $pids = ($running | ForEach-Object { $_.Id }) -join ", "
    Write-Host "[请先退出应用] 检测到 cli-manager.exe 仍在运行（PID: $pids）。" -ForegroundColor Yellow
    Write-Host "  · 点窗口右上角 X 只是缩到托盘，真退出 = 托盘图标右键 → 退出。"
    Write-Host "  · 退出后重新运行本脚本即可。"
    exit 1
}

$ReleaseExe = [System.IO.Path]::GetFullPath($ReleaseExe)
$DistDir = [System.IO.Path]::GetFullPath($DistDir)
if (-not (Test-Path $ReleaseExe)) { Fail "找不到新构建的 exe：$ReleaseExe（请先运行 npx tauri build --no-bundle）" }
if (-not (Test-Path (Join-Path $DistDir "index.html"))) { Fail "找不到新构建的前端：$DistDir（请先运行 npm run build）" }
if (-not (Test-Path $TargetDir)) { Fail "目标目录不存在：$TargetDir" }

# 2) 备份
$targetExe = Join-Path $TargetDir "cli-manager.exe"
$targetDist = Join-Path $TargetDir "dist"
if (Test-Path $targetExe) {
    Copy-Item $targetExe (Join-Path $TargetDir "cli-manager.exe.bak-$stamp") -Force
    Write-Host "[备份] cli-manager.exe.bak-$stamp"
}
if (Test-Path $targetDist) {
    Copy-Item $targetDist (Join-Path $TargetDir "dist.bak-$stamp") -Recurse -Force
    Write-Host "[备份] dist.bak-$stamp"
}

# 3) 替换 exe
Copy-Item $ReleaseExe $targetExe -Force
Write-Host "[替换] cli-manager.exe ($((Get-Item $targetExe).Length) bytes)"

# 4) 替换 dist（先删旧目录再复制，避免旧哈希文件残留）
if (Test-Path $targetDist) { Remove-Item $targetDist -Recurse -Force }
Copy-Item $DistDir $targetDist -Recurse -Force
Write-Host "[替换] dist/ ($((Get-ChildItem $targetDist -Recurse -File | Measure-Object).Count) 个文件)"

# 5) 校验
if (-not (Test-Path (Join-Path $targetDist "index.html"))) { Fail "替换后 dist/index.html 不存在" }
if ((Get-Item $targetExe).Length -lt 10MB) { Fail "替换后的 exe 大小异常，可能复制不完整" }
Write-Host "[校验] 通过" -ForegroundColor Green

# 6) 启动（WMI Create：父进程是 WmiPrvSE，脱离当前终端，关掉终端也不会带走应用）
if (-not $NoLaunch) {
    Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = "`"$targetExe`""
        CurrentDirectory = $TargetDir
    } | Out-Null
    Start-Sleep -Milliseconds 800
    $proc = Get-Process -Name "cli-manager" -ErrorAction SilentlyContinue
    if ($proc) {
        Write-Host "[启动] cli-manager.exe PID: $(($proc | ForEach-Object { $_.Id }) -join ', ')" -ForegroundColor Green
    } else {
        Write-Host "[提示] 已发出启动命令，进程暂时未出现，请手动双击 $targetExe" -ForegroundColor Yellow
    }
}

Write-Host "完成：$TargetDir" -ForegroundColor Green
