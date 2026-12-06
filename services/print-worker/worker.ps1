param(
  [switch]$Configure,
  [switch]$Check,
  [string]$Printer = 'Canon MF463dw (Mang LAN)'
)

$ErrorActionPreference = 'Stop'
$stateDir = Join-Path $env:LOCALAPPDATA 'MindUp\PrintWorker'
$null = New-Item -ItemType Directory -Force $stateDir
$credentialFile = Join-Path $stateDir 'session.xml'
$archive = Join-Path $stateDir 'Documents'
$null = New-Item -ItemType Directory -Force $archive
$office = Join-Path $env:ProgramFiles 'LibreOffice\program\soffice.com'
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
  [pscustomobject]@{ Printer = $Printer; PdfEngine = $sumatra; WordConverter = (Test-Path $office); Configured = (Test-Path $credentialFile); Archive = $archive }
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
    $legacyPath = Join-Path $stateDir "$id.pdf"
    $path = $legacyPath
    $result = @{ p_id = "$id"; p_action = 'review' }
    try {
      $null = Get-Printer -Name $Printer
      if ($job.copies -notin 1..100 -or ($job.pages -and $job.pages -notmatch '^ *[1-9][0-9]*( *- *[1-9][0-9]*)?( *, *[1-9][0-9]*( *- *[1-9][0-9]*)?)* *$')) {
        throw 'Invalid print settings.'
      }
      if ($job.document_format -in @('pdf','doc','docx')) {
        $format = $job.document_format
        $name = "$id.$format"
        $original = Join-Path $archive $name
        $partial = "$original.partial"
        try {
          Invoke-WebRequest -UseBasicParsing -Uri "$project/storage/v1/object/authenticated/mindup-print-transit/$name" `
            -Headers $headers -OutFile $partial -TimeoutSec 120
          if ((Get-Item -LiteralPath $partial).Length -ne $job.document_bytes) {
            throw 'Downloaded file size does not match.'
          }
          $stream = [IO.File]::Open($partial, 'Open', 'ReadWrite', 'None')
          try {
            $header = New-Object byte[] 8
            $count = $stream.Read($header, 0, $header.Length)
            $hex = [BitConverter]::ToString($header, 0, $count)
            $signature = @{ pdf = '25-50-44-46-2D'; doc = 'D0-CF-11-E0-A1-B1-1A-E1'; docx = '50-4B-03-04' }[$format]
            if (!$hex.StartsWith($signature)) { throw 'File header does not match the declared format.' }
            $stream.Flush($true)
          } finally { $stream.Dispose() }
          Move-Item -LiteralPath $partial -Destination $original
        } finally {
          Remove-Item -LiteralPath $partial -ErrorAction SilentlyContinue
        }
        for ($attempt = 1; $attempt -le 3; $attempt++) {
          try {
            $removed = Invoke-RestMethod -Method Delete -Uri "$project/storage/v1/object/mindup-print-transit" `
              -Headers $headers -ContentType 'application/json' `
              -Body (ConvertTo-Json -Compress @{ prefixes = @($name) }) -TimeoutSec 30
            if (!($removed | Where-Object { $_.name -eq $name })) {
              throw 'Cloud copy deletion was not confirmed.'
            }
            break
          } catch {
            if ($attempt -eq 3) { throw }
            Start-Sleep -Seconds 2
          }
        }
        $path = $original
        if ($format -ne 'pdf') {
          if (!(Test-Path -LiteralPath $office)) { throw 'LibreOffice is missing.' }
          $profileDir = Join-Path $stateDir 'LibreOfficeProfile'
          $profileUser = Join-Path $profileDir 'user'
          $null = New-Item -ItemType Directory -Force $profileUser
          $macroSettings = '<?xml version="1.0" encoding="UTF-8"?><oor:items xmlns:oor="http://openoffice.org/2001/registry"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item></oor:items>'
          Set-Content -LiteralPath (Join-Path $profileUser 'registrymodifications.xcu') -Value $macroSettings -Encoding UTF8
          $profile = ([Uri]$profileDir).AbsoluteUri
          $conversion = '"-env:UserInstallation=' + $profile + '" --headless --convert-to pdf:writer_pdf_Export --outdir "' + $archive + '" "' + $original + '"'
          $converter = Start-Process -FilePath $office -ArgumentList $conversion -WindowStyle Hidden -PassThru
          if (!$converter.WaitForExit(120000)) {
            $converter.Kill()
            throw 'Word conversion timed out.'
          }
          $path = Join-Path $archive "$id.pdf"
          if ($converter.ExitCode -ne 0 -or !(Test-Path -LiteralPath $path)) { throw 'Word conversion failed.' }
        }
      } else {
        Invoke-WebRequest -UseBasicParsing -Uri "$project/storage/v1/object/authenticated/mindup-print-pdfs/$id.pdf" `
          -Headers $headers -OutFile $path -TimeoutSec 60
      }
      $sides = if ($job.duplex) { 'duplexlong' } else { 'simplex' }
      # Let the Canon LAN queue choose its configured paper and tray, as in manual printing.
      $settings = @('fit', 'monochrome', $sides, "$($job.copies)x")
      if ($job.pages) { $settings += ($job.pages -replace ' ', '') }
      $arguments = '-silent -print-to "' + $Printer + '" -print-settings "' + ($settings -join ',') + '" "' + $path + '"'
      $process = Start-Process -FilePath $sumatra -ArgumentList $arguments -WindowStyle Hidden -PassThru
      if (!$process.WaitForExit(600000)) {
        $process.Kill()
        throw 'PDF print command timed out.'
      }
      if ($process.ExitCode -ne 0) { throw 'PDF engine reported a print error.' }
      $result.p_action = 'submitted'
    } catch {
      Write-Warning $_.Exception.Message
    } finally {
      Remove-Item -LiteralPath $legacyPath -ErrorAction SilentlyContinue
    }
  } catch {
    Write-Warning $_.Exception.Message
    Start-Sleep -Seconds 15
  }
}
