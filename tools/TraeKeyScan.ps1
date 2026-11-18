# Trae CN SQLCipher key scanner.
#
# Finds the 32-byte key Trae's ai-agent process keeps in memory and checks it
# against page 1 of the encrypted database with SQLCipher 4's HMAC. Nothing is
# written; the key is printed for the plugin to cache.
#
# Output lines read by lib/key.mjs:
#   PROGRESS:<percent>:<scannedMB>:<totalMB>
#   KEY:<64 hex chars>
#   PID:<pid>
#   ADDRESS:0x<address>
#   ERROR:<message>
#
# The scan reads only committed, readable memory of the Trae process, on this
# computer. It sends nothing anywhere.

param(
  [Parameter(Mandatory = $true)][string]$DbPath,
  [string]$ProcessName = "Trae CN.exe",
  [int]$TargetPid = 0
)

$ErrorActionPreference = "Stop"

$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

public static class TraeKeyScan
{
    private const int PageSize = 4096;
    private const int SaltSize = 16;
    private const int HmacSize = 64;
    private const int ReserveSize = 80;
    private const int ChunkSize = 4 * 1024 * 1024;
    private const int Overlap = 160;
    private const uint MemCommit = 0x1000;
    private const uint PageGuard = 0x100;
    private const uint PageNoAccess = 0x01;

    [StructLayout(LayoutKind.Sequential)]
    public struct MEMORY_BASIC_INFORMATION
    {
        public IntPtr BaseAddress;
        public IntPtr AllocationBase;
        public uint AllocationProtect;
        public uint Alignment1;
        public IntPtr RegionSize;
        public uint State;
        public uint Protect;
        public uint Type;
        public uint Alignment2;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr VirtualQueryEx(IntPtr process, IntPtr address, out MEMORY_BASIC_INFORMATION info, IntPtr length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    private static bool IsReadable(uint protect)
    {
        if ((protect & PageGuard) != 0) return false;
        uint baseProtect = protect & 0xff;
        if (baseProtect == PageNoAccess) return false;
        return baseProtect == 0x02 || baseProtect == 0x04 || baseProtect == 0x08
            || baseProtect == 0x10 || baseProtect == 0x20 || baseProtect == 0x40
            || baseProtect == 0x80;
    }

    private static bool IsHex(byte b)
    {
        return (b >= (byte)'0' && b <= (byte)'9')
            || (b >= (byte)'a' && b <= (byte)'f')
            || (b >= (byte)'A' && b <= (byte)'F');
    }

    private static bool VerifyKey(byte[] key, byte[] page1)
    {
        try
        {
            byte[] salt = new byte[SaltSize];
            Buffer.BlockCopy(page1, 0, salt, 0, SaltSize);
            byte[] macSalt = new byte[SaltSize];
            for (int i = 0; i < SaltSize; i++) macSalt[i] = (byte)(salt[i] ^ 0x3A);

            byte[] macKey;
            using (var derive = new Rfc2898DeriveBytes(key, macSalt, 2, HashAlgorithmName.SHA512))
                macKey = derive.GetBytes(32);

            int hmacLen = PageSize - ReserveSize + 16 - SaltSize;
            byte[] data = new byte[hmacLen + 4];
            Buffer.BlockCopy(page1, SaltSize, data, 0, hmacLen);
            data[hmacLen] = 1;
            data[hmacLen + 1] = 0;
            data[hmacLen + 2] = 0;
            data[hmacLen + 3] = 0;

            byte[] expected = new byte[HmacSize];
            Buffer.BlockCopy(page1, PageSize - HmacSize, expected, 0, HmacSize);

            using (var hmac = new HMACSHA512(macKey))
            {
                byte[] actual = hmac.ComputeHash(data);
                int diff = 0;
                for (int i = 0; i < HmacSize; i++) diff |= actual[i] ^ expected[i];
                return diff == 0;
            }
        }
        catch
        {
            return false;
        }
    }

    private static byte[] HexToBytes(string hex)
    {
        byte[] bytes = new byte[hex.Length / 2];
        for (int i = 0; i < bytes.Length; i++)
            bytes[i] = Convert.ToByte(hex.Substring(i * 2, 2), 16);
        return bytes;
    }

    private static string ToHex(byte[] bytes)
    {
        StringBuilder sb = new StringBuilder(bytes.Length * 2);
        foreach (byte b in bytes) sb.Append(b.ToString("x2"));
        return sb.ToString();
    }

    private static string TryBytes(byte[] key, byte[] page1)
    {
        if (key == null || key.Length != 32) return null;
        return VerifyKey(key, page1) ? ToHex(key) : null;
    }

    private static string TryBase64(string text, byte[] page1)
    {
        try
        {
            byte[] key = Convert.FromBase64String(text);
            return TryBytes(key, page1);
        }
        catch { return null; }
    }

    private static bool IsBase64(byte b)
    {
        return (b >= (byte)'A' && b <= (byte)'Z')
            || (b >= (byte)'a' && b <= (byte)'z')
            || (b >= (byte)'0' && b <= (byte)'9')
            || b == (byte)'+' || b == (byte)'/' || b == (byte)'=';
    }

    private static string TryCandidate(byte[] candidate, byte[] page1, string saltHex)
    {
        int length = candidate.Length;
        if (length == 96 || (length > 96 && length % 2 == 0))
        {
            // SQLCipher's pragma form: the key followed by its salt
            string salt = Encoding.ASCII.GetString(candidate, length - 32, 32);
            if (!string.Equals(salt, saltHex, StringComparison.OrdinalIgnoreCase)) return null;
        }
        else if (length != 64)
        {
            return null;
        }

        // candidates come as ASCII hex; decode the first 64 chars
        string hex = Encoding.ASCII.GetString(candidate, 0, 64);
        byte[] key;
        try { key = HexToBytes(hex); }
        catch { return null; }

        return TryBytes(key, page1);
    }

    // Scan one buffer for the key. Phases, cheapest first:
    //   1: a 96-char SQLCipher string, key followed by the database's salt
    //   2: a quoted 64-char key (x'…', "…", '…', key=…)
    //   3: the same two, as a UTF-16LE JavaScript string
    private static string ScanBuffer(byte[] buffer, int got, long baseAddress, byte[] page1, string saltHex, int phase, out long hitAddress)
    {
        hitAddress = 0;
        int i = 0;
        while (i < got)
        {
            if (phase == 3)
            {
                // UTF-16LE: a hex character followed by a zero byte
                if (i + 1 < got && buffer[i + 1] == 0 && IsHex(buffer[i]))
                {
                    int j = i;
                    int n = 0;
                    byte[] chars = new byte[(got - i) / 2 + 1];
                    while (j + 1 < got && buffer[j + 1] == 0 && IsHex(buffer[j]))
                    {
                        chars[n++] = buffer[j];
                        j += 2;
                    }
                    if (n == 64 || n == 96 || (n > 96 && n % 2 == 0))
                    {
                        byte[] candidate = new byte[n];
                        Buffer.BlockCopy(chars, 0, candidate, 0, n);
                        string key = TryCandidate(candidate, page1, saltHex);
                        if (key != null) { hitAddress = baseAddress + i; return key; }
                    }
                    i = j;
                    continue;
                }
                i++;
                continue;
            }

            if (!IsHex(buffer[i])) { i++; continue; }
            int end = i;
            while (end < got && IsHex(buffer[end])) end++;
            int len = end - i;

            if (phase == 1 && len >= 96 && len % 2 == 0)
            {
                byte[] candidate = new byte[len];
                Buffer.BlockCopy(buffer, i, candidate, 0, len);
                string key = TryCandidate(candidate, page1, saltHex);
                if (key != null) { hitAddress = baseAddress + i; return key; }
            }
            else if (phase == 2 && len == 64)
            {
                // A bare 64-char run can be any hash in the process; only try
                // one that sits where a key is written: quoted, or after key=.
                bool quoted = (i > 0 && (buffer[i - 1] == (byte)'\'' || buffer[i - 1] == (byte)'"' || buffer[i - 1] == (byte)'=' || buffer[i - 1] == (byte)':'))
                    || (i > 1 && buffer[i - 2] == (byte)'x' && buffer[i - 1] == (byte)'\'')
                    || (end < got && (buffer[end] == (byte)'\'' || buffer[end] == (byte)'"'));
                if (quoted)
                {
                    byte[] candidate = new byte[len];
                    Buffer.BlockCopy(buffer, i, candidate, 0, len);
                    string key = TryCandidate(candidate, page1, saltHex);
                    if (key != null) { hitAddress = baseAddress + i; return key; }
                }
            }
            i = end;
        }
        return null;
    }

    public static string Find(int pid, byte[] page1, string saltHex, int phase)
    {
        IntPtr process = OpenProcess(0x0010 | 0x0400, false, pid);
        if (process == IntPtr.Zero)
            throw new InvalidOperationException("cannot open Trae's process (run magpie at the same privilege as Trae)");

        try
        {
            var regions = new List<KeyValuePair<long, long>>();
            long address = 0;
            long total = 0;
            MEMORY_BASIC_INFORMATION info;
            int infoSize = Marshal.SizeOf(typeof(MEMORY_BASIC_INFORMATION));
            while (address < 0x7FFFFFFFFFFF)
            {
                if (VirtualQueryEx(process, (IntPtr)address, out info, (IntPtr)infoSize) == IntPtr.Zero) break;
                long baseAddress = info.BaseAddress.ToInt64();
                long size = info.RegionSize.ToInt64();
                if (size <= 0) break;
                if (info.State == MemCommit && IsReadable(info.Protect) && size < 500L * 1024 * 1024)
                {
                    regions.Add(new KeyValuePair<long, long>(baseAddress, size));
                    total += size;
                }
                long next = baseAddress + size;
                if (next <= address) break;
                address = next;
            }

            long scanned = 0;
            int lastPercent = -1;
            byte[] buffer = new byte[ChunkSize + Overlap];
            Console.WriteLine("REGIONS:" + pid + ":" + regions.Count + ":" + (total / 1024 / 1024));
            Console.Out.Flush();
            foreach (var region in regions)
            {
                long offset = 0;
                while (offset < region.Value)
                {
                    int want = (int)Math.Min(ChunkSize, region.Value - offset);
                    IntPtr read;
                    bool ok = ReadProcessMemory(process, (IntPtr)(region.Key + offset), buffer, (IntPtr)want, out read);
                    if (ok && read.ToInt64() > 0)
                    {
                        int got = (int)read.ToInt64();
                        long hit;
                        string key = ScanBuffer(buffer, got, region.Key + offset, page1, saltHex, phase, out hit);
                        if (key != null)
                        {
                            Console.WriteLine("KEY:" + key);
                            Console.WriteLine("PID:" + pid);
                            Console.WriteLine("ADDRESS:0x" + hit.ToString("x"));
                            return key;
                        }
                    }
                    offset += want;
                    scanned += want;
                    int percent = total > 0 ? (int)(scanned * 100 / total) : 100;
                    if (percent != lastPercent && (percent % 10 == 0 || percent >= 99))
                    {
                        lastPercent = percent;
                        Console.WriteLine("PROGRESS:" + percent + ":" + (scanned / 1024 / 1024) + ":" + (total / 1024 / 1024));
                    }
                }
            }
            return null;
        }
        finally
        {
            CloseHandle(process);
        }
    }
}
'@

function Write-Progress-Line([long]$scanned, [long]$total) {
  $pct = if ($total -gt 0) { [math]::Floor($scanned * 100 / $total) } else { 100 }
  Write-Output ("PROGRESS:{0}:{1}:{2}" -f $pct, [math]::Floor($scanned / 1MB), [math]::Floor($total / 1MB))
}

function Get-TraePids([string]$name) {
  $base = [System.IO.Path]::GetFileNameWithoutExtension($name)
  $list = @()
  try {
    $list = @(Get-Process -Name $base -ErrorAction Stop)
  } catch {}
  if (-not $list.Count) {
    try {
      $csv = & tasklist /FI ("IMAGENAME eq {0}" -f $name) /FO CSV /NH 2>$null
      foreach ($line in $csv) {
        if ($line -match '^"([^"]+)","(\d+)"') { $list += [pscustomobject]@{ Id = [int]$Matches[2]; ProcessName = $Matches[1] } }
      }
    } catch {}
  }
  return $list
}

function Test-HasAiAgent($process) {
  try {
    foreach ($m in $process.Modules) {
      if ($m.ModuleName -match 'ai_agent') { return $true }
    }
  } catch {}
  try {
    $out = & tasklist /FI ("PID eq {0}" -f $process.Id) /M /FO CSV /NH 2>$null
    return (($out -join "`n") -match 'ai_agent')
  } catch {}
  return $false
}

try {
  if (-not (Test-Path -LiteralPath $DbPath)) {
    Write-Output "ERROR:database not found: $DbPath"
    exit 2
  }

  $page1 = New-Object byte[] 4096
  $share = [System.IO.FileShare]::ReadWrite -bor [System.IO.FileShare]::Delete
  $fs = New-Object System.IO.FileStream($DbPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
  try {
    $read = $fs.Read($page1, 0, 4096)
  } finally { $fs.Dispose() }
  if ($read -lt 16) {
    Write-Output "ERROR:database is too small"
    exit 2
  }
  $saltHex = -join ($page1[0..15] | ForEach-Object { $_.ToString("x2") })

  Add-Type -TypeDefinition $source -Language CSharp | Out-Null

  $candidates = @(Get-TraePids $ProcessName)
  if (-not $candidates.Count) {
    Write-Output ("ERROR:{0} is not running; start Trae CN once so its database key can be read" -f $ProcessName)
    exit 2
  }

  # The new Trae keeps ai-agent inside its "ai" utility process, not a
  # separate ai-agent.exe. Prefer it by its command line, then the AI server,
  # then any process that does report ai_agent.dll, then the largest.
  $ranked = @()
  try {
    $cim = @(Get-CimInstance Win32_Process -Filter ("Name='{0}'" -f $ProcessName) -ErrorAction SilentlyContinue)
    foreach ($c in $cim) {
      $cmd = [string]$c.CommandLine
      $rank = 99
      if ($cmd -match 'crash-reporter-process-type=ai(\s|$)') { $rank = 0 }
      elseif ($cmd -match 'crash-reporter-process-type=ai-server') { $rank = 1 }
      elseif ($cmd -match 'crash-reporter-process-type=libtoolhost') { $rank = 2 }
      if ($rank -lt 99) { $ranked += [pscustomobject]@{ Id = [int]$c.ProcessId; Rank = $rank; WorkingSet64 = 0 } }
    }
  } catch {}

  foreach ($p in $candidates) {
    $mem = 0
    try { $mem = $p.WorkingSet64 } catch {}
    $rank = 50
    if (Test-HasAiAgent $p) { $rank = 3 }
    $ranked += [pscustomobject]@{ Id = [int]$p.Id; Rank = $rank; WorkingSet64 = $mem }
  }
  $ranked = @($ranked | Sort-Object Rank, @{ Expression = { $_.WorkingSet64 }; Descending = $true } | Select-Object -Unique Id)

  if ($TargetPid -gt 0) {
    $chosen = @([pscustomobject]@{ Id = $TargetPid })
  } else {
    # The "ai" process is normally found by its command line and scanned
    # first. If that query is unavailable, the largest twelve cover it on a
    # busy Trae (the AI process is often seventh by memory).
    $chosen = @($ranked | Select-Object -First 12)
  }

  $tried = @()
  foreach ($p in @($chosen)) {
    if (-not $p) { continue }
    if ($tried -contains $p.Id) { continue }
    $tried += $p.Id
    Write-Output ("SCAN:{0}" -f $p.Id)
    try {
      foreach ($phase in @(1, 2, 3)) {
        Write-Output ("PHASE:{0}" -f $phase)
        Write-Output ("PROGRESS:0:0:0")
        $key = [TraeKeyScan]::Find($p.Id, $page1, $saltHex, $phase)
        if ($key) { exit 0 }
      }
    } catch {
      Write-Output ("NOTE:{0}: {1}" -f $p.Id, $_.Exception.Message)
    }
  }

  Write-Output "ERROR:no SQLCipher key was found in Trae's memory; keep Trae CN open and try again"
  exit 2
} catch {
  Write-Output ("ERROR:{0}" -f $_.Exception.Message)
  exit 2
}

