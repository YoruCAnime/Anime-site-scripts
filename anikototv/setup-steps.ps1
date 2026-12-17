# The work behind "SETUP - double-click me.bat". Installs only what is missing,
# so running it again is safe (and fixes most problems).
param([string]$StartupDir = [Environment]::GetFolderPath('Startup'))

$here = $PSScriptRoot
$port = if ($env:ACAP_PORT) { $env:ACAP_PORT } else { '8767' }

function Step($t) { Write-Host ''; Write-Host $t -ForegroundColor Cyan }
function Good($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Note($t) { Write-Host "   $t" -ForegroundColor Yellow }
function Stop-Setup($t) {
    Write-Host ''
    Write-Host "Setup could not finish: $t" -ForegroundColor Red
    exit 1
}

# Programs installed a moment ago are on PATH in the registry, not yet here.
function Update-Path {
    $env:Path = (@([Environment]::GetEnvironmentVariable('Path', 'Machine'),
                   [Environment]::GetEnvironmentVariable('Path', 'User'), $env:Path) -join ';')
}

function Install-WithWinget($id, $more) {
    if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { return }
    $opts = @('install', '--exact', '--id', $id, '--source', 'winget', '--silent',
              '--accept-package-agreements', '--accept-source-agreements') + $more
    Start-Process winget.exe -ArgumentList $opts -NoNewWindow -Wait      # keeps its progress bar
    Update-Path
}

# Every real Python folder on this PC (not the Microsoft Store stand-in, and
# not ones that were removed but are still listed).
function Get-Pythons {
    $dirs = @()
    foreach ($root in 'HKCU:\Software\Python\PythonCore', 'HKLM:\Software\Python\PythonCore') {
        foreach ($k in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {
            $dirs += (Get-ItemProperty "$($k.PSPath)\InstallPath" -ErrorAction SilentlyContinue).'(default)'
        }
    }
    foreach ($c in @(Get-Command python.exe -All -ErrorAction SilentlyContinue)) { $dirs += Split-Path $c.Source }
    $dirs | Where-Object { $_ -and $_ -notlike '*\WindowsApps*' } | ForEach-Object { $_.TrimEnd('\') } |
        Select-Object -Unique |
        Where-Object { (Test-Path "$_\python.exe") -and (Test-Path "$_\pythonw.exe") }
}

# True when this Python can run the helper.
function Test-Python($dir) {
    & "$dir\python.exe" -c "import sys, importlib.util as u; sys.exit(0 if sys.version_info >= (3, 9) and u.find_spec('PIL') and u.find_spec('numpy') else 1)"
    $LASTEXITCODE -eq 0
}

function Find-Python {
    $all = @(Get-Pythons)
    foreach ($d in $all) { if (Test-Python $d) { return $d } }
    foreach ($d in $all) {
        & "$d\python.exe" -m pip install --quiet --disable-pip-version-check --only-binary=:all: pillow numpy | Out-Host
        if (Test-Python $d) { return $d }
    }
}

function Find-Ffmpeg {
    $c = @("$here\ffmpeg.exe") + @(Get-Command ffmpeg.exe -All -ErrorAction SilentlyContinue | ForEach-Object Source)
    $c += "$env:LOCALAPPDATA\Microsoft\WinGet\Links\ffmpeg.exe"
    foreach ($p in $c) {
        if (-not (Test-Path $p)) { continue }
        $out = cmd /c "`"$p`" -hide_banner -version 2>nul"
        if ($LASTEXITCODE -eq 0 -and "$out" -like 'ffmpeg version*') { return $p }
    }
}

# The helper answers every stranger with "403", which is enough to know it's up.
function Test-Helper {
    try { Invoke-WebRequest "http://127.0.0.1:$port/ping" -UseBasicParsing -TimeoutSec 3 | Out-Null; return $true }
    catch { return ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 403) }
}

Write-Host ''
Write-Host '  ANIME CAPTURE SETUP' -ForegroundColor Cyan
Write-Host ''
Write-Host '  This will:'
Write-Host '   1. install Python and ffmpeg, if you do not have them (free, from winget)'
Write-Host '   2. start the small helper that saves your screenshots and videos'
Write-Host '   3. make the helper start with Windows'
Write-Host ''
Write-Host '  Keep this folder where it is afterwards:'
Write-Host "   $here"
Write-Host '  (If you move it later, run this setup again.)'
Write-Host ''
Read-Host '  Press Enter to start, or close this window to cancel' | Out-Null

Step '1 of 4   Python'
$py = Find-Python
if (-not $py) {
    Note 'Installing Python. This can take a few minutes; say Yes if Windows asks.'
    Install-WithWinget 'Python.Python.3.13' @('--scope', 'user')
    $py = Find-Python
}
if (-not $py) {
    Stop-Setup "Python did not install.`n   Get it from https://www.python.org/downloads/ (tick `"Add python.exe to PATH`"), then run this setup again."
}
Good $py

Step '2 of 4   ffmpeg (finishes your videos)'
$ff = Find-Ffmpeg
if (-not $ff) {
    Note 'Installing ffmpeg. This can take a few minutes.'
    Install-WithWinget 'Gyan.FFmpeg' @()
    $ff = Find-Ffmpeg
}
if ($ff) { Good $ff }
else { Note 'ffmpeg did not install. Screenshots work; videos may not skip around properly. Run this setup again to retry.' }

Step '3 of 4   Start the helper'
if (Test-Helper) { Good 'already running' }
else {
    Start-Process -FilePath "$py\pythonw.exe" -ArgumentList "`"$here\helper.py`"" -WorkingDirectory $here
    for ($i = 0; $i -lt 40 -and -not (Test-Helper); $i++) { Start-Sleep -Milliseconds 500 }
    if (-not (Test-Helper)) {
        $log = "$env:LOCALAPPDATA\AnimeCapture\helper.log"
        if (Test-Path $log) { Get-Content $log -Tail 3 -Encoding UTF8 | ForEach-Object { Note $_ } }
        Stop-Setup 'the helper did not start. Restart the PC and run this setup again.'
    }
    Good 'running (hidden, no window)'
}

Step '4 of 4   Start it with Windows'
try {
    $lnk = Join-Path $StartupDir 'Anime Capture helper.lnk'
    $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
    $s.TargetPath = "$py\pythonw.exe"
    $s.Arguments = "`"$here\helper.py`""
    $s.WorkingDirectory = $here
    $s.Description = 'Saves the screenshots and videos of the Anime Capture script'
    $s.Save()
    Good 'done'
}
catch { Note "Could not add it ($($_.Exception.Message)). After a restart, double-click start-helper.vbs instead." }

$folder = ''
try { $folder = (Get-Content "$here\settings.json" -Raw -Encoding UTF8 | ConvertFrom-Json).save_folder } catch { }
Write-Host ''
Write-Host '  ALL DONE' -ForegroundColor Green
Write-Host ''
Write-Host '  Open an episode, press play, then:   ]  screenshot    =  record    -  stop'
if ($folder) { Write-Host "  They are saved in:   $folder" }
Write-Host ''
exit 0
