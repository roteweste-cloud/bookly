<#
.SYNOPSIS
    Importiert einen Ordner mit kapitelweisen Hörbuch-Audiodateien (.m4a/.mp3/...) und
    optionalen .srt/.vtt-Dateien lokal oder per SSH direkt in Bookly.

.EXAMPLE
    .\scripts\import-audiobook.ps1 -BookTitle "Die stille Werkstatt" -AudioDir "C:\Code\Romane\buecher\die-stille-werkstatt\hoerbuch\band_01\Kapitel" -DryRun
.EXAMPLE
    .\scripts\import-audiobook.ps1 -BookId 12 -AudioDir "C:\Code\Romane\buecher\die-stille-werkstatt\hoerbuch\band_01\Kapitel"
.EXAMPLE
    .\scripts\import-audiobook.ps1 -Local -BookId 1 -AudioDir "C:\Code\Romane\buecher\die-stille-werkstatt\hoerbuch\band_01\Kapitel"
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$AudioDir,

    [int]$BookId = 0,
    [string]$BookTitle = "",

    [switch]$Local,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $AudioDir -PathType Container)) {
    throw "Audio-Ordner nicht gefunden: $AudioDir"
}

if ($BookId -le 0 -and [string]::IsNullOrWhiteSpace($BookTitle)) {
    throw "Bitte entweder -BookId oder -BookTitle angeben."
}

$audioExts = @(".m4a", ".mp3", ".ogg", ".opus", ".wav", ".aac", ".webm", ".srt", ".vtt")
$files = Get-ChildItem -LiteralPath $AudioDir -File | Where-Object {
    $audioExts -contains $_.Extension.ToLowerInvariant()
}

if ($files.Count -eq 0) {
    throw "Keine unterstützten Audio- oder SRT-Dateien in: $AudioDir"
}

Write-Host "Gefundene Dateien: $($files.Count) in $AudioDir" -ForegroundColor Cyan

$bookIdB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$BookId))
$bookTitleB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($BookTitle))
$dryFlag = if ($DryRun) { "1" } else { "0" }

function Build-ImportPhp([string]$TargetDirExpr) {
    return @"
<?php
require 'app/Bootstrap.php';
Bookly\Bootstrap::init(getcwd(), false);

`$bookId = (int)base64_decode('$bookIdB64');
`$bookTitle = trim((string)base64_decode('$bookTitleB64'));
`$dryRun = '$dryFlag' === '1';
`$dir = $TargetDirExpr;

`$pdo = Bookly\Database::pdo();
if (`$bookId <= 0 && `$bookTitle !== '') {
    `$stmt = `$pdo->prepare('SELECT id, title FROM books WHERE LOWER(title) LIKE LOWER(?) ORDER BY id DESC LIMIT 5');
    `$stmt->execute(['%' . `$bookTitle . '%']);
    `$matches = `$stmt->fetchAll();
    if (count(`$matches) === 0) {
        fwrite(STDERR, "Kein Buch passend zu '`$bookTitle' gefunden.\n");
        exit(2);
    }
    if (count(`$matches) > 1) {
        fwrite(STDERR, "Mehrere Bücher gefunden – bitte genaue -BookId angeben:\n");
        foreach (`$matches as `$m) {
            fwrite(STDERR, "  ID {`$m['id']}: {`$m['title']}\n");
        }
        exit(3);
    }
    `$bookId = (int)`$matches[0]['id'];
}

`$res = Bookly\Services\AudiobookService::importDirectory(`$bookId, `$dir, `$dryRun);
echo json_encode(`$res, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT) . PHP_EOL;
"@
}

if ($Local) {
    $root = Split-Path -Parent $PSScriptRoot
    $dirB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Resolve-Path -LiteralPath $AudioDir).Path))
    $php = Build-ImportPhp "base64_decode('$dirB64')"
    Push-Location $root
    try {
        $php | php
    } finally {
        Pop-Location
    }
    exit 0
}

# Remote-Import per SSH (Konfiguration aus scripts/zugang.txt)
$cfgFile = Join-Path $PSScriptRoot "zugang.txt"
if (-not (Test-Path -LiteralPath $cfgFile)) {
    throw "Konfigurationsdatei fehlt: $cfgFile"
}

function Get-CfgVal([string]$Key) {
    $line = Get-Content -LiteralPath $cfgFile | Where-Object { $_ -match "^(?i)$Key\s*:" } | Select-Object -First 1
    if (-not $line) { return "" }
    return ($line -replace "^[^:]+:\s*", "").Trim()
}

$hostName = Get-CfgVal "SSH-Host"
$userName = Get-CfgVal "SSH-Benutzer"
$dest = Get-CfgVal "Zielordner"
$port = Get-CfgVal "SSH-Port"; if (-not $port) { $port = "22" }
$key = Get-CfgVal "SSH-Key"; if (-not $key) { $key = Join-Path $env:USERPROFILE ".ssh\toobo_deploy" }
$key = $key -replace "^~", $env:USERPROFILE

$sshOpts = @("-p", $port, "-i", $key, "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "BatchMode=yes")
$scpOpts = @("-P", $port, "-i", $key, "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=accept-new", "-q")

$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$remoteTmp = "$dest/storage/tmp/audiobook_import_$stamp"

Write-Host "Erstelle temporären Ordner auf Server: $remoteTmp" -ForegroundColor Cyan
& ssh @sshOpts "${userName}@${hostName}" "mkdir -p '$remoteTmp'"

try {
    $i = 0
    foreach ($f in $files) {
        $i++
        Write-Host ("  [{0}/{1}] Übertrage {2}..." -f $i, $files.Count, $f.Name)
        & scp @scpOpts $f.FullName "${userName}@${hostName}:${remoteTmp}/"
    }

    Write-Host "Starte Bookly-Import auf dem Server..." -ForegroundColor Cyan
    $remoteTmpB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remoteTmp))
    $php = Build-ImportPhp "base64_decode('$remoteTmpB64')"
    $php | & ssh @sshOpts "${userName}@${hostName}" "cd '$dest' && php"
} finally {
    Write-Host "Räume temporären Ordner auf dem Server auf..." -ForegroundColor DarkGray
    & ssh @sshOpts "${userName}@${hostName}" "rm -rf '$remoteTmp'"
}
