# Third-party notices

- [dsh-cherry-bridge](https://github.com/SAXEM1997/dsh-cherry-bridge) v0.7.1, Copyright (c) 2026 SAXEM1997, [MIT](cherry-bridge/licenses/dsh-cherry-bridge-LICENSE). src/text.ts and src/rpc/wsAdapter.ts under cherry-bridge are upstream files. src/rpc/jsonRpcClient.ts is adapted for Node TypeScript loading. The pairing and connection flow also draws on the upstream implementation.
- [Cherry Studio](https://github.com/CherryHQ/cherry-studio) is a separate application distributed under its own AGPL-3.0 terms. No desktop distribution is included. The bridge depends on the separately licensed npm packages @cherrystudio/remote-protocol 0.13.0 and @cherrystudio/remote-transport 0.3.0. Copyright (c) Cherry Studio contributors. [Protocol MIT](cherry-bridge/licenses/remote-protocol-LICENSE) and [transport MIT](cherry-bridge/licenses/remote-transport-LICENSE).
- [Agent-Reach](https://github.com/Panniantong/Agent-Reach/tree/af15a76c4a1debb6246e5d99cef1af0535bd56e3) 1.6.3, MIT, Copyright (c) 2025 Agent Eyes. Optional external CLI installed separately. The Python launcher is part of this project.
- The MCP TypeScript SDK, jsQR, pngjs, ws and Zod are installed from npm. Versions, registry integrity values and declared licenses are in [package-lock.json](cherry-bridge/package-lock.json). No node_modules or bundled third-party binaries are distributed. Preserve dependency notices when redistributing built artifacts.

This community project is independent of the vendors named here. The project license covers original contributions and does not replace upstream terms.
