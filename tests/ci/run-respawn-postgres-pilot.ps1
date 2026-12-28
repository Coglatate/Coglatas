param(
    [Parameter(Mandatory)]
    [string] $PostgresBin
)

$ErrorActionPreference = 'Stop'
$pgBin = (Resolve-Path -LiteralPath $PostgresBin).Path
$pgCtl = Join-Path $pgBin 'pg_ctl.exe'
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$pilotRoot = (New-Item -ItemType Directory -Path (Join-Path $tempRoot ('CoglatasRespawn-' + [guid]::NewGuid()))).FullName
$pgData = Join-Path $pilotRoot 'data'
$passwordFile = Join-Path $pilotRoot 'bootstrap-password'
$previousPassword = $env:COGLATAS_PILOT_POSTGRES_PASSWORD
$previousDotnetTelemetry = $env:DOTNET_CLI_TELEMETRY_OPTOUT
$startupAttempted = $false
try {
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    $env:COGLATAS_PILOT_POSTGRES_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
    [IO.File]::WriteAllText($passwordFile, $env:COGLATAS_PILOT_POSTGRES_PASSWORD + "`n")
    try {
        & (Join-Path $pgBin 'initdb.exe') -D $pgData --username=coglatas_pilot --auth=scram-sha-256 --locale=C --encoding=UTF8 --pwfile=$passwordFile
        if ($LASTEXITCODE -ne 0) { throw 'Disposable PostgreSQL initialization failed.' }
    } finally {
        Remove-Item -LiteralPath $passwordFile
    }

    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $probe.Start()
    $port = $probe.LocalEndpoint.Port
    $probe.Stop()
    $startupAttempted = $true
    & $pgCtl -D $pgData -l (Join-Path $pilotRoot 'postgres.log') -o "-h 127.0.0.1 -p $port" -w start
    if ($LASTEXITCODE -ne 0) { throw 'Disposable PostgreSQL startup failed.' }

    $fixture = Join-Path $PSScriptRoot 'respawn-postgres-pilot.cs'
    dotnet run --file $fixture -- $port $pgData
    if ($LASTEXITCODE -ne 0) { throw 'The reset comparison failed.' }

    $control = dotnet run --file $fixture -- $port $pgData --skip-reset 2>&1
    if ($LASTEXITCODE -eq 0 -or ($control -join "`n") -notmatch 'Answer survived reset') {
        throw 'The omitted-reset control did not produce the expected persistence failure.'
    }
    Write-Output 'The omitted-reset control detected the retained answer.'
} finally {
    $env:COGLATAS_PILOT_POSTGRES_PASSWORD = $previousPassword
    $env:DOTNET_CLI_TELEMETRY_OPTOUT = $previousDotnetTelemetry
    if ($startupAttempted) {
        & $pgCtl -D $pgData status | Out-Null
        if ($LASTEXITCODE -eq 0) {
            & $pgCtl -D $pgData -m fast -w stop
            if ($LASTEXITCODE -ne 0) { throw "Could not stop the disposable cluster at $pgData." }
        } elseif ($LASTEXITCODE -ne 3) {
            throw "Could not verify the disposable cluster stopped at $pgData."
        }
    }
    $resolvedPilotRoot = (Resolve-Path -LiteralPath $pilotRoot).Path
    if ((Split-Path -Parent $resolvedPilotRoot) -eq $tempRoot -and (Split-Path -Leaf $resolvedPilotRoot) -like 'CoglatasRespawn-*') {
        Remove-Item -LiteralPath $resolvedPilotRoot -Recurse
    }
}
