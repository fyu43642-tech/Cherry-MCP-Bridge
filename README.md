# Cherry MCP Bridge

[English](README.en.md) · [配置与 19 个工具](docs/guide.md) · [安全说明](SECURITY.md) · [开发测试](CONTRIBUTING.md)

**Early Preview · 早期开发预览 0.2.0**

在 Codex 中给出目标，让 Cherry Studio 原生 Agent 在已有项目会话里检索资料、编写代码、运行软件和测试。主控可以查看真实执行记录，核对产物，在原会话继续整改。Bridge 通过同机加密连接传递任务，保留命令标识、会话绑定和执行状态。

## 在 Windows 上验证了什么

|验证环境|实际结果|
|---|---|
|原始开发工程|长期使用中验证了设备配对与认证、原生会话复用、按授权动态选模、同模型与跨模型并行、自动验收与整改、公开检索和按需兼容性自检。|
|原工程专业软件协作|Blender 和 FreeCAD 模型均通过成果检查。Blender 脚本由 Codex 接手修复，FreeCAD 当次文件操作权限验收未通过。|
|独立开源版 · GitHub 干净克隆|完成安装、通用配置初始化、未配对启动、19 项工具发现及本地身份生成。Agent-Reach 通过 Jina 读取公开网页、通过 GitHub API 获取指定仓库。一次关键词搜索遇到临时网络故障。|
|独立开源版 · 离线样本|验证了目录冲突排队、重复命令只查不重发、跨进程状态读取、错误回复触发整改及复验。|

独立版的全新配对、真实模型端到端派发、原生并行与专业软件执行仍待验证。其他操作系统尚未验证。首次使用请选独立测试工作区。


本项目为非官方集成，适用于代码维护、批量文件处理和专业软件协作。

```mermaid
flowchart LR
  C[Codex / MCP host] <-->|stdio| B[Cherry MCP Bridge]
  B <-->|Local WebSocket + Noise XX| S[Cherry Studio]
  S --> A[Native Agent]
  A --> W[Registered workspace]
  A -. optional .-> R[Agent-Reach]
  B --> L[Local ledger]
```

主控选择路线、划分任务、处理复杂问题并独立验收。Bridge 管理配对、会话复用、依赖调度、目录冲突、用量统计与命令去重。原生 Agent 负责检索、编程、运行和常规修复。模型来自用户的实际授权范围。支持并行独立步骤、按证据整改和中断后原命令核查。模型、软件和执行权限由用户管理。

## 在 Windows 上试用

验证环境为 Windows 11、Windows PowerShell 5.1、Node.js 24.15.0、Python 3.12、Cherry Studio 2.2.12 和 Codex 桌面版。使用含 npm 的 Node 24、可在 PATH 调用的 python 和 Git。现有实现依赖 Windows ACL、PowerShell 和同机直连。未验证 macOS、Linux、其他客户端或所有版本组合。

在可写的私人目录运行。示例会在仓库旁新建一个空目录。也可以将初始化参数换成已有独立工作区的绝对路径。请避免云同步目录和真实生产工程。

```powershell
$repo = Read-Host 'Paste the HTTPS clone URL from GitHub Code'
git clone -- $repo Cherry-MCP-Bridge
Set-Location Cherry-MCP-Bridge
npm.cmd ci --prefix cherry-bridge --ignore-scripts --no-audit --no-fund
$work = New-Item -ItemType Directory -Path ../CherryDemo
node tools/init.mjs $work.FullName
node cherry-bridge/test.mjs
```

保存初始化输出的 command 和 args。测试会生成仅属于你的本地身份，尚未配对时连接应为 false。不要在已配对安装中运行测试。

1. 在同机 Cherry Studio 注册上述工作区，选择原生 Agent 和已获授权的模型，开启设备互联的局域网直连。创建新邀请，在本机将完整二维码截图复制到剪贴板。不要上传或同步邀请。
2. 运行下方脚本，在 Cherry 中核对六位码、设备名与申请权限后批准。仅在需要时授予 Agent 会话控制权限。完成后清除含邀请的剪贴板历史。

```powershell
powershell.exe -NoProfile -File .\cherry-bridge\pair-qr.ps1
```

3. 在 Codex 的 MCP 服务器设置添加 STDIO 服务。将初始化输出的 command 填入命令，args 中的单个绝对路径填入参数，环境变量留空。开通后询问“只调用 cherry_ping、cherry_connection_status 和 cherry_list_agents，列出可用 Agent，不派发任务”。
4. 用实际 agentId 查询 cherry_list_workspaces 和 cherry_list_models。按照[配置指南](docs/guide.md)核对目录和工作区 ID，空闲时重载。先用只读操作检查原生会话，再单独批准任务。执行可能产生模型费用。

## 日常使用

- 新需求先查成熟成果、许可与兼容性。可选安装 [Agent-Reach](docs/guide.md#agent-reach)，通过同一脚本查询公开仓库和文档。后续复用已有来源，只交接变化与必要证据。
- 首次调用或关键组件变化时按需自检。查看 cherry_ping.compatibility.errors 和 reloadRequired。若 NOT_PAIRED，先检查当前安装的原配对。若直连失败，检查 Cherry 是否运行、网卡地址及会话授权。遇到未确认命令，查询原标识，禁止直接重发。
- 自检不会运行付费测试。正常消息修订需刷新锚点。启动指纹变化时先确认没有未决任务再重载。运行日志、凭据、配置和输出不得公开。范围检查和资源锁无法替代系统隔离。

后续优先验证全新安装和更多版本组合。详见 [变更记录](CHANGELOG.md)。

采用 [MIT](LICENSE)。感谢 Cherry Studio、dsh-cherry-bridge、MCP SDK 与 Agent-Reach，见[第三方声明](THIRD_PARTY.md)。
