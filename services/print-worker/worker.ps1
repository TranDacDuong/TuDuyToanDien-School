param(
  [switch]$Configure,
  [switch]$Check,
  [string]$Printer = 'Canon MF463dw (Mang LAN)'
)

$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'MindUp\PrintWorker'
$null = New-Item -ItemType Directory -Force $stateDir
$credentialFile = Join-Path $stateDir 'session.xml'
$clientCode = Get-Content -Raw (Join-Path $PSScriptRoot '../../supabaseClient.js')
$project = [regex]::Match($clientCode, 'SUPABASE_URL = "([^"]+)"').Groups[1].Value
$apiKey = [regex]::Match($clientCode, 'SUPABASE_KEY = "([^"]+)"').Groups[1].Value
$headers = @{ apikey = $apiKey }

function Invoke-PrintRpc($Body) {
  Invoke-RestMethod -Method Post -Uri "$project/rest/v1/rpc/manage_automatic_print" -Headers $headers `
    -ContentType 'application/json' -Body (ConvertTo-Json -Compress $Body) -TimeoutSec 20
}

function Connect-PrintAccount($Grant, $Body) {
  $session = Invoke-RestMethod -Method Post -Uri "$project/auth/v1/token?grant_type=$Grant" `
    -Headers @{ apikey = $apiKey } -ContentType 'application/json' `
    -Body (ConvertTo-Json -Compress $Body) -TimeoutSec 20
  $headers.Authorization = 'Bearer ' + $session.access_token
  $admin = Invoke-RestMethod -Method Post -Uri "$project/rest/v1/rpc/is_admin_actor" `
    -Headers $headers -ContentType 'application/json' -Body '{}' -TimeoutSec 20
  if ($admin -ne $true) { throw 'The MindUp account must be an administrator.' }
  ConvertTo-SecureString $session.refresh_token -AsPlainText -Force |
    Export-Clixml -LiteralPath "$credentialFile.tmp"
  Move-Item -LiteralPath "$credentialFile.tmp" -Destination $credentialFile -Force
  [DateTime]::UtcNow.AddSeconds([Math]::Max(60, $session.expires_in - 120))
}

$sumatra = @(
  (Join-Path $env:LOCALAPPDATA 'SumatraPDF\SumatraPDF.exe'),
  (Join-Path $env:ProgramFiles 'SumatraPDF\SumatraPDF.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (!$sumatra) { throw 'SumatraPDF is missing.' }
$null = Get-Printer -Name $Printer

if ($Configure) {
  $credential = Get-Credential -Message 'MindUp administrator email and password for the local print worker'
  if (!$credential) { return }
  $null = Connect-PrintAccount 'password' @{
    email = $credential.UserName
    password = $credential.GetNetworkCredential().Password
  }
  $taskArgs = '-NoProfile -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "' + $PSCommandPath + '"'
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $taskArgs
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName 'MindUp PDF Print Worker' -Action $action -Trigger $trigger `
    -Settings $settings -User $identity -Force | Out-Null
  Start-ScheduledTask -TaskName 'MindUp PDF Print Worker'
  return
}

if ($Check) {
  [pscustomobject]@{ Printer = $Printer; PdfEngine = $sumatra; Configured = (Test-Path $credentialFile) }
  return
}

$renewAt = [DateTime]::MinValue
$result = $null
while ($true) {
  try {
    if ([DateTime]::UtcNow -ge $renewAt) {
      $token = [pscredential]::new('refresh', (Import-Clixml -LiteralPath $credentialFile))
      $renewAt = Connect-PrintAccount 'refresh_token' @{ refresh_token = $token.GetNetworkCredential().Password }
    }
    if ($result) {
      $null = Invoke-PrintRpc $result
      $result = $null
    }
    $claimed = Invoke-PrintRpc @{ p_action = 'claim' }
    $job = if ($claimed) { $claimed[0] }
    if (!$job) { Start-Sleep -Seconds 5; continue }
    $id = [guid]$job.id
    $path = Join-Path $stateDir "$id.pdf"
    $result = @{ p_id = "$id"; p_action = 'review' }
    try {
      $null = Get-Printer -Name $Printer
      if ($job.copies -notin 1..100 -or ($job.pages -and $job.pages -notmatch '^ *[1-9][0-9]*( *- *[1-9][0-9]*)?( *, *[1-9][0-9]*( *- *[1-9][0-9]*)?)* *$')) {
        throw 'Invalid print settings.'
      }
      Invoke-WebRequest -UseBasicParsing -Uri "$project/storage/v1/object/authenticated/mindup-print-pdfs/$id.pdf" `
        -Headers $headers -OutFile $path -TimeoutSec 60
      $sides = if ($job.duplex) { 'duplexlong' } else { 'simplex' }
      $settings = @('paper=A4', 'fit', 'monochrome', 'collate', $sides, "$($job.copies)x")
      if ($job.pages) { $settings += ($job.pages -replace ' ', '') }
      $arguments = '-silent -print-to "' + $Printer + '" -print-settings "' + ($settings -join ',') + '" "' + $path + '"'
      $process = Start-Process -FilePath $sumatra -ArgumentList $arguments -WindowStyle Hidden -PassThru
      if (!$process.WaitForExit(120000)) {
        $process.Kill()
        throw 'PDF print command timed out.'
      }
      if ($process.ExitCode -ne 0) { throw 'PDF engine reported a print error.' }
      $result.p_action = 'submitted'
    } catch {
      Write-Warning $_.Exception.Message
    } finally {
      Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue
    }
  } catch {
    Write-Warning $_.Exception.Message
    Start-Sleep -Seconds 15
  }
}
