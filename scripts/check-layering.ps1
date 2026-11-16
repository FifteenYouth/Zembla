# 校验 crate 依赖方向，见 docs/plan/02-架构与工程约定.md 第 3 节。
#
# 允许的依赖：src-tauri -> {snapshot, llm-proxy} -> storage -> core
# core 不依赖任何内部 crate；llm-proxy 不依赖 storage。

$ErrorActionPreference = 'Stop'

$rules = @{
    'zembla-core'      = @()
    'zembla-storage'   = @('zembla-core')
    'zembla-snapshot'  = @('zembla-core', 'zembla-storage')
    'zembla-llm-proxy' = @()
    'zembla'           = @('zembla-core', 'zembla-storage', 'zembla-snapshot', 'zembla-llm-proxy')
}

$metadata = cargo metadata --format-version 1 --no-deps | ConvertFrom-Json
$failed = $false

foreach ($pkg in $metadata.packages) {
    if (-not $rules.ContainsKey($pkg.name)) { continue }
    $allowed = $rules[$pkg.name]
    foreach ($dep in $pkg.dependencies) {
        if (-not $dep.name.StartsWith('zembla')) { continue }
        if ($allowed -notcontains $dep.name) {
            Write-Host "违规依赖：$($pkg.name) 依赖了 $($dep.name)" -ForegroundColor Red
            $failed = $true
        }
    }
}

if ($failed) {
    Write-Host "依赖方向检查未通过" -ForegroundColor Red
    exit 1
}
Write-Host "依赖方向检查通过" -ForegroundColor Green
