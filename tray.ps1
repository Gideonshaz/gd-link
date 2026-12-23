Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'SilentlyContinue'

# One tray icon per user, even if the startup entry fires twice.
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\GDLinkTray', [ref]$created)
if (-not $created) { return }

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$statusPath = Join-Path $dir 'connection-status.json'
$pausePath  = Join-Path $dir 'paused.flag'
$agent = Join-Path $dir 'gd-link.mjs'

function AgentProcesses {
  @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^node(\.exe)?$' -and $_.CommandLine -match 'gd-link\.mjs' })
}
function NodeExe {
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  $local = Join-Path $dir 'node\node.exe'
  if (Test-Path $local) { return $local }
  return $null
}
function StartAgent {
  if (@(AgentProcesses).Count -gt 0) { return }
  $vbs = @('start-hidden.vbs','run_hidden.vbs') | ForEach-Object { Join-Path $dir $_ } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($vbs) { Start-Process wscript.exe -ArgumentList ('"' + $vbs + '"') -WorkingDirectory $dir; return }
  $node = NodeExe
  if ($node) { Start-Process -FilePath $node -ArgumentList ('"' + $agent + '"') -WorkingDirectory $dir -WindowStyle Hidden }
}
function StopAgent { foreach ($p in @(AgentProcesses)) { Stop-Process -Id $p.ProcessId -Force } }
function IsPaused { Test-Path $pausePath }

function Status {
  if (IsPaused) { return 'PAUSED' }
  $procs = @(AgentProcesses)
  if ($procs.Count -eq 0) { return 'OFFLINE' }
  try {
    $s = Get-Content $statusPath -Raw | ConvertFrom-Json
    if (($procs.ProcessId -contains [int]$s.pid) -and $s.state -eq 'connected') { return 'CONNECTED' }
    if (($procs.ProcessId -contains [int]$s.pid) -and $s.state -eq 'connecting') { return 'CONNECTING' }
  } catch {}
  return 'RECONNECTING'
}
function MakeIcon([string]$state) {
  $color = switch ($state) {
    'CONNECTED' { [Drawing.Color]::FromArgb(34,180,90) }
    'PAUSED'    { [Drawing.Color]::FromArgb(120,130,140) }
    'OFFLINE'   { [Drawing.Color]::FromArgb(220,55,55) }
    default     { [Drawing.Color]::FromArgb(240,180,30) }
  }
  $bmp = New-Object Drawing.Bitmap(32,32)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([Drawing.Color]::Transparent)
  $brush = New-Object Drawing.SolidBrush($color)
  $g.FillEllipse($brush,4,4,24,24)
  $pen = New-Object Drawing.Pen([Drawing.Color]::White,2)
  $g.DrawEllipse($pen,4,4,24,24)
  if ($state -eq 'PAUSED') {
    $bar = New-Object Drawing.SolidBrush([Drawing.Color]::White)
    $g.FillRectangle($bar,12,11,3,10); $g.FillRectangle($bar,17,11,3,10); $bar.Dispose()
  }
  $h = $bmp.GetHicon()
  $icon = [Drawing.Icon]::FromHandle($h)
  $g.Dispose(); $brush.Dispose(); $pen.Dispose(); $bmp.Dispose()
  return $icon
}

$tray = New-Object Windows.Forms.NotifyIcon
$menu = New-Object Windows.Forms.ContextMenuStrip
$label = $menu.Items.Add('GD Link: checking...')
$label.Enabled = $false
[void]$menu.Items.Add('-')
$pause   = $menu.Items.Add('Pause  (go offline)')
$resume  = $menu.Items.Add('Resume  (go online)')
$restart = $menu.Items.Add('Restart')
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Quit GD Link')

$pause.Add_Click({ New-Item -ItemType File -Path $pausePath -Force | Out-Null; StopAgent })
$resume.Add_Click({ Remove-Item $pausePath -Force -ErrorAction SilentlyContinue; StartAgent })
$restart.Add_Click({ Remove-Item $pausePath -Force -ErrorAction SilentlyContinue; StopAgent; Start-Sleep -Milliseconds 700; StartAgent })
$quit.Add_Click({
  $r = [Windows.Forms.MessageBox]::Show(
    'Stop GD Link and close this icon? Gideon will not be able to reach this PC until you start it again from the Start menu.',
    'GD Link', [Windows.Forms.MessageBoxButtons]::YesNo, [Windows.Forms.MessageBoxIcon]::Question)
  if ($r -eq 'Yes') { $timer.Stop(); StopAgent; $tray.Visible = $false; [Windows.Forms.Application]::Exit() }
})

$tray.ContextMenuStrip = $menu
$tray.Visible = $true
# Left-click opens the same menu, so a single tap works.
$tray.Add_MouseClick({ if ($_.Button -eq [Windows.Forms.MouseButtons]::Left) { $menu.Show([Windows.Forms.Control]::MousePosition) } })

$timer = New-Object Windows.Forms.Timer
$timer.Interval = 2500
$script:previous = ''
$timer.Add_Tick({
  $s = Status
  $nice = switch ($s) { 'CONNECTED' { 'online' } 'PAUSED' { 'paused' } 'OFFLINE' { 'stopped' } 'CONNECTING' { 'connecting' } default { 'reconnecting' } }
  $label.Text = 'GD Link: ' + $nice
  $tray.Text = 'GD Link - ' + $nice
  $pause.Visible  = ($s -ne 'PAUSED' -and $s -ne 'OFFLINE')
  $resume.Visible = ($s -eq 'PAUSED' -or $s -eq 'OFFLINE')
  if ($s -ne $script:previous) { $tray.Icon = MakeIcon $s; $script:previous = $s }
})

# When Windows starts it: come online, unless the user left it paused last time.
if (-not (IsPaused)) { StartAgent }
$timer.Start()
[Windows.Forms.Application]::Run()
