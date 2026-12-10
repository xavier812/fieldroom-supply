$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$port = 4176
$backend = "http://127.0.0.1:$port"
$runtime = (Get-Command ngrok.exe -ErrorAction SilentlyContinue).Source
if (!$runtime) { $runtime = Join-Path $env:APPDATA 'npm/node_modules/ngrok/bin/ngrok.exe' }
if (!(Test-Path -LiteralPath $runtime)) { throw 'Install the official ngrok agent first.' }
& $runtime config check
if ($LASTEXITCODE) { throw 'Connect this PC to your ngrok account before starting the fixed address.' }
if (Get-NetTCPConnection -State Listen -LocalPort $port,4040 -ErrorAction SilentlyContinue) {
    throw "Port $port or ngrok's local API port 4040 is in use."
}

$dir = New-Item -ItemType Directory -Force -Path (Join-Path $root 'work/stable-demo')
$tunnel = Start-Process -FilePath $runtime -ArgumentList @('http',$backend,'--inspect=false','--log=stdout','--log-format=json') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dir.FullName 'ngrok.log') -RedirectStandardError (Join-Path $dir.FullName 'ngrok.stderr.log') -PassThru
$shop = $null
try {
    $publicUrl = $null
    for ($attempt = 0; $attempt -lt 35 -and !$publicUrl -and !$tunnel.HasExited; $attempt++) {
        try {
            $publicUrl = (Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 2).tunnels |
                Where-Object { $_.public_url -like 'https://*' -and $_.config.addr -eq $backend } |
                Select-Object -First 1 -ExpandProperty public_url
        } catch {}
        if (!$publicUrl) { Start-Sleep -Milliseconds 600 }
    }
    if (!$publicUrl) { throw 'ngrok did not return an HTTPS endpoint. Check work/stable-demo/ngrok.log.' }

    $env:SHOP_PORT = "$port"
    $env:SHOP_DATA_DIR = $dir.FullName
    $env:SHOP_PUBLIC_URL = $publicUrl
    $shop = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'outputs/shop.mjs' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput (Join-Path $dir.FullName 'shop.stdout.log') -RedirectStandardError (Join-Path $dir.FullName 'shop.stderr.log') -PassThru
    $ready = $false
    for ($attempt = 0; $attempt -lt 15 -and !$ready -and !$shop.HasExited; $attempt++) {
        try {
            $health = Invoke-RestMethod "$publicUrl/api/health" -Headers @{ 'ngrok-skip-browser-warning' = '1' } -TimeoutSec 4
            $ready = $health.store -eq 'ready' -and $health.ollama -eq 'ready'
        } catch {}
        if (!$ready) { Start-Sleep -Seconds 1 }
    }
    if (!$ready) { throw 'The fixed HTTPS endpoint failed its readiness check.' }
    $info = [ordered]@{ storefront = $publicUrl; localInbox = "$backend/inbox"; dataDirectory = $dir.FullName; serverPid = $shop.Id; tunnelPid = $tunnel.Id }
    $info | ConvertTo-Json | Set-Content (Join-Path $root 'work/stable-demo-current.json')
    $info | ConvertTo-Json
} catch {
    if ($shop -and !$shop.HasExited) { Stop-Process -Id $shop.Id }
    if (!$tunnel.HasExited) { Stop-Process -Id $tunnel.Id }
    throw
}
