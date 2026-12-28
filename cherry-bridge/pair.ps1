$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
& (Join-Path $PSScriptRoot 'secure-store.ps1') -Initialize
$secret = Read-Host '粘贴新邀请的 JSON 内容，仅在此本地窗口' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) | & (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source (Join-Path $PSScriptRoot 'src\pair.mjs')
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
    $secret.Dispose()
}
exit $LASTEXITCODE
