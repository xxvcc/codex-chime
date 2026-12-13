function Play-ChimeSound {
    param([string]$Sound, [int]$Volume)

    if ($Sound -in @('complete', 'approval')) {
        $Sound = Join-Path $PSScriptRoot "codex-sound-$Sound.wav"
    } elseif ($Sound -in @('wood', 'wood-pair', 'glass', 'glass-pair', 'failed', 'stalled', 'timeout',
            'allDone', 'disconnected', 'quota', 'recovered', 'started', 'cancelled')) {
        $Sound = Join-Path $PSScriptRoot "sounds\$Sound.wav"
    } elseif ($Sound -notmatch '^[A-Za-z]:[\\/].+\.wav$') {
        throw 'Select a local WAV file.'
    }
    if ((Get-Item -LiteralPath $Sound).Length -gt 4MB) { throw 'Audio file too large.' }
    $bytes = [IO.File]::ReadAllBytes($Sound)
    if ([Text.Encoding]::ASCII.GetString($bytes, 0, 4) -ne 'RIFF' -or
        [Text.Encoding]::ASCII.GetString($bytes, 8, 4) -ne 'WAVE') { throw 'Invalid WAV header.' }

    # WAV may have optional metadata chunks. Adjust only the PCM samples in memory.
    $rate = 0
    $sampleBytes = 0
    $offset = 12
    while ($offset + 8 -le $bytes.Length) {
        $chunk = [Text.Encoding]::ASCII.GetString($bytes, $offset, 4)
        $size = [BitConverter]::ToUInt32($bytes, $offset + 4)
        $offset += 8
        if ($offset + $size -gt $bytes.Length) { throw 'Invalid WAV chunk.' }
        if ($chunk -eq 'fmt ') {
            if ($size -lt 16 -or [BitConverter]::ToUInt16($bytes, $offset) -ne 1 -or
                [BitConverter]::ToUInt16($bytes, $offset + 14) -ne 16) { throw 'Expected 16-bit PCM.' }
            $channels = [BitConverter]::ToUInt16($bytes, $offset + 2)
            $rate = [BitConverter]::ToUInt32($bytes, $offset + 4)
        }
        if ($chunk -eq 'data') {
            $sampleBytes = $size
            break
        }
        $offset += $size + ($size % 2)
    }
    if ($channels -notin @(1, 2) -or $rate -le 0 -or $sampleBytes -le 0 -or
        $sampleBytes % ($channels * 2) -ne 0 -or $sampleBytes -gt 3 * $rate * $channels * 2) {
        throw 'Expected a mono or stereo WAV of up to three seconds.'
    }
    if ($Volume -lt 100) {
        $samples = [int16[]]::new($sampleBytes / 2)
        [Buffer]::BlockCopy($bytes, $offset, $samples, 0, $sampleBytes)
        $gain = $Volume / 100.0
        for ($i = 0; $i -lt $samples.Length; $i++) {
            $samples[$i] = $samples[$i] * $gain
        }
        [Buffer]::BlockCopy($samples, 0, $bytes, $offset, $sampleBytes)
    }

    $stream = [IO.MemoryStream]::new($bytes, $false)
    $player = [System.Media.SoundPlayer]::new($stream)
    try {
        $player.PlaySync()
    } finally {
        $player.Dispose()
        $stream.Dispose()
    }
}
