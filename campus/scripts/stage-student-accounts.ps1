[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Primary,
  [Parameter(Mandatory)][string]$Enrolled,
  [Parameter(Mandatory)][string]$Draft,
  [string]$Python = 'python'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$private = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'JiangyueCampus/StudentLoginLocal/2026-2027-1'
[void][IO.Directory]::CreateDirectory($private)
$keyPath = Join-Path $private 'roster.dpapi'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if (-not (Test-Path -LiteralPath $keyPath)) {
  if (Test-Path -LiteralPath (Join-Path $private 'admission-local.sqlite')) { throw 'Missing original key' }
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  [byte[]]$secret = New-Object byte[] 32
  try {
    $rng.GetBytes($secret)
    $bytes = [Security.Cryptography.ProtectedData]::Protect($secret,$null,$scope)
    $stream = [IO.File]::Open($keyPath,'CreateNew','Write','None')
    try { $stream.Write($bytes,0,$bytes.Length) } finally { $stream.Dispose() }
  } finally {
    $rng.Dispose()
    [Array]::Clear($secret,0,$secret.Length)
  }
}
$key = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($keyPath),$null,$scope)
try {
  $env:JY_LOCAL_ROSTER_KEY = [BitConverter]::ToString($key).Replace('-','').ToLowerInvariant()
  & $Python (Join-Path $PSScriptRoot 'reconcile_student_exports.py') $Primary $Enrolled $Draft $private
  if ($LASTEXITCODE -ne 0) { throw 'Student intake failed' }
} finally {
  Remove-Item Env:JY_LOCAL_ROSTER_KEY -ErrorAction SilentlyContinue
  [Array]::Clear($key,0,$key.Length)
}
