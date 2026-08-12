param(
  [int]$CorePort = 4189,
  [int]$WebPort = 3005,
  [switch]$WhatIf
)

$projectRoot = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -ErrorAction Stop).Source

function Test-LocalPort([int]$Port) {
  return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Start-LocalProcess([string]$Name, [string[]]$Arguments, [hashtable]$Environment) {
  if ($WhatIf) {
    Write-Host "[WhatIf] ${Name}: node $($Arguments -join ' ')"
    return
  }
  $previousEnvironment = @{}
  foreach ($key in $Environment.Keys) {
    $previousEnvironment[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
    [Environment]::SetEnvironmentVariable($key, $Environment[$key], "Process")
  }
  try {
    Start-Process -FilePath $node -ArgumentList $Arguments -WorkingDirectory $projectRoot -WindowStyle Hidden
  } finally {
    foreach ($key in $Environment.Keys) {
      [Environment]::SetEnvironmentVariable($key, $previousEnvironment[$key], "Process")
    }
  }
}

if (Test-LocalPort $CorePort) {
  Write-Host "Core API is already listening on $CorePort."
} else {
  Start-LocalProcess "Core API" @("--watch", "server.js", "$CorePort") @{}
  Write-Host $(if ($WhatIf) { "Would start Core API on $CorePort." } else { "Started Core API on $CorePort." })
}

if (Test-LocalPort $WebPort) {
  Write-Host "Web preview is already listening on $WebPort."
} else {
  Start-LocalProcess "Web preview" @("node_modules/next/dist/bin/next", "dev", "-p", "$WebPort") @{ CORE_API_URL = "http://127.0.0.1:$CorePort" }
  Write-Host $(if ($WhatIf) { "Would start web preview on $WebPort." } else { "Started web preview on $WebPort." })
}

Write-Host "Open: http://localhost:$WebPort/admin"
