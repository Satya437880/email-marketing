# One-time setup: makes Windows run watchdog.ps1 every 2 minutes (and at sign-in) in the background.
# No admin rights needed. To remove it later:  Unregister-ScheduledTask EmailToolWatchdog -Confirm:$false
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $root "watchdog.ps1") + '"') -WorkingDirectory $root
$t1 = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$t2 = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 2)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName "EmailToolWatchdog" -Action $action -Trigger @($t1, $t2) -Settings $settings -Description "Restarts Redis, workers and API for the email tool when they hang" -Force | Out-Null
Get-ScheduledTask EmailToolWatchdog | Select-Object TaskName, State
