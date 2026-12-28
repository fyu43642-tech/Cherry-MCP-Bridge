$ErrorActionPreference = 'Stop'
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
& (Join-Path $PSScriptRoot 'secure-store.ps1') -Initialize
Read-Host '请手动截取 Cherry Studio 新邀请的完整二维码到剪贴板，完成后按回车' | Out-Null
$image = Get-Clipboard -Format Image
if (!$image) { throw '剪贴板没有图片' }
$stream = New-Object IO.MemoryStream
try {
    $image.Save($stream,[System.Drawing.Imaging.ImageFormat]::Png)
    [Convert]::ToBase64String($stream.ToArray()) | & (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source (Join-Path $PSScriptRoot 'src\pair-qr.mjs')
} finally {
    $stream.Dispose()
    $image.Dispose()
}
exit $LASTEXITCODE
