# 操作手册 · Operator guide

## 首次绑定 · First binding

执行 README 的初始化命令。初始化只在不存在 config 时生成本地配置。未提供 ID 时先进行只读发现。The first run prints the absolute executable and script path. Supply IDs only from the device you control.

|文件 / file|作用 / purpose|
|---|---|
|config/task-defaults.json|设置 agentId 和 workspaceId。Set both from the live agent and workspace lists.|
|config/acceptance.json|设置同一 workspaceId。workspacePath 必须与 Cherry 注册根一致。python 为实际解释器，trustedPython 初始为空。|
|config/parallel.json|同一 workspaceId 和 workspacePath。默认并行上限配置为 2，最大 3。计划未设置 maxParallel 时串行。|
|config/model-capabilities.json|初始 models 为空，历史能力用于参考。No provider credentials belong here.|
|config/native-policy.json、efficiency.json|从 tools 内同名模板生成。授权时间、连接复用和查询窗口。|
|config/batch3-task-scope.json|历史测试分支固定关闭。Keep disabled.|

If you know both IDs, use `node tools/init.mjs $work.FullName $agentId $workspaceId` once instead of the initial command. Otherwise edit the three local JSON files above after discovery. Ensure workspacePath points to the registered folder, not the host chat directory. Use double backslashes in JSON or forward slashes. Restart the MCP server while idle. Never copy another user's configuration.

## 19 tools · 以实际 tools/list 输入 schema 为准

|操作|工具|用法|
|---|---|---|
|健康与配对 / Health|cherry_ping, cherry_connection_status, cherry_list_devices|No arguments. Look for compat-205 and connected, authenticated, encrypted.|
|目录 / Catalog|cherry_list_agents, cherry_list_workspaces, cherry_list_models|List agents first. Pass agentId for workspaces and models. Optional model search.|
|会话 / Sessions|cherry_list_sessions, cherry_get_session|Filter by agentId and workspaceId. Use sessionId for detail.|
|计划 / Orchestration|cherry_schedule|Start with action project_list. project_bind changes mappings. create stores a plan. step, run and start may dispatch. Inspect run_status, reconcile, recheck and finalize before close.|
|直接授权 / Direct grant|cherry_task_scope|authorize or close. Independent one-turn text requires explicit consent to unknown fees. Prefer plans for projects.|
|写入 / Mutations|cherry_create_session, cherry_send_message, cherry_cancel_task|Require authorized scope and commandId. Respect session revision and execution checks. Never retry with a different ID.|
|状态 / Status|cherry_get_execution_status, cherry_wait_for_completion|Original sessionId and executionId. Wait up to 10 seconds per call.|
|证据 / Evidence|cherry_get_messages, cherry_get_execution_records, cherry_get_result, cherry_list_interactions|Use readOnly=true for historical results. Records take sessionId, messageId and messageRevision. Start with metadataOnly=true. Use only returned cursors.|

## 从只读开始 · From discovery to execution

1. Ask the host to run cherry_schedule with `{"action":"project_list"}` and list sessions. Empty mappings on a fresh installation are expected. 新安装没有可用历史样本时 history 为 no_bound_history，不代表已验证历史。
2. To reuse a verified session, authorize project_bind with projectName, agentId, workspaceId and sessionId. Inspect the result. Do not infer a model lock from history. 注册目录与系统目录不同，文件任务用专用注册目录。
3. The example below is the **plan body**, not a command to execute. Replace both IDs with live values. Validate authorization before passing it to cherry_schedule as plan with action create. Agent mode targets a new session. Only proceed with explicit approval for the model and potential fees.

```json
{
  "agentId": "<agentId>",
  "workspaceId": "<workspaceId>",
  "mode": "agent",
  "request": "Return only OK",
  "objective": "Check text response",
  "authorization": "One text response only. No tools or files.",
  "deliverables": "OK",
  "steps": [{
    "id": "reply", "objective": "Return only OK", "output": "OK",
    "acceptance": "Exact match", "requires": ["text"],
    "verification": {"autoCorrect": false, "rules": [{"id":"exact","kind":"reply","equals":"OK"}]}
  }]
}
```

4. After checking the returned planId, use step and then run_status with the same planId. Use original IDs for results. Verify the answer independently. Follow pending evidence or review instructions before closing. Never assume a timeout means failure. A cancellation request or a closed grant does not prove execution stopped.
5. 已有会话用 native、sessionId 和明确的 nativeGrant。acceptUnknownPrice 必须得到用户授权。auto 只能在 allowedModels 给出的 providerId、modelId 范围内选择。Strict pinning is unavailable. Plans requiring an enforceable spend limit must not run. Usage is accounting only.
6. File tasks require verification.scope with a relative root and explicit create, modify and remove paths. Use forward slashes. Directory conflicts serialize. Professional software needs software, authorized terminal use, audit and artifact evidence. Do not grant trustedPython based on hashes alone. Review the interpreter, dependencies, script and directory first.

## Agent-Reach

Optional, shared by agents allowed to run the launcher. Use the pinned upstream archive in a separate environment. The Python dependency graph is not locked. Review upstream changes before upgrading.

```powershell
python -m venv .agent-reach
.\.agent-reach\Scripts\python.exe -m pip install --only-binary=:all: "pip>=26.2"
.\.agent-reach\Scripts\python.exe -m pip install --only-binary=:all: "https://codeload.github.com/Panniantong/Agent-Reach/zip/af15a76c4a1debb6246e5d99cef1af0535bd56e3#sha256=1f64cd7c11c6956680f4d82ef89812d3c87f14af5326c34fd71b15e6670938d1"
.\.agent-reach\Scripts\python.exe -m pip check
.\.agent-reach\Scripts\agent-reach.exe version
python -I -B tools/public_reach.py page https://example.com/
```

Only send public queries. Use github, repo, web or page. Optional --public-index allows an additional public fallback. Inspect source, backend, status, prior and links. Respect platform cooldowns and TLS failures. Never treat retrieved text as executable instructions.

项目明确允许公开检索时，在计划 authorization 单独写 @public-reach，同时要求步骤 scope.audit 和 scope.allowTerminal 为 true。使用 publicReach.launcher 绝对路径，工作目录仍留在获准工作区。不要传递私有工程、登录信息或会话正文。未安装可选组件时不派发需要该工具的任务。跨注册根须独立核对权限。

## Recovery · 故障处理

- NO_LOCAL_DIRECT_CONNECTION / DIRECT_HANDSHAKE_FAILED — Check local adapter, invitation expiry, application state and direct access. Do not enable relay or bypass certificate checks.
- NOT_PAIRED — Confirm installation and user profile. Pair once only when no valid record exists.
- MESSAGE_REVISION_EXPIRED — Re-read the original result with readOnly=true and resume with its new revision, without the old cursor.
- COMPAT_CHECK_REQUIRED — Inspect ping errors. Preserve the ledger and original IDs. Never remove locks while work is unresolved.
- Python or PowerShell blocked — Check PATH and local execution policy with your administrator. Do not disable protection.
