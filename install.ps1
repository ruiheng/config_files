[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Force,
    [switch]$Interactive,
    [string]$BinDir
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $PSCommandPath

function Resolve-KnownFolder($EnvName, $FolderName) {
    $envValue = [Environment]::GetEnvironmentVariable($EnvName)
    if (-not [string]::IsNullOrWhiteSpace($envValue)) {
        return $envValue
    }
    return [Environment]::GetFolderPath($FolderName)
}

$HomeDir = Resolve-KnownFolder "USERPROFILE" "UserProfile"
$LocalAppData = Resolve-KnownFolder "LOCALAPPDATA" "LocalApplicationData"

$script:Linked = 0
$script:Skipped = 0
$script:Failed = 0
$script:BackedUp = 0

function Write-Info($Message) { Write-Host "[INFO] $Message" }
function Write-Ok($Message) { Write-Host "[OK] $Message" }
function Write-Skip($Message) { Write-Host "[SKIP] $Message" }
function Write-Err($Message) { Write-Host "[ERR] $Message" }
function Write-Dry($Message) { Write-Host "[DRY RUN] $Message" }

function Test-LinkPath($Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $false }
    $item = Get-Item -LiteralPath $Path -Force
    return [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function Resolve-ExistingPath($Path) {
    try {
        return (Get-Item -LiteralPath $Path -Force).Target
    } catch {
        return $null
    }
}

function New-LinkPath($Source, $TargetPath, $Type) {
    try {
        New-Item -ItemType SymbolicLink -Path $TargetPath -Target $Source -Force | Out-Null
        Write-Ok "Linked $Type`: $TargetPath -> $Source"
        return $true
    } catch {
        Write-Info "Symlink unavailable; trying fallback: $TargetPath :: $($_.Exception.Message)"
    }

    if ($Type -eq "Directory") {
        try {
            New-Item -ItemType Junction -Path $TargetPath -Target $Source -Force | Out-Null
            Write-Ok "Linked Directory (junction): $TargetPath -> $Source"
            return $true
        } catch {
            Write-Err "Failed to create junction: $TargetPath :: $($_.Exception.Message)"
            return $false
        }
    }

    try {
        New-Item -ItemType HardLink -Path $TargetPath -Target $Source -Force | Out-Null
        Write-Ok "Linked File (hardlink): $TargetPath -> $Source"
        return $true
    } catch {
        Write-Err "Failed to create hardlink: $TargetPath :: $($_.Exception.Message)"
        return $false
    }
}

function Backup-ItemPath($Path) {
    $stamp = Get-Date -Format "yyyyMMdd_HHmmss"
    $backup = "$Path.backup.$stamp"

    if ($DryRun) {
        Write-Dry "Would backup: $Path -> $backup"
        return $true
    }

    try {
        Move-Item -LiteralPath $Path -Destination $backup
        $script:BackedUp += 1
        Write-Info "Backed up: $Path -> $backup"
        return $true
    } catch {
        Write-Err "Failed to backup: $Path :: $($_.Exception.Message)"
        $script:Failed += 1
        return $false
    }
}

function Read-ConflictAction($Path) {
    if (-not $Interactive) { return "skip" }

    Write-Host ""
    Write-Skip "Target already exists: $Path"
    $answer = Read-Host "[PROMPT] [s]kip, [b]ackup & replace, [f]orce replace, [c]ancel"
    switch -Regex ($answer) {
        "^(|s|skip)$" { return "skip" }
        "^(b|backup)$" { return "backup" }
        "^(f|force)$" { return "force" }
        "^(c|cancel)$" { return "cancel" }
        default { return "skip" }
    }
}

function Remove-ExistingPath($Path) {
    if ($DryRun) {
        Write-Dry "Would remove existing path: $Path"
        return $true
    }

    try {
        Remove-Item -LiteralPath $Path -Force -Recurse
        Write-Info "Removed: $Path"
        return $true
    } catch {
        Write-Err "Failed to remove: $Path :: $($_.Exception.Message)"
        $script:Failed += 1
        return $false
    }
}

function Write-TextUtf8NoBom($Path, [string]$Value) {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [IO.File]::WriteAllText($Path, $Value, $encoding)
}

function Ensure-Directory($Path) {
    if (Test-Path -LiteralPath $Path) { return }
    if ($DryRun) {
        Write-Dry "Would create directory: $Path"
        return
    }
    New-Item -ItemType Directory -Path $Path -Force | Out-Null
    Write-Info "Created directory: $Path"
}

function Link-ItemPath($RelativeSource, $TargetPath) {
    $source = Join-Path $ScriptDir $RelativeSource
    if (-not (Test-Path -LiteralPath $source)) {
        Write-Err "Source does not exist: $source"
        $script:Failed += 1
        return
    }

    $targetParent = Split-Path -Parent $TargetPath
    if ($targetParent) { Ensure-Directory $targetParent }

    if (Test-Path -LiteralPath $TargetPath) {
        if (Test-LinkPath $TargetPath) {
            $existingTarget = Resolve-ExistingPath $TargetPath
            if ($existingTarget -and ((Resolve-Path -LiteralPath $existingTarget).Path -eq (Resolve-Path -LiteralPath $source).Path)) {
                Write-Skip "Already linked: $TargetPath"
                $script:Skipped += 1
                return
            }
        }

        if ($Force) {
            if (-not (Backup-ItemPath $TargetPath)) { return }
        } else {
            $action = Read-ConflictAction $TargetPath
            if ($action -eq "cancel") { throw "Installation cancelled by user" }
            if ($action -eq "skip") {
                Write-Skip "Exists: $TargetPath"
                $script:Skipped += 1
                return
            }
            if ($action -eq "backup") {
                if (-not (Backup-ItemPath $TargetPath)) { return }
            }
            if ($action -eq "force") {
                if (-not (Remove-ExistingPath $TargetPath)) { return }
            }
        }
    }

    if ($DryRun) {
        Write-Dry "Would link: $TargetPath -> $source"
        $script:Linked += 1
        return
    }

    try {
        $sourceItem = Get-Item -LiteralPath $source -Force
        $type = if ($sourceItem.PSIsContainer) { "Directory" } else { "File" }
        if (New-LinkPath $source $TargetPath $type) {
            $script:Linked += 1
        } else {
            $script:Failed += 1
        }
    } catch {
        Write-Err "Failed to link: $TargetPath :: $($_.Exception.Message)"
        $script:Failed += 1
    }
}

function Ensure-JsonObjectProperty($Object, $Name) {
    $prop = $Object.PSObject.Properties[$Name]
    if (-not $prop) {
        $value = [pscustomobject]@{}
        Add-Member -InputObject $Object -MemberType NoteProperty -Name $Name -Value $value
        return $value
    }
    return $prop.Value
}

function Set-JsonProperty($Object, $Name, $Value) {
    if ($Object.PSObject.Properties[$Name]) {
        $Object.PSObject.Properties[$Name].Value = $Value
    } else {
        Add-Member -InputObject $Object -MemberType NoteProperty -Name $Name -Value $Value
    }
}

function Configure-GeminiSettings($TargetPath) {
    $source = Join-Path $ScriptDir "ai-agent\gemini\settings.json"
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) {
        Write-Err "Source does not exist: $source"
        $script:Failed += 1
        return
    }

    if ($DryRun) {
        Write-Dry "Would merge Gemini settings: $TargetPath"
        return
    }

    Ensure-Directory (Split-Path -Parent $TargetPath)
    $defaults = Get-Content -LiteralPath $source -Raw | ConvertFrom-Json
    $settings = [pscustomobject]@{}

    if (Test-Path -LiteralPath $TargetPath) {
        try {
            $settings = Get-Content -LiteralPath $TargetPath -Raw | ConvertFrom-Json
            if (-not $settings) { $settings = [pscustomobject]@{} }
        } catch {
            if (-not (Backup-ItemPath $TargetPath)) { return }
            $settings = [pscustomobject]@{}
        }
    }

    foreach ($sectionName in @("general", "security")) {
        $targetSection = Ensure-JsonObjectProperty $settings $sectionName
        foreach ($property in $defaults.$sectionName.PSObject.Properties) {
            Set-JsonProperty $targetSection $property.Name $property.Value
        }
    }

    $mcpServers = Ensure-JsonObjectProperty $settings "mcpServers"
    foreach ($defaultServer in $defaults.mcpServers.PSObject.Properties) {
        if (-not $mcpServers.PSObject.Properties[$defaultServer.Name]) {
            Add-Member -InputObject $mcpServers -MemberType NoteProperty -Name $defaultServer.Name -Value $defaultServer.Value
        }
    }

    Write-TextUtf8NoBom $TargetPath (($settings | ConvertTo-Json -Depth 20) + [Environment]::NewLine)
    Write-Ok "Merged Gemini settings: $TargetPath"
}

function Test-Command($Name) {
    return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Test-AiMigrationReady {
    $migrator = Join-Path $ScriptDir "scripts\migrate-ai-workflow-to-agentgear.mjs"
    if (-not (Test-Path -LiteralPath $migrator -PathType Leaf)) {
        Write-Err "Missing AI workflow migration check: $migrator"
        $script:Failed += 1
        return $false
    }

    if (-not (Test-Command "node")) {
        Write-Err "Node.js is required to check legacy AI workflow state"
        Write-Info "Install Node.js, then run: node $migrator --dry-run"
        Write-Info "Run: node $migrator"
        $script:Failed += 1
        return $false
    }

    & node $migrator --check
    if ($LASTEXITCODE -eq 0) {
        Write-Ok "Legacy AI workflow migration check passed"
        return $true
    }

    Write-Err "Refusing AI config updates before legacy workflow migration"
    Write-Info "Run: node $migrator --dry-run"
    Write-Info "Run: node $migrator"
    $script:Failed += 1
    return $false
}

function Install-AiAgent {
    if (-not (Test-AiMigrationReady)) {
        Write-Skip "Skipping AI config; legacy workflow migration is required"
        return
    }

    $configHome = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $HomeDir ".config" }
    Link-ItemPath "ai-agent" (Join-Path $configHome "ai-agent")

    $claudeDir = Join-Path $HomeDir ".claude"
    Link-ItemPath "ai-agent\CLAUDE.md" (Join-Path $claudeDir "CLAUDE.md")
    Link-ItemPath "ai-agent\modules" (Join-Path $claudeDir "modules")
    Link-ItemPath "ai-agent\claude\statusline-command.sh" (Join-Path $claudeDir "statusline-command.sh")

    $codexDir = Join-Path $HomeDir ".codex"
    Link-ItemPath "ai-agent\AGENTS.md" (Join-Path $codexDir "AGENTS.md")
    Link-ItemPath "ai-agent\modules" (Join-Path $codexDir "modules")

    $geminiDir = Join-Path $HomeDir ".gemini"
    Link-ItemPath "ai-agent\GEMINI.md" (Join-Path $geminiDir "GEMINI.md")
    Configure-GeminiSettings (Join-Path $geminiDir "settings.json")
    Link-ItemPath "ai-agent\modules" (Join-Path $geminiDir "modules")
}

Write-Info "========================================"
Write-Info "  Config Files Installation Script"
Write-Info "  OS detected: Windows"
if ($DryRun) { Write-Info "  MODE: DRY RUN" }
elseif ($Force) { Write-Info "  MODE: FORCE" }
elseif ($Interactive) { Write-Info "  MODE: INTERACTIVE" }
Write-Info "========================================"
Write-Host ""
Write-Info "Source directory: $ScriptDir"
Write-Info "Target home: $HomeDir"
if ($BinDir) {
    Write-Skip "-BinDir is retained for compatibility but ignored; workflow runtime is managed outside this repository"
}

Link-ItemPath "gitconfig.win" (Join-Path $HomeDir ".gitconfig")
Link-ItemPath "gitignore" (Join-Path $HomeDir ".gitignore")

$nvimDir = if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME "nvim" } else { Join-Path $LocalAppData "nvim" }
Link-ItemPath "nvim" $nvimDir

Install-AiAgent

Write-Host ""
Write-Info "========================================"
Write-Info "  Installation Summary"
Write-Info "========================================"
Write-Host "  Linked:   $script:Linked"
Write-Host "  Skipped:  $script:Skipped"
Write-Host "  Backed up: $script:BackedUp"
Write-Host "  Failed:   $script:Failed"

if ($script:Failed -gt 0) {
    exit 1
}
