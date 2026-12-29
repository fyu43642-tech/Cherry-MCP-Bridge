# Cherry MCP Bridge

[中文](README.md) · [Configuration and tools](docs/guide.md) · [Security](SECURITY.md) · [Testing](CONTRIBUTING.md)

**Early Preview 0.2.0**

Give Codex a goal and let native Cherry Studio agents research, write code, run desktop software and test in existing project sessions. The controller can review execution records, inspect artifacts and request corrections in the same session. The bridge uses an encrypted same-machine connection and preserves command IDs, session bindings and task state.

## What has been tested on Windows

|Environment|Evidence|
|---|---|
|Original development installation|Long-term use covered pairing and authentication, session reuse, dynamic selection among authorized models, same-model and cross-model parallel runs, acceptance checks, corrections, public retrieval and on-demand compatibility checks.|
|Desktop applications in the development installation|Blender and FreeCAD models passed artifact inspection. Codex took over the Blender script repair. The FreeCAD run failed its file-permission review.|
|Standalone GitHub clone|Installation, local configuration, unpaired startup, discovery of all 19 tools and local identity creation passed. Agent-Reach read a public page through Jina and retrieved a specific repository via the GitHub API. A keyword search encountered a transient network failure.|
|Standalone offline tests|Overlapping folders queued correctly. Repeated commands used lookup instead of resending. A second process read persisted state. A wrong reply triggered correction and passed after a corrected sample.|

Fresh pairing, end-to-end model execution, live parallel runs and desktop application tasks on the standalone edition still need verification. Other operating systems are untested. Start with a dedicated test workspace.


This unofficial integration supports code maintenance, batch file processing and desktop application workflows.

```mermaid
flowchart LR
  C[Codex / MCP host] <-->|stdio| B[Cherry MCP Bridge]
  B <-->|Local WebSocket + Noise XX| S[Cherry Studio]
  S --> A[Native Agent]
  A --> W[Registered workspace]
  A -. optional .-> R[Agent-Reach]
  B --> L[Local ledger]
```

Codex owns architecture, decisions, delegation and independent review. The bridge handles device pairing, model selection within authorization, session reuse, serial or parallel dependencies, directory conflicts, durable command IDs and evidence-based corrections. Native agents research, implement, run and repair. Providers and models are user choices.

## Windows quick start

Development environment: Windows 11, Windows PowerShell 5.1, Node 24.15.0 with npm, Python 3.12 on PATH, Git, Cherry Studio 2.2.12 and Codex desktop. Windows ACLs, PowerShell and a same-machine direct endpoint are required. Other platforms and version combinations are unverified.

Use a private, writable folder outside synced or production workspaces. This example creates a fresh sibling directory. You can supply an existing dedicated workspace's absolute path instead.

```powershell
$repo = Read-Host 'Paste the HTTPS clone URL from GitHub Code'
git clone -- $repo Cherry-MCP-Bridge
Set-Location Cherry-MCP-Bridge
npm.cmd ci --prefix cherry-bridge --ignore-scripts --no-audit --no-fund
$work = New-Item -ItemType Directory -Path ../CherryDemo
node tools/init.mjs $work.FullName
node cherry-bridge/test.mjs
```

Keep the printed command and args. The test creates a local device identity. An unpaired connection should be false. Never run the test on a paired installation.

1. Register the workspace in Cherry Studio, select an agent and authorized model, enable LAN direct access and create a fresh device invitation. Copy the full QR image locally with clipboard sync disabled.
2. Run the helper below. Match the six digits, device name and requested privileges in Cherry before approving. Grant agent-session control only when appropriate. Clear invitation data from clipboard history afterwards.

```powershell
powershell.exe -NoProfile -File .\cherry-bridge\pair-qr.ps1
```

3. Add a STDIO MCP server in Codex settings. Use the printed command and the single absolute script path from args. No environment overrides are needed. Ask Codex to call only cherry_ping, cherry_connection_status and cherry_list_agents without dispatching work.
4. Query cherry_list_workspaces and cherry_list_models with the returned agentId. Verify the local folder and bind IDs using the [guide](docs/guide.md). Reload when idle. Inspect existing sessions before authorizing any execution. Model calls can cost money.

## Operations

Search for reusable work first and review licensing and compatibility. Optional [Agent-Reach](docs/guide.md#agent-reach) provides shared public search with fallback. Reuse prior results and send incremental evidence.

First use and component changes trigger read-only checks. Inspect cherry_ping.compatibility.errors and reloadRequired. For NOT_PAIRED verify your local pairing first. For direct connection failures check the running app, local adapter and permissions. Refresh revised history anchors. Reconcile uncertain commands by original ID before further work. Reload changed code only when idle. Keep credentials, logs and work products private. Directory locks provide coordination, not OS isolation.

Future work prioritizes fresh installs and broader compatibility tests. See [changes](CHANGELOG.md).

[MIT](LICENSE). Thanks to Cherry Studio, dsh-cherry-bridge, the MCP SDK and Agent-Reach. See [third-party notices](THIRD_PARTY.md).
