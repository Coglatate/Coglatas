param([string]$Python = "python")
$ErrorActionPreference = 'Stop'
if (-not $env:POSTGRES_TEST_CONNECTION_STRING) { throw 'Supply an isolated PostgreSQL connection' }
$env:IAM_RUN = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))).FullName
Write-Output "Reports in $env:IAM_RUN"
Push-Location "$PSScriptRoot/../.."
try {
    & $Python experiments/iam/compare.py --export | Set-Content -Encoding ascii "$env:IAM_RUN/inputs.json"
    if ($LASTEXITCODE) { throw 'Export failed' }
    dotnet test tests/Coglatas.Tests "-p:CustomAfterMicrosoftCommonTargets=$PSScriptRoot/Probe.targets" --filter FullyQualifiedName~IamComparison
    if ($LASTEXITCODE) { throw 'Probe failed' }
    foreach ($candidate in 'direct','framework','bridge','typed') {
        & $Python experiments/iam/compare.py --check "$env:IAM_RUN/$candidate.json"
        if ($LASTEXITCODE) { throw "Mismatch for $candidate" }
    }
    & $Python -B experiments/iam/semantics.py $env:IAM_RUN
    if ($LASTEXITCODE) { throw 'Semantic mismatch' }
} finally {
    Pop-Location
}
