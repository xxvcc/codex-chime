function Get-ChimeProfile {
    param($Settings, [string]$Directory)

    $profile = $Settings
    $longest = 0
    foreach ($entry in $Settings.projects) {
        if ($entry.path -like 'ssh:*') {
            if ($entry.path -ceq $Directory) { return $entry }
            continue
        }
        $path = ([string]$entry.path).Replace('/', '\').TrimEnd('\')
        if ($path.Length -gt $longest -and
            ($Directory -eq $path -or $Directory.StartsWith("$path\", [StringComparison]::OrdinalIgnoreCase))) {
            $profile = $entry
            $longest = $path.Length
        }
    }
    return $profile
}

function Test-ChimeSessionMuted($Settings, [string]$Session, [string]$Turn) {
    if (-not $Session) { return $false }
    $pref = $Settings.sessions.$Session
    if ($Turn -and $pref.mutedTurn -and $pref.mutedTurn -ceq (Get-ChimeDigest $Turn -Hex)) { return $true }
    return $pref.muteUntil -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}

# Both the foreground player and the delayed worker may run before the
# extension has saved settings written by a previous release.
function Get-ChimeRule($Settings, $Profile, [string]$Kind, [string]$PromptKind) {
    if ($Kind -eq 'allDone') { $Profile = $Settings }
    $rule = $Profile.events.$Kind
    if ($Kind -eq 'failed' -and -not $rule -and $null -ne $Settings) {
        $rule = @{
            enabled = $Profile.events.complete.enabled -ne $false
            volume = $Profile.events.complete.volume
            ring = $Settings.failureSound -eq $true
            sound = 'wood'
            voice = $false
        }
    }
    if ($Kind -eq 'timeout' -and $Settings.repeatSeconds -and (-not $rule -or $Profile.inheritTimeout -eq $true)) {
        # Legacy reminders repeated the original prompt sound.
        if ($PromptKind -notin @('approval','question')) { $PromptKind = 'question' }
        $Kind = $PromptKind
        $rule = $Profile.events.$Kind
    }
    $enabled = $Kind -in @('complete','approval','question','failed')
    if ($null -ne $rule.enabled) { $enabled = $rule.enabled -eq $true }
    $clip = $rule.sound
    if (-not $clip) { $clip = if ($Kind -eq 'question') { 'approval' } else { $Kind } }
    # Older profiles shared the volume with speech, but the ring switch muted only the chime.
    $volume = if ($null -eq $rule.volume) { 100 } else { [int]$rule.volume }
    return @{
        enabled = $enabled
        sound = $clip
        volume = if ($rule.ring -eq $false) { 0 } else { $volume }
        voiceVolume = if ($null -ne $Settings.voiceVolume) { [int]$Settings.voiceVolume } else { $volume }
        voice = if ($rule.voice -is [bool]) { $rule.voice } else { $Settings.voice -eq $true }
        desktop = if ($rule.desktop -is [bool]) { $rule.desktop } else { $Settings.desktop -eq $true }
    }
}

function Test-ChimeViewing($Route) {
    # A focused project can contain a different conversation or a code editor.
    return $Route.focused -and $Route.session -and $Route.activeSession -eq $Route.session
}

function Test-ChimeAllDone($Settings) {
    return $Settings.events.allDone.enabled -eq $true -and $Settings.monitor -ne $false
}

function Test-ChimeFocusQuiet($Settings, $Route, [string]$Kind) {
    return $Settings.focusQuiet -and ($Kind -notin @('approval','question','timeout') -or $Settings.focusWait -ne $false) -and
        (Test-ChimeViewing $Route)
}

function Test-ChimeSystemQuiet {
    # Windows 11 exposes toast restrictions on builds supporting NotificationMode.
    # Older Windows builds and hosts without WinRT fall back to Chime's local rules.
    try {
        $manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]::GetDefault()
        return [string]$manager.NotificationMode -in @('PriorityOnly', 'AlarmsOnly')
    } catch {
        return $false
    }
}

function Test-ChimeQuietHours {
    param([string]$Start, [string]$End, [string]$Time)
    $format = '\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z'
    if ($Start -eq $End -or $Start -notmatch $format -or $End -notmatch $format) { return $false }
    # The end minute is the first audible minute, also for intervals crossing midnight.
    if ($Start -gt $End) { return $Time -ge $Start -or $Time -lt $End }
    return $Time -ge $Start -and $Time -lt $End
}

function Test-ChimePresentationActive($Settings) {
    if (-not $Settings.presentation) { return $false }
    # A manual session, including older profiles, stays private until explicitly ended.
    $until = $Settings.presentationUntil
    if ($until -isnot [long] -and $until -isnot [int]) { return $true }
    return $until -le 0 -or $until -gt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
}

function Get-ChimeMode {
    param($Settings, $Profile, [string]$Kind)

    if ($Settings.mode -eq 'silent' -or (Test-ChimePresentationActive $Settings)) { return 'silent' }
    $now = [DateTimeOffset]::Now
    $until = 0L
    if ($Kind -eq 'complete' -and [long]::TryParse([string]$Profile.muteUntil, [ref]$until) -and
        $until -gt $now.ToUnixTimeMilliseconds()) { return 'quiet' }
    $time = $now.ToString('HH:mm', [Globalization.CultureInfo]::InvariantCulture)
    if (Test-ChimeQuietHours $Settings.quietStart $Settings.quietEnd $time) { return 'quiet' }
    if ($Settings.followDnd -is [bool] -and $Settings.followDnd -and (Test-ChimeSystemQuiet)) { return 'quiet' }
    switch ($Settings.mode) {
        'office' { return 'office' }
        'meeting' { return 'meeting' }
        'focus' { if ($Kind -in @('complete','allDone')) { return 'meeting' } }
    }
    return 'normal'
}
