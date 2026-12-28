# Development

Use Windows and a clean private clone. Run the README setup and the unpaired test before pairing. It starts a real STDIO subprocess and creates local identity files. It requires no model. Do not point tests at live sessions or reuse another checkout's ledger.

Keep the 19-tool contract stable. Add offline tests for command identity, authorization, scheduling, directory conflicts and interface changes. Reuse the SDK and official protocol. Keep the controller responsible for technical decisions and review. Prefer existing components and delegate routine implementation only when authorized.

Before submitting, review git diff --cached, git ls-files and file origins. Run gitleaks dir . --redact and gitleaks git . --redact in a clean checkout. Exclude personal data and do not upload raw results. Document which tests ran, what was simulated and what remains unverified. Submit only code you may license under MIT.
