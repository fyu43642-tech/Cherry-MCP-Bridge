param([switch]$Initialize)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'credentials'
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if (!(Test-Path -LiteralPath $dir)) {
    if (!$Initialize) { throw 'Credential directory missing' }
    New-Item -ItemType Directory -Path $dir | Out-Null
    $acl = Get-Acl -LiteralPath $dir
    $acl.SetOwner($user)
    $acl.SetAccessRuleProtection($true, $false)
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($user,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    $acl.AddAccessRule($rule)
    Set-Acl -LiteralPath $dir -AclObject $acl
}
foreach ($item in @(Get-Item -Force -LiteralPath $dir) + @(Get-ChildItem -Force -LiteralPath $dir -Recurse)) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point in credential store' }
    $acl = Get-Acl -LiteralPath $item.FullName
    if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]) -ne $user) { throw 'Unexpected owner' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier])) {
        if ($rule.IdentityReference.Value -ne $user.Value) { throw 'Unexpected credential access rule' }
    }
}
'ACL OK'
