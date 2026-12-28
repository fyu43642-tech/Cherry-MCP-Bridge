# Security / 安全

Use a private local checkout on Windows. The credential directory has a Windows ACL check. Logs, session evidence, configuration, screenshots and workspaces can contain private data. Never publish them or stage runtime files. Keep clipboard history and sync off while pairing. Revoke lost devices in Cherry Studio.

Only same-machine direct endpoints matching a local interface are accepted. No relay is required. Do not expose this STDIO server over a network. Native tools use the permissions of their host. A scope, audit trail, snapshot, file digest or directory lock cannot sandbox a tool or reliably detect every intermediate change. Prefer least privilege, disposable workspaces and explicit authorization.

Public search can disclose queries to third parties. Never send secrets. Treat web results as untrusted. Model calls may incur costs. There is no guaranteed per-request spend ceiling.

Report suspected vulnerabilities privately to the maintainer via GitHub private vulnerability reporting if enabled. Otherwise open a minimal issue requesting a private channel without exploit details, credentials or personal data. No response time is guaranteed.

请在 Cherry 中撤销遗失设备，保留原命令供核查。不要在公开 issue 粘贴日志、二维码、会话和个人路径。
