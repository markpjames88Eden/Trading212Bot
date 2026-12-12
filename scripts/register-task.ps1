# Registers a Windows scheduled task that runs one bot cycle every N hours.
# An alternative to keeping `npm start` running. Run from the repo root:
#   powershell -ExecutionPolicy Bypass -File scripts\register-task.ps1 -EveryHours 4
param(
    [int]$EveryHours = 4,
    [string]$TaskName = "Trading212FngBot"
)

$repo = (Resolve-Path "$PSScriptRoot\..").Path
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source

$action = New-ScheduledTaskAction -Execute $npm -Argument "run once" -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Hours $EveryHours)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10)

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Write-Host "Registered '$TaskName': runs every $EveryHours hour(s) in $repo. Remove with: Unregister-ScheduledTask -TaskName $TaskName"
