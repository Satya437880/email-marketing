# Run by the scheduled task "EmailMarketing-KeepPublic" at logon and every 5 minutes.
# Does nothing while everything works. Runs start-public.ps1 only when something is stopped
# or the public Vercel address can no longer reach the API.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$logs = Join-Path $root ".logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$log = Join-Path $logs "keep-public.log"
function Note($msg) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg) -Encoding utf8 }

function Test-Port($port) { [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) }

# Any answer below 500 (including 404) means the request reached the API. A dead tunnel gives 502 or a timeout.
function Test-Public {
  try { Invoke-WebRequest "https://email-marketings.vercel.app/v1/health" -UseBasicParsing -TimeoutSec 20 | Out-Null; return $true }
  catch { $code = [int]$_.Exception.Response.StatusCode; return ($code -gt 0 -and $code -lt 500) }
}

function Test-Everything {
  $workers = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "worker\.js|apps.workers" }
  (Test-Port 6379) -and (Test-Port 4000) -and (Test-Port 5173) -and [bool]$workers -and [bool](Get-Process cloudflared -ErrorAction SilentlyContinue) -and (Test-Public)
}

function Test-Internet { try { Invoke-WebRequest "https://github.com" -Method Head -UseBasicParsing -TimeoutSec 15 | Out-Null; $true } catch { $false } }

if (Test-Everything) { exit 0 }

# Check again after a minute, so a short blip or a Vercel deploy in progress does not restart the tunnel.
Start-Sleep -Seconds 60
if (Test-Everything) { exit 0 }

# Just after logon or wake the network may not be ready yet. If it stays down, the next run tries again.
for ($i = 0; $i -lt 12 -and -not (Test-Internet); $i++) { Start-Sleep -Seconds 10 }
if (-not (Test-Internet)) { Note "No internet. Will try again."; exit 0 }

# Cloudflare can take 10 minutes or more to publish a new quick-tunnel address. Replacing the tunnel before that
# starts the wait over, so a young tunnel is left alone as long as everything on this computer is running.
$tunnel = Get-Process cloudflared -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -Last 1
if ($tunnel -and ((Get-Date) - $tunnel.StartTime).TotalMinutes -lt 25) {
  $workers = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match "worker\.js|apps.workers" }
  if ((Test-Port 6379) -and (Test-Port 4000) -and [bool]$workers) {
    Note ("Tunnel started {0:N0} min ago. Giving its address time to go live." -f ((Get-Date) - $tunnel.StartTime).TotalMinutes)
    exit 0
  }
}

Note "Something is not working. Running start-public.ps1."
try { & (Join-Path $root "start-public.ps1") *>&1 | ForEach-Object { Note "$_" } }
catch { Note "FAILED: $_"; exit 1 }
