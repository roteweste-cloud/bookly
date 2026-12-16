<#
.SYNOPSIS
    Synchronisiert alle Benutzer-Geschmacks-Markdown-Dateien (.md) vom Bookly-Server
    in deinen lokalen Romane-Ordner.
.EXAMPLE
    .\scripts\sync-taste-profiles.ps1 -TargetDir "C:\Pfad\zu\Romane"
#>
param(
    [string]$TargetDir = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$CfgFile = Join-Path $Root "scripts\zugang.txt"

if (-not (Test-Path $CfgFile)) {
    Write-Error "Konfigurationsdatei fehlt: $CfgFile"
    exit 2
}

function Get-CfgVal([string]$Key) {
    $line = Get-Content $CfgFile | Where-Object { $_ -match "^(?i)$Key\s*:" } | Select-Object -First 1
    if (-not $line) { return "" }
    return ($line -replace "^[^:]+:\s*", "").Trim()
}

$HostName = Get-CfgVal "SSH-Host"
$UserName = Get-CfgVal "SSH-Benutzer"
$Dest = Get-CfgVal "Zielordner"
$Port = Get-CfgVal "SSH-Port"; if (-not $Port) { $Port = "22" }
$Key = Get-CfgVal "SSH-Key"; if (-not $Key) { $Key = Join-Path $env:USERPROFILE ".ssh\toobo_deploy" }
$Key = $Key -replace "^~", $env:USERPROFILE

if (-not $TargetDir) {
    $TargetDir = Get-CfgVal "Romane-Ordner"
}
if (-not $TargetDir) {
    Write-Error "Bitte Zielordner angeben (-TargetDir 'C:\...\Romane') oder 'Romane-Ordner: ...' in scripts\zugang.txt eintragen."
    exit 2
}

if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

$RemoteGlob = "${UserName}@${HostName}:${Dest}/storage/taste-profiles/*.md"
Write-Host "Synchronisiere Geschmacksprofile von $RemoteGlob nach $TargetDir ..."
scp -P $Port -i $Key -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new $RemoteGlob "$TargetDir\"
Write-Host "Fertig! Aktuelle .md-Dateien im Romane-Ordner:"
Get-ChildItem -Path $TargetDir -Filter "*-lesegeschmack.md" | Select-Object Name, LastWriteTime | Format-Table -AutoSize
