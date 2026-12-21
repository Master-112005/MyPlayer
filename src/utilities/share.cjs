// Opens the native Windows share sheet (the same one Explorer and Photos use)
// for one or many local files.
//
// Electron has no Windows share API, so this talks to the WinRT
// DataTransferManager through a short-lived, hidden PowerShell helper:
//   1. the helper creates a 1x1 invisible window,
//   2. asks Windows for that window's DataTransferManager,
//   3. hands it the files as StorageFile items and shows the share UI.
// No native build step and no extra dependency. Everything stays on the device.
//
// If the share sheet cannot be shown (older Windows, PowerShell blocked by
// policy, ...), the files are copied to the clipboard as files instead, so the
// user can still paste them into any app with Ctrl+V.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SHOW_TIMEOUT_MS = 20000;

const NATIVE_SOURCE = `
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;

public static class ShareNative {
  [ComImport, Guid("3A3DCD6C-3EAB-43DC-BCDE-45671CE800C8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IDataTransferManagerInterop {
    IntPtr GetForWindow(IntPtr appWindow, [In] ref Guid riid);
    void ShowShareUIForWindow(IntPtr appWindow);
  }

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);

  static IDataTransferManagerInterop Factory(Type managerType) {
    return (IDataTransferManagerInterop)WindowsRuntimeMarshal.GetActivationFactory(managerType);
  }

  public static object GetManager(IntPtr hwnd, Type managerType) {
    Guid iid = new Guid("A5CAEE9B-8708-49D1-8D36-67D25A8DA00C");
    IntPtr ptr = Factory(managerType).GetForWindow(hwnd, ref iid);
    try { return Marshal.GetObjectForIUnknown(ptr); }
    finally { Marshal.Release(ptr); }
  }

  public static void Show(IntPtr hwnd, Type managerType) {
    Factory(managerType).ShowShareUIForWindow(hwnd);
  }
}
`;

const SHARE_SCRIPT = `
param(
  [Parameter(Mandatory = $true)][string]$ListPath,
  [Parameter(Mandatory = $true)][string]$NativePath,
  [int]$X = 200,
  [int]$Y = 200,
  [string]$Title = 'Share'
)
$ErrorActionPreference = 'Stop'

function Write-Status([string]$text) {
  [Console]::Out.WriteLine($text)
  [Console]::Out.Flush()
}

try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type -TypeDefinition ([System.IO.File]::ReadAllText($NativePath, [System.Text.Encoding]::UTF8)) -Language CSharp

  $null = [Windows.ApplicationModel.DataTransfer.DataTransferManager, Windows.ApplicationModel.DataTransfer, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.IStorageItem, Windows.Storage, ContentType = WindowsRuntime]

  # Helper that waits for a WinRT async operation.
  $asTask = $null
  foreach ($method in [System.WindowsRuntimeSystemExtensions].GetMethods()) {
    if ($method.Name -ne 'AsTask' -or -not $method.IsGenericMethod) { continue }
    $parameters = $method.GetParameters()
    if ($parameters.Count -ne 1) { continue }
    if ($parameters[0].ParameterType.Name -like 'IAsyncOperation*' -and $parameters[0].ParameterType.Name -notlike 'IAsyncOperationWithProgress*') {
      $asTask = $method
      break
    }
  }
  if (-not $asTask) { throw 'WinRT AsTask helper not found' }

  function Wait-WinRt($operation, [Type]$resultType) {
    $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $null = $task.Wait(-1)
    return $task.Result
  }

  $paths = @(Get-Content -LiteralPath $ListPath -Raw -Encoding UTF8 | ConvertFrom-Json)
  $global:ShareTitle = $Title
  $global:ShareItems = New-Object 'System.Collections.Generic.List[Windows.Storage.IStorageItem]'
  $firstError = ''
  foreach ($p in $paths) {
    $current = [string]$p
    try {
      $current = [System.IO.Path]::GetFullPath($current)
      $file = Wait-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($current)) ([Windows.Storage.StorageFile])
      if ($file) { $global:ShareItems.Add([Windows.Storage.IStorageItem]$file) }
    } catch {
      $inner = $_.Exception
      while ($inner.InnerException) { $inner = $inner.InnerException }
      if (-not $firstError) { $firstError = $inner.Message + ' [' + $current + ']' }
    }
  }
  if ($global:ShareItems.Count -eq 0) {
    Write-Status ('ERR no-files: ' + $firstError.Replace("\`r", ' ').Replace("\`n", ' '))
    exit 2
  }

  # Must be set before any window exists so the coordinates are real pixels.
  $null = [ShareNative]::SetProcessDPIAware()
  [System.Windows.Forms.Application]::EnableVisualStyles()

  $form = New-Object System.Windows.Forms.Form
  $global:ShareForm = $form
  $form.FormBorderStyle = 'None'
  $form.ShowInTaskbar = $false
  $form.StartPosition = 'Manual'
  $form.TopMost = $true
  $form.Opacity = 0.01
  $form.MinimumSize = New-Object System.Drawing.Size(1, 1)
  $form.Size = New-Object System.Drawing.Size(1, 1)
  $form.Location = New-Object System.Drawing.Point($X, $Y)

  $hwnd = $form.Handle
  $manager = [ShareNative]::GetManager($hwnd, [Windows.ApplicationModel.DataTransfer.DataTransferManager])
  $managerType = $manager.GetType()

  $onData = {
    param($sender, $args2)
    $request = $args2.Request
    try {
      $request.Data.Properties.Title = $global:ShareTitle
      $request.Data.SetStorageItems($global:ShareItems, $true)
    } catch {
      try { $request.FailWithDisplayText('Could not share these photos.') } catch { }
    }
  }
  # WinRT events cannot be hooked through reflection (EventInfo.AddEventHandler),
  # but the compiler-generated add_ accessors can be called directly.
  $dataAdd = $managerType.GetMethod('add_DataRequested')
  if (-not $dataAdd) { throw 'DataRequested event not found' }
  $dataHandler = $onData -as $dataAdd.GetParameters()[0].ParameterType
  $null = $dataAdd.Invoke($manager, @($dataHandler))

  # Once a target app is picked, give it time to read the files, then leave.
  $closeTimer = New-Object System.Windows.Forms.Timer
  $closeTimer.Interval = 60000
  $closeTimer.add_Tick({ $global:ShareForm.Close() })
  $onChosen = { param($sender, $args2) $closeTimer.Stop(); $closeTimer.Start() }
  try {
    $chosenAdd = $managerType.GetMethod('add_TargetApplicationChosen')
    if ($chosenAdd) {
      $chosenHandler = $onChosen -as $chosenAdd.GetParameters()[0].ParameterType
      $null = $chosenAdd.Invoke($manager, @($chosenHandler))
    }
  } catch { }

  # Safety net so a dismissed, invisible window never lingers.
  $lifeTimer = New-Object System.Windows.Forms.Timer
  $lifeTimer.Interval = 180000
  $lifeTimer.add_Tick({ $global:ShareForm.Close() })
  $lifeTimer.Start()

  $showTimer = New-Object System.Windows.Forms.Timer
  $showTimer.Interval = 150
  $showTimer.add_Tick({
    $showTimer.Stop()
    try {
      $null = [ShareNative]::SetForegroundWindow($global:ShareForm.Handle)
      [ShareNative]::Show($global:ShareForm.Handle, [Windows.ApplicationModel.DataTransfer.DataTransferManager])
      Write-Status 'SHOWN'
    } catch {
      Write-Status ('ERR ' + $_.Exception.Message.Replace("\`r", ' ').Replace("\`n", ' '))
      $global:ShareForm.Close()
    }
  })
  $form.add_Shown({ $form.Activate(); $showTimer.Start() })

  [System.Windows.Forms.Application]::Run($form)
  Write-Status 'DONE'
} catch {
  Write-Status ('ERR ' + $_.Exception.Message.Replace("\`r", ' ').Replace("\`n", ' '))
  exit 1
}
`;

let activeShare = null;

function powershellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fsSync.existsSync(candidate) ? candidate : 'powershell.exe';
}

function workDirectory() {
  const dir = path.join(os.tmpdir(), 'myplayer-share');
  fsSync.mkdirSync(dir, { recursive: true });
  return dir;
}

// Scripts are written next to a content hash, so an update that changes them
// never reuses a stale copy and normal runs skip the write entirely.
function ensureSupportFiles() {
  const dir = workDirectory();
  const write = (name, content) => {
    const hash = crypto.createHash('sha1').update(content).digest('hex').slice(0, 10);
    const ext = path.extname(name);
    const target = path.join(dir, `${path.basename(name, ext)}-${hash}${ext}`);
    if (!fsSync.existsSync(target)) fsSync.writeFileSync(target, `\ufeff${content}`, 'utf8');
    return target;
  };
  return {
    script: write('share.ps1', SHARE_SCRIPT),
    native: write('share-native.cs', NATIVE_SOURCE),
    dir
  };
}

function writeList(dir, files) {
  const target = path.join(dir, `list-${crypto.randomBytes(6).toString('hex')}.json`);
  fsSync.writeFileSync(target, `\ufeff${JSON.stringify(files)}`, 'utf8');
  return target;
}

function removeQuietly(file) {
  try { fsSync.unlinkSync(file); } catch { /* already gone */ }
}

function cancelActiveShare() {
  if (!activeShare) return;
  try { activeShare.kill(); } catch { /* already exited */ }
  activeShare = null;
}

function copyListToClipboard(listPath) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(powershellPath(), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command',
        "$paths = @((Get-Content -LiteralPath $env:MYPLAYER_SHARE_LIST -Raw -Encoding UTF8 | ConvertFrom-Json) | ForEach-Object { [string]$_ }); Set-Clipboard -LiteralPath $paths"
      ], { windowsHide: true, stdio: 'ignore', env: { ...process.env, MYPLAYER_SHARE_LIST: listPath } });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve(false); }, 10000);
    child.on('error', () => { clearTimeout(timer); resolve(false); });
    child.on('exit', code => { clearTimeout(timer); resolve(code === 0); });
  });
}

function copyFilesToClipboard(files) {
  const list = (Array.isArray(files) ? files : [files]).filter(file => typeof file === 'string' && file);
  if (!list.length || process.platform !== 'win32') return Promise.resolve(false);
  let listPath;
  try {
    listPath = writeList(workDirectory(), list);
  } catch {
    return Promise.resolve(false);
  }
  return copyListToClipboard(listPath).finally(() => removeQuietly(listPath));
}

function readClipboardFiles() {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(powershellPath(), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command',
        "$ErrorActionPreference = 'Stop'; try { $items = Get-Clipboard -Format FileDropList -ErrorAction Stop; if ($items) { ConvertTo-Json -InputObject @($items | ForEach-Object { $_.FullName }) -Compress } } catch { }"
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      resolve([]);
      return;
    }
    let output = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve([]); }, 10000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; });
    child.on('error', () => { clearTimeout(timer); resolve([]); });
    child.on('exit', code => {
      clearTimeout(timer);
      if (code !== 0) { resolve([]); return; }
      const text = output.trim();
      if (!text) { resolve([]); return; }
      try {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        resolve(list.filter(item => typeof item === 'string' && item));
      } catch {
        resolve([]);
      }
    });
  });
}

/**
 * @param {object} options
 * @param {string[]} options.files  absolute paths that already passed validation
 * @param {{x:number,y:number}} options.anchor  physical-pixel point to open the sheet near
 * @param {string} options.title
 * @returns {Promise<{ok:boolean, copied?:boolean, reason?:string}>}
 */
async function shareFiles({ files, anchor, title }) {
  if (process.platform !== 'win32') return { ok: false, copied: false, reason: 'unsupported' };
  if (!Array.isArray(files) || !files.length) return { ok: false, copied: false, reason: 'no-files' };

  cancelActiveShare();

  let support;
  let listPath;
  try {
    support = ensureSupportFiles();
    listPath = writeList(support.dir, files);
  } catch (error) {
    console.warn('Could not prepare the share helper:', error.message);
    return { ok: false, copied: false, reason: 'prepare-failed' };
  }

  const x = Math.round(Number(anchor?.x));
  const y = Math.round(Number(anchor?.y));

  const outcome = await new Promise(resolve => {
    let settled = false;
    let succeeded = false;
    let stdout = '';
    const finish = result => {
      if (settled) return;
      settled = true;
      succeeded = Boolean(result.ok);
      clearTimeout(timer);
      resolve(result);
    };

    let child;
    try {
      child = spawn(powershellPath(), [
        '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass',
        '-File', support.script,
        '-ListPath', listPath,
        '-NativePath', support.native,
        '-X', String(Number.isFinite(x) ? x : 200),
        '-Y', String(Number.isFinite(y) ? y : 200),
        '-Title', title || 'Share'
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      finish({ ok: false, reason: error.message });
      return;
    }
    activeShare = child;

    const timer = setTimeout(() => {
      finish({ ok: false, reason: 'timeout' });
      try { child.kill(); } catch { /* ignore */ }
    }, SHOW_TIMEOUT_MS);

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      if (/^SHOWN\s*$/m.test(stdout)) finish({ ok: true });
      const failure = /^ERR\s*(.*)$/m.exec(stdout);
      if (failure) finish({ ok: false, reason: failure[1] || 'error' });
    });
    child.on('error', error => finish({ ok: false, reason: error.message }));
    child.on('exit', () => {
      if (activeShare === child) activeShare = null;
      finish({ ok: false, reason: 'exited' });
      // After a successful share the helper is the list file's last user. On
      // failure the list is still needed for the clipboard fallback below.
      if (succeeded) removeQuietly(listPath);
    });
  });

  if (outcome.ok) return { ok: true };

  console.warn('Windows share unavailable:', outcome.reason);
  cancelActiveShare();
  // The helper is gone, so the list is still needed only for the clipboard fallback.
  let copied = false;
  try { copied = await copyListToClipboard(listPath); } catch { copied = false; }
  removeQuietly(listPath);
  return { ok: false, copied, reason: outcome.reason };
}

module.exports = { shareFiles, cancelActiveShare, copyFilesToClipboard, readClipboardFiles };
