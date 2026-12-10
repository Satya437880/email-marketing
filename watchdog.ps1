# Keeps the email tool running without anyone checking on it.
# Run every 2 minutes by the Windows task "EmailToolWatchdog" (see install-watchdog.ps1).
# It restarts Redis (Memurai), the workers and the API when they hang or stop. It never touches the tunnel or the website.
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$logs = Join-Path $root ".logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$wlog = Join-Path $logs "watchdog.log"
function Say($m) {
  Add-Content $wlog ("{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $m)
  if ((Get-Item $wlog).Length -gt 500KB) { Get-Content $wlog -Tail 200 | Set-Content $wlog }
}

# A real PING over TCP with a hard timeout. A hung Redis accepts the connection but never answers.
function Test-Redis {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $c.ReceiveTimeout = 4000; $c.SendTimeout = 4000
    $c.Connect("127.0.0.1", 6379)
    $s = $c.GetStream()
    $b = [Text.Encoding]::ASCII.GetBytes("PING`r`n"); $s.Write($b, 0, $b.Length)
    $buf = New-Object byte[] 32; $n = $s.Read($buf, 0, 32)
    return ([Text.Encoding]::ASCII.GetString($buf, 0, $n) -match "PONG")
  } catch { return $false } finally { $c.Close() }
}

function Get-Workers { Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "worker\.js" } }

function Start-Workers {
  Get-Workers | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep 2
  Start-Process -WindowStyle Hidden -FilePath "node" -ArgumentList "worker.js" -WorkingDirectory $root `
    -RedirectStandardOutput (Join-Path $logs "workers.out.log") -RedirectStandardError (Join-Path $logs "workers.err.log")
  Say "workers started"
}

$restartWorkers = $false

# 1. Redis
if (-not (Test-Redis)) {
  Say "Redis is not answering - restarting it"
  Get-Process memurai -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep 2
  Start-Process -WindowStyle Hidden -FilePath "C:\Program Files\Memurai\memurai.exe" -ArgumentList "memurai.conf" -WorkingDirectory (Join-Path $root ".memurai")
  Start-Sleep 6
  if (Test-Redis) { Say "Redis is back" } else { Say "Redis still not answering" }
  $restartWorkers = $true   # the workers' Redis connection may be stuck, so start them fresh
}

# 2. Workers: must be running and must have logged recently (they log a plan_tick every 30 seconds)
$w = Get-Workers
$out = Join-Path $logs "workers.out.log"
$stale = (-not (Test-Path $out)) -or ((Get-Date) - (Get-Item $out).LastWriteTime).TotalSeconds -gt 180
if (-not $w) { Say "workers are not running"; $restartWorkers = $true }
elseif ($stale) { Say "workers have gone quiet for over 3 minutes"; $restartWorkers = $true }
if ($restartWorkers) { Start-Workers }

# 3. API
if (-not (Get-NetTCPConnection -State Listen -LocalPort 4000 -ErrorAction SilentlyContinue)) {
  Say "API is not running - starting it"
  Start-Process -WindowStyle Hidden -FilePath "node" -ArgumentList ('"' + (Join-Path $root "node_modules\tsx\dist\cli.mjs") + '"'), "src\server.ts" -WorkingDirectory (Join-Path $root "apps\api") `
    -RedirectStandardOutput (Join-Path $logs "api.out.log") -RedirectStandardError (Join-Path $logs "api.err.log")
}
