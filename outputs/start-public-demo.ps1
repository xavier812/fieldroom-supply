$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 4175
$backend = "http://127.0.0.1:$port"
$runtime = Join-Path $root 'work/cloudflared.exe'
if (!(Test-Path -LiteralPath $runtime)) {
    throw 'Install the official cloudflared Windows binary as work/cloudflared.exe.'
}
if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) {
    throw "Port $port is already in use."
}
$dir = New-Item -ItemType Directory -Path (Join-Path $root ('work/public-demo-' + [guid]::NewGuid()))
$tunnelLog = Join-Path $dir.FullName 'tunnel.log'
$tunnel = Start-Process -FilePath $runtime -ArgumentList @('tunnel','--protocol','http2','--url',$backend,'--no-autoupdate') -WorkingDirectory $dir.FullName -WindowStyle Hidden -RedirectStandardError $tunnelLog -RedirectStandardOutput (Join-Path $dir.FullName 'tunnel.stdout.log') -PassThru
$shop = $null
try {
    $publicUrl = $null
    for ($attempt = 0; $attempt -lt 40 -and !$publicUrl -and !$tunnel.HasExited; $attempt++) {
        $match = Select-String -LiteralPath $tunnelLog -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
        if ($match) { $publicUrl = $match.Matches[0].Value }
        else { Start-Sleep -Milliseconds 500 }
    }
    if (!$publicUrl) { throw "The tunnel did not return a URL. Check $tunnelLog." }
    $env:SHOP_PORT = "$port"
    $env:SHOP_DATA_DIR = $dir.FullName
    $env:SHOP_PUBLIC_URL = $publicUrl
    $shop = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'outputs/shop.mjs' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dir.FullName 'shop.stdout.log') -RedirectStandardError (Join-Path $dir.FullName 'shop.stderr.log') -PassThru
    $ready = $false
    $lastError = ''
    $hostname = ([uri]$publicUrl).Host
    $edgeAddress = $null
    for ($attempt = 0; $attempt -lt 30 -and !$ready -and !$shop.HasExited; $attempt++) {
        try {
            if (!$edgeAddress) {
                $edgeAddress = (Invoke-RestMethod "https://dns.google/resolve?name=$hostname&type=A" -TimeoutSec 4).Answer |
                    Where-Object type -eq 1 | Select-Object -First 1 -ExpandProperty data
            }
            if ($edgeAddress) {
                $health = curl.exe -fsS --max-time 4 --resolve "${hostname}:443:${edgeAddress}" "$publicUrl/api/health" | ConvertFrom-Json
            } else {
                $response = Invoke-WebRequest "$publicUrl/api/health" -TimeoutSec 4 -SkipHttpErrorCheck
                $lastError = "HTTP $($response.StatusCode)"
                $health = $response.Content | ConvertFrom-Json
            }
            $ready = $health.store -eq 'ready' -and $health.ollama -eq 'ready'
        } catch { $lastError = $_.Exception.Message }
        if (!$ready) { Start-Sleep -Seconds 2 }
    }
    if (!$ready) { throw "Public readiness check failed for $publicUrl ($lastError). Check the logs in $($dir.FullName)." }
    $info = [ordered]@{ storefront = $publicUrl; edgeAddress = $edgeAddress; localInbox = "$backend/inbox"; dataDirectory = $dir.FullName; serverPid = $shop.Id; tunnelPid = $tunnel.Id }
    $info | ConvertTo-Json | Set-Content (Join-Path $root 'work/public-demo-current.json')
    $info | ConvertTo-Json
} catch {
    if ($shop -and !$shop.HasExited) { Stop-Process -Id $shop.Id }
    if (!$tunnel.HasExited) { Stop-Process -Id $tunnel.Id }
    throw
}
