# Puts shortcuts to the program on the desktop and into the Start menu, or takes them away.
param([string] $Program, [switch] $Remove)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
# For tests: one folder instead of the real places.
$places = if ($env:LIVE_STT_SHORTCUTS) { , $env:LIVE_STT_SHORTCUTS } else {
    [Environment]::GetFolderPath('DesktopDirectory'), [Environment]::GetFolderPath('Programs')
}
# WScript.Shell refuses names outside the code page of Windows, for example a Russian
# user name in an English Windows. The interface below takes any.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

[ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellLinkW
{
    void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, IntPtr data, uint flags);
    void GetIDList(out IntPtr list);
    void SetIDList(IntPtr list);
    void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int size);
    void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder folder, int size);
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string folder);
    void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder arguments, int size);
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string arguments);
    void GetHotkey(out short key);
    void SetHotkey(short key);
    void GetShowCmd(out int show);
    void SetShowCmd(int show);
    void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int size, out int index);
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string file, int index);
    void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string file, uint reserved);
    void Resolve(IntPtr window, uint flags);
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
}

public static class Shortcut
{
    static object New() { return Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046"))); }

    public static void Write(string link, string target, string folder, string text)
    {
        object made = New();
        ((IShellLinkW)made).SetPath(target);
        ((IShellLinkW)made).SetWorkingDirectory(folder);
        ((IShellLinkW)made).SetDescription(text);
        ((System.Runtime.InteropServices.ComTypes.IPersistFile)made).Save(link, true);
    }

    public static string Target(string link)
    {
        object made = New();
        ((System.Runtime.InteropServices.ComTypes.IPersistFile)made).Load(link, 0);
        StringBuilder path = new StringBuilder(1024);
        ((IShellLinkW)made).GetPath(path, path.Capacity, IntPtr.Zero, 0);
        return path.ToString();
    }
}
'@
foreach ($place in $places) {
    $file = Join-Path $place 'Pikov LiveSTT.lnk'
    if ($Remove) {
        # Only the shortcuts of this copy of the program.
        if ((Test-Path -LiteralPath $file) -and [Shortcut]::Target($file) -eq $Program) { Remove-Item -LiteralPath $file -Force; Write-Output $file }
        continue
    }
    [Shortcut]::Write($file, $Program, (Split-Path $Program), 'Record a meeting and get its text')
    if ([Shortcut]::Target($file) -ne $Program) { throw "$file does not point to $Program" }
    Write-Output $file
}
