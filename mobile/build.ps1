# Builds the MPlay3r Android app.
#   .\build.ps1            signed release APK (needs android\keystore.properties)
#   .\build.ps1 -Debug     debug APK
#   .\build.ps1 -NoWeb     skip rebuilding the UI
param([switch]$Debug, [switch]$NoWeb)
# Exit codes are checked by hand: Windows PowerShell treats a tool's progress
# output on stderr as an error under 'Stop'.
$ErrorActionPreference = 'Continue'
$here = $PSScriptRoot

if (-not $env:JAVA_HOME) { $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr' }
if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
# Java's internal sockets fail in a temp folder whose path has a space (as in
# "C:\Users\Salix Lonsbury"); give it one without.
$sock = "$env:PUBLIC\mplay3r-jsock"
New-Item -ItemType Directory -Force $sock | Out-Null
$env:JAVA_TOOL_OPTIONS = "-Djdk.net.unixdomain.tmpdir=$sock"

if (-not $NoWeb) {
  npm --prefix "$here\..\app" run build:mobile
  if ($LASTEXITCODE) { throw 'UI build failed' }
}
Push-Location $here
npx cap sync android
if ($LASTEXITCODE) { Pop-Location; throw 'cap sync failed' }
Pop-Location

Push-Location "$here\android"
$task = if ($Debug) { 'assembleDebug' } else { 'assembleRelease' }
.\gradlew.bat $task --console=plain
$code = $LASTEXITCODE
Pop-Location
if ($code) { throw "gradle $task failed" }

$kind = if ($Debug) { 'debug' } else { 'release' }
$apk = Get-ChildItem "$here\android\app\build\outputs\apk\$kind\*.apk" | Select-Object -First 1
$version = (Get-Content "$here\package.json" | ConvertFrom-Json).version
$out = "$here\dist\MPlay3r-$version-$kind.apk"
New-Item -ItemType Directory -Force "$here\dist" | Out-Null
Copy-Item $apk.FullName $out -Force
Write-Host "APK: $out"
