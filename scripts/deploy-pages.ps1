$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw "Build falhou." }

if (-not (Test-Path "dist/index.html")) { throw "dist/index.html nao encontrado." }

$tmp = Join-Path $env:TEMP ("gd10-stick-manager-pages-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null

Copy-Item -Recurse -Force "dist/*" $tmp
New-Item -ItemType File -Force -Path (Join-Path $tmp ".nojekyll") | Out-Null

Push-Location $tmp
try {
  git init
  git checkout -b gh-pages
  git config user.email "wescleyas@users.noreply.github.com"
  git config user.name "wescleyas"
  git add -A
  git commit -m "Deploy GD10 Card Manager"
  git remote add origin "https://github.com/wescleyas/gd10-stick-manager.git"
  git push -f origin gh-pages
} finally {
  Pop-Location
  Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
}
