$ErrorActionPreference = 'Stop'
$env:npm_config_cache = "D:\opencode-npm-cache"
$env:NPM_CONFIG_CACHE = "D:\opencode-npm-cache"
$env:TEMP = "D:\opencode-temp"
$env:TMP = "D:\opencode-temp"

$repo = Split-Path -Parent $PSScriptRoot
$base = "http://127.0.0.1:8080"
$script:Failures = 0
$script:HarnessFailed = $false
$pin = if ($env:E2E_PIN) { $env:E2E_PIN } else { "123456" }
$wranglerVersion = if ($env:WRANGLER_VERSION) { $env:WRANGLER_VERSION } else { "4.173.1" }
Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { try { taskkill /T /F /PID $_.OwningProcess 2>$null | Out-Null } catch {} }
Get-CimInstance Win32_Process -Filter "name='node.exe'" |
  Where-Object { $_.CommandLine -match 'wrangler|miniflare' } |
  ForEach-Object { try { taskkill /F /PID $_.ProcessId 2>$null | Out-Null } catch {} }
Start-Sleep -Seconds 2
if (Test-Path -LiteralPath "$repo\.wrangler\state") { Remove-Item -LiteralPath "$repo\.wrangler\state" -Recurse -Force }

function Check([string]$name, [bool]$condition) {
  if ($condition) { "PASS $name" } else { "FAIL $name"; $script:Failures++ }
}
function Status([string]$path, [string]$cookieFile = "") {
  if ($cookieFile) {
    return (curl.exe -s -b $cookieFile -o NUL -w "%{http_code}" "$base$path")
  }
  return (curl.exe -s -o NUL -w "%{http_code}" "$base$path")
}
function Header([string]$path, [string]$header, [string]$cookieFile = "") {
  if ($cookieFile) {
    return (curl.exe -s -b $cookieFile -D - -o NUL "$base$path" | Select-String -Pattern "$header" | Select-Object -First 1).Line
  }
  return (curl.exe -s -D - -o NUL "$base$path" | Select-String -Pattern "$header" | Select-Object -First 1).Line
}

function Start-Gateway {
  $p = Start-Process -FilePath "npx.cmd" -ArgumentList "-y", "wrangler@$wranglerVersion", "dev", "--port", "8080", "--local" -WorkingDirectory $repo -PassThru -WindowStyle Hidden -RedirectStandardOutput "$env:TEMP\gateway-dev.out.log" -RedirectStandardError "$env:TEMP\gateway-dev.err.log"
  $deadline = (Get-Date).AddSeconds(90)
  $ready = $false
  while (-not $ready -and (Get-Date) -lt $deadline) {
    try {
      $probe = Invoke-WebRequest -Uri "$base/login" -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
      if ($probe.StatusCode -eq 200) { $ready = $true }
    } catch {}
    if (-not $ready) { Start-Sleep -Seconds 2 }
  }
  if (-not $ready) {
    try { taskkill /T /F /PID $p.Id 2>$null | Out-Null } catch {}
    "wrangler stderr tail:"
    Get-Content "$env:TEMP\gateway-dev.err.log" -ErrorAction SilentlyContinue | Select-Object -Last 20
    throw "wrangler dev did not become ready within 90s"
  }
  return $p
}
function Stop-Gateway($gatewayProc) {
  if ($gatewayProc -and -not $gatewayProc.HasExited) { try { taskkill /T /F /PID $gatewayProc.Id 2>$null | Out-Null } catch {} }
  Start-Sleep -Seconds 2
}

$proc = $null
try {
  $proc = Start-Gateway
  # 1. unauthenticated gate
  Check "unauth root is 401" ((Status "/") -eq "401")
  Check "unauth root no-store" ((Header "/" "Cache-Control") -match "private, no-store")
  Check "unauth api is 401" ((Status "/api/state") -eq "401")
  Check "unauth private project is 401" ((Status "/p/svg-composer") -eq "401")
  Check "login page is 200" ((Status "/login") -eq "200")

  # 2. sign in
  $session = $null
  Invoke-WebRequest -Uri "$base/login" -UseBasicParsing -SessionVariable session -TimeoutSec 15 | Out-Null
  $bad = Invoke-WebRequest -Uri "$base/login" -Method POST -Body @{ pin = "0000" } -WebSession $session -UseBasicParsing -TimeoutSec 15
  $badPage = Invoke-WebRequest -Uri $bad.BaseResponse.ResponseUri.AbsoluteUri -WebSession $session -UseBasicParsing -TimeoutSec 15
  Check "bad pin shows visible error" ($badPage.Content -match 'role="alert"')
  Invoke-WebRequest -Uri "$base/login" -Method POST -Body @{ pin = $pin } -WebSession $session -UseBasicParsing -TimeoutSec 15 | Out-Null

  $index = Invoke-WebRequest -Uri "$base/" -WebSession $session -UseBasicParsing -TimeoutSec 15
  Check "gateway loads after login" ($index.StatusCode -eq 200 -and $index.Content -match '/app.js')
  $app = Invoke-WebRequest -Uri "$base/app.js" -WebSession $session -UseBasicParsing -TimeoutSec 15
  Check "app.js loads" ($app.StatusCode -eq 200 -and $app.Content -match 'card-link' -and $app.Content -match 'random-icon')
  $css = Invoke-WebRequest -Uri "$base/styles.css" -WebSession $session -UseBasicParsing -TimeoutSec 15
  Check "styles.css loads" ($css.StatusCode -eq 200 -and $css.Content -match '--accent:\s*#06b6d4')

  # 3. config API
  $config = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  Check "seed has 4 projects" ($config.projects.Count -eq 4)
  Check "seed has 1 group" ($config.groups.Count -eq 1)
  Check "slugs unique" ((@($config.projects.slug | Sort-Object -Unique)).Count -eq 4)

  $newGroup = [ordered]@{ id = "g-test"; name = "Test Group"; order = 2 }
  $config.groups += $newGroup
  $config.projects += [ordered]@{
    id = "p-test"; groupId = "g-test"; name = "Example"; slug = "example-link"
    icon = [ordered]@{ mode = "iconify"; id = "mdi:link"; svgUrl = "https://api.iconify.design/mdi/link.svg"; license = "Apache-2.0" }
    kind = "external"; assetPath = $null; entry = $null; public = $false
    url = "https://example.com"; linkLabel = $null
  }
  $saved = Invoke-RestMethod -Uri "$base/api/config" -Method POST -Body ($config | ConvertTo-Json -Depth 12 -Compress) -ContentType "application/json" -WebSession $session -TimeoutSec 15
  Check "config save ok" ($saved.ok -eq $true)
  $reread = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  Check "saved group persisted" (@($reread.groups | Where-Object id -eq "g-test").Count -eq 1)
  Check "external project persisted" (@($reread.projects | Where-Object slug -eq "example-link").Count -eq 1)

  # 4. random icon
  $icon = Invoke-RestMethod -Uri "$base/api/random-icon" -Method POST -WebSession $session -TimeoutSec 30
  Check "random icon returns real svg (not fallback)" ([bool]$icon.svgText -and $icon.svgText.StartsWith("<svg") -and $icon.id -ne "fallback:plus")
  Check "random icon has license" (-not [string]::IsNullOrWhiteSpace($icon.license))

  # 5. hosted project serving
  $entry = Invoke-WebRequest -Uri "$base/p/svg-composer" -WebSession $session -UseBasicParsing -TimeoutSec 20
  Check "directory entry loads" ($entry.StatusCode -eq 200 -and $entry.Content -match "Glyph Studio")
  Check "base tag injected" ($entry.Content -match '<base href="/p/svg-composer/">')
  $projCss = Invoke-WebRequest -Uri "$base/p/svg-composer/css/styles.css" -WebSession $session -UseBasicParsing -TimeoutSec 20
  Check "project css loads" ($projCss.StatusCode -eq 200 -and $projCss.Content.Length -gt 1000)
  $projJs = Invoke-WebRequest -Uri "$base/p/svg-composer/js/vendor/jszip.js" -WebSession $session -UseBasicParsing -TimeoutSec 20
  Check "project js loads" ($projJs.StatusCode -eq 200 -and $projJs.Content.Length -gt 1000)
  $wasmResp = Invoke-WebRequest -Uri "$base/p/svg-composer/js/vendor/harfbuzz/harfbuzz.wasm" -WebSession $session -UseBasicParsing -TimeoutSec 20
  Check "wasm authed 200 with wasm content type" ($wasmResp.StatusCode -eq 200 -and $wasmResp.Headers['Content-Type'] -like '*wasm*')
  $single = Invoke-WebRequest -Uri "$base/p/boxy-svg-editor" -WebSession $session -UseBasicParsing -TimeoutSec 20
  Check "direct html file loads" ($single.StatusCode -eq 200 -and $single.Content.Length -gt 1000)
  Check "direct file has no base tag" ($single.Content -notmatch '<base href=')

  # 6. public toggle
  $reread.projects[0].public = $true
  Invoke-RestMethod -Uri "$base/api/config" -Method POST -Body ($reread | ConvertTo-Json -Depth 12 -Compress) -ContentType "application/json" -WebSession $session -TimeoutSec 15 | Out-Null
  Check "public project loads without session" ((Status "/p/svg-composer") -eq "200")
  Check "public project asset cacheable" ((Header "/p/svg-composer/css/styles.css" "Cache-Control") -match "public")
  Check "gateway still gated" ((Status "/") -eq "401")
  Check "private sibling still gated" ((Status "/p/boxy-svg-editor") -eq "401")

  # 8. regression cases (audit waves 1-4; curl + cookie jar for status-level checks)
  function Restore-State {
    $cur = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
    Invoke-RestMethod -Uri "$base/api/config" -Method POST -Body ($cur | ConvertTo-Json -Depth 12 -Compress) -ContentType "application/json" -WebSession $session -TimeoutSec 15 | Out-Null
  }
  function JarPostStatus([string]$path, [string]$ct, [string]$dataFile) {
    return (curl.exe -s -b $jar -o NUL -w "%{http_code}" -X POST -H "Content-Type: $ct" --data-binary "@$dataFile" "$base$path")
  }
  $jar = Join-Path $env:TEMP "gateway-e2e-cookies.txt"
  Remove-Item $jar -Force -ErrorAction SilentlyContinue
  curl.exe -s -c $jar -b $jar -o NUL -X POST --data "pin=$pin" "$base/login" | Out-Null
  $bodyFile = Join-Path $env:TEMP "gateway-e2e-body.json"

  Check "F-14 security headers on /login" (((Header "/login" "X-Frame-Options") -match "DENY") -and ((Header "/login" "Content-Security-Policy") -match "frame-ancestors"))
  Check "F-14 security headers on / (gate page)" ((Header "/" "X-Frame-Options") -match "DENY")
  Check "F-14 CSP on /p login page" ((Header "/p/boxy-svg-editor" "Content-Security-Policy") -match "frame-ancestors")
  Check "F-02 slug oracle indistinguishable unauth" (((Status "/p/boxy-svg-editor") -eq "401") -and ((Status "/p/no-such-slug-e2e") -eq "401"))
  Check "F-04 wrong method POST /api/state -> 405" ((curl.exe -s -b $jar -o NUL -w "%{http_code}" -X POST "$base/api/state") -eq "405")
  Check "F-04 GET /logout -> 405" ((curl.exe -s -b $jar -o NUL -w "%{http_code}" "$base/logout") -eq "405")
  Check "F-04 unauth OPTIONS /api/config -> 401" ((curl.exe -s -o NUL -w "%{http_code}" -X OPTIONS "$base/api/config") -eq "401")

  $jarJson = Join-Path $env:TEMP "gateway-e2e-cookies-json.txt"
  Remove-Item $jarJson -Force -ErrorAction SilentlyContinue
  $bodyFile2 = Join-Path $env:TEMP "gateway-e2e-login.json"
  @{ pin = $pin } | ConvertTo-Json -Compress | Set-Content -LiteralPath $bodyFile2 -NoNewline
  Check "JSON login ok -> 200" ((curl.exe -s -c $jarJson -b $jarJson -o NUL -w "%{http_code}" -X POST -H "Content-Type: application/json" --data-binary "@$bodyFile2" "$base/login") -eq "200")
  @{ pin = "0000" } | ConvertTo-Json -Compress | Set-Content -LiteralPath $bodyFile2 -NoNewline
  Check "JSON bad pin -> 401" ((curl.exe -s -o NUL -w "%{http_code}" -X POST -H "Content-Type: application/json" --data-binary "@$bodyFile2" "$base/login") -eq "401")

  $stateNow = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  ($stateNow | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $bodyFile -NoNewline
  Check "F-11 text/plain config POST -> 415" ((JarPostStatus "/api/config" "text/plain" $bodyFile) -eq "415")

  $evil = $stateNow | ConvertTo-Json -Depth 12 | ConvertFrom-Json
  $evil.projects[0].entry = "../index.html"
  ($evil | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $bodyFile -NoNewline
  Check "F-01 traversal entry POST -> 400" ((JarPostStatus "/api/config" "application/json" $bodyFile) -eq "400")
  Check "F-01 %2f subpath contained -> 404" ((curl.exe --path-as-is -s -b $jar -o NUL -w "%{http_code}" "$base/p/svg-composer/..%2fboxy-svg-editor") -eq "404")

  '{"groups":[{"id":"g1","name":"G","order":1}],"projects":[null]}' | Set-Content -LiteralPath $bodyFile -NoNewline
  Check "F-20 null project entry -> 200 dropped (not 500)" ((JarPostStatus "/api/config" "application/json" $bodyFile) -eq "200")
  Restore-State

  $dupCfg = [ordered]@{ groups = @([ordered]@{ id = "g1"; name = "G"; order = 1 }); projects = @(
      [ordered]@{ id = "a"; groupId = "g1"; name = "A"; slug = "project-2"; kind = "repo"; assetPath = "projects/svg-composer/"; icon = [ordered]@{ mode = "iconify"; id = "mdi:pencil" } },
      [ordered]@{ id = "b"; groupId = "g1"; name = "B"; slug = "BAD SLUG!"; kind = "repo"; assetPath = "projects/svg-composer/"; icon = [ordered]@{ mode = "iconify"; id = "mdi:pencil" } }
    ) }
  ($dupCfg | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $bodyFile -NoNewline
  $dupResp = (curl.exe -s -b $jar -X POST -H "Content-Type: application/json" --data-binary "@$bodyFile" "$base/api/config") | ConvertFrom-Json
  $dupSlugs = @($dupResp.config.projects | ForEach-Object { $_.slug })
  Check "F-19 generated slugs unique" (($dupResp.ok -eq $true) -and ($dupSlugs.Count -eq 2) -and (@($dupSlugs | Sort-Object -Unique).Count -eq $dupSlugs.Count))
  Restore-State

  $jsCfg = [ordered]@{ groups = @([ordered]@{ id = "g1"; name = "G"; order = 1 }); projects = @([ordered]@{ id = "x"; groupId = "g1"; name = "X"; slug = "xss-link"; kind = "external"; url = "javascript:alert(1)"; icon = [ordered]@{ mode = "iconify"; id = "mdi:pencil" } }) }
  ($jsCfg | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $bodyFile -NoNewline
  $jsResp = (curl.exe -s -b $jar -X POST -H "Content-Type: application/json" --data-binary "@$bodyFile" "$base/api/config") | ConvertFrom-Json
  Check "F-12 javascript: URL stored as null" ($null -eq $jsResp.config.projects[0].url)
  Restore-State

  $stale = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  ($stale | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $bodyFile -NoNewline
  Invoke-RestMethod -Uri "$base/api/config" -Method POST -Body ($stale | ConvertTo-Json -Depth 12 -Compress) -ContentType "application/json" -WebSession $session -TimeoutSec 15 | Out-Null
  Check "F-22 stale save -> 409" ((JarPostStatus "/api/config" "application/json" $bodyFile) -eq "409")
  Restore-State

  curl.exe -s -b $jar -c $jar -o NUL -X POST "$base/logout" | Out-Null
  Check "F-15 POST /logout then /api/state -> 401" ((curl.exe -s -b $jar -o NUL -w "%{http_code}" "$base/api/state") -eq "401")

  # corrupt KV: explicit CONFIG_CORRUPT, never seed-overwritten (restart + kv put)
  $backupFile = Join-Path $env:TEMP "gateway-e2e-config-backup.json"
  $stateNow = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  ($stateNow | ConvertTo-Json -Depth 12 -Compress) | Set-Content -LiteralPath $backupFile -NoNewline
  Stop-Gateway $proc; $proc = $null
  $badFile = Join-Path $env:TEMP "gateway-e2e-corrupt.txt"
  Set-Content -LiteralPath $badFile -Value "not-json{{{" -NoNewline
  & npx.cmd -y "wrangler@$wranglerVersion" kv key put config --local --binding GATEWAY --cwd $repo --path $badFile | Out-Null
  $proc = Start-Gateway
  $corruptBody = ""
  try { Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15 | Out-Null } catch { $corruptBody = $_.ErrorDetails.Message }
  Check "F-21 corrupt KV -> CONFIG_CORRUPT" ($corruptBody -match "CONFIG_CORRUPT")
  Stop-Gateway $proc; $proc = $null
  & npx.cmd -y "wrangler@$wranglerVersion" kv key put config --local --binding GATEWAY --cwd $repo --path $backupFile | Out-Null
  $proc = Start-Gateway
  $restored = Invoke-RestMethod -Uri "$base/api/state" -WebSession $session -TimeoutSec 15
  Check "F-21 corrupt KV restored from backup" ($restored.projects.Count -eq $stateNow.projects.Count)

  # rate limit engages last (burns the local window quota)
  $saw429 = $false
  $badLoginFile = Join-Path $env:TEMP "gateway-e2e-badlogin.json"
  '{"pin":"0000"}' | Set-Content -LiteralPath $badLoginFile -NoNewline
  for ($i = 0; $i -lt 70 -and -not $saw429; $i++) {
    $code = curl.exe -s -o NUL -w "%{http_code}" -X POST -H "Content-Type: application/json" --data-binary "@$badLoginFile" "$base/login"
    if ($code -eq "429") { $saw429 = $true }
  }
  Check "F-65 rate limit engages (429)" $saw429

  # 7. git state (informational only: unrelated dirty files must not fail this suite)
  $gitStatus = & git -C $repo status --short
  if ([string]::IsNullOrWhiteSpace(($gitStatus | Out-String))) { "PASS working tree clean (informational)" } else { "WARN working tree not clean (informational, not a failure):"; $gitStatus }

} catch {
  $script:HarnessFailed = $true
  "HARNESS ERROR: $($_.Exception.Message)"
} finally {
  Stop-Gateway $proc
  if ($script:Failures -gt 0 -or $script:HarnessFailed) { exit 1 }
}

