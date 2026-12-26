# Known Limitations & Honest Engineering Boundaries

1. **User-Mode Windows Containment vs. Hypervisor Isolation**:
   - The local execution sandbox combines isolated Git worktrees, NTFS canonical path/symlink/ADS guards, `shell=False` executable allowlisting, secret-stripped environments, and Win32 Job Objects (process-tree kill, memory cap, process-count cap).
   - **Limitation**: When an allowlisted test runner (`pytest` or `cargo test`) executes code inside the isolated worktree, that test process runs under the current Windows user SID without kernel filesystem virtualization or outbound firewall isolation (unlike a Hyper-V microVM or Linux `mount`/`net` namespace).
   - **Mitigation**: All changes happen in isolated worktrees, `REVIEWER` runs read-only, non-standard commands require explicit human approval, and untrusted third-party repositories should be inspected before running arbitrary test suites.

2. **Single-Node SQLite Concurrency Envelope**:
   - SQLite in WAL mode comfortably handles thousands of telemetry reads/sec and hundreds of sequential event commits/sec for a local workstation control room, but enforces a single concurrent writer per database file.
   - **Upgrade Path**: All SQL queries reside behind `services/control-plane/src/database/` repository interfaces using SQLx, allowing straightforward migration to PostgreSQL if the platform is ever scaled to multi-node cluster deployment.

3. **8 GB Laptop GPU Local Model Capacity**:
   - On an RTX 5060 8 GB VRAM / 16 GB RAM machine, local Ollama models are practically constrained to 2B–9B quantized weights (`qwen2.5-coder:7b`, `qwen3.5:4b`, `qwen3:8b`, `gemma3:latest`) executed sequentially (`max_concurrency = 1`).
   - Deep multi-file architectural refactoring performs markedly better when routed to `gemini-2.5-pro` (when task privacy is `public` or `internal`), reserving local inference for `restricted_local` workloads, fast iterations, and offline fallback.

4. **Cloud Cost Figures Are Estimates**:
   - Gemini API responses report exact token counts (`usage_metadata`) rather than live billing-invoice line items. Cloud USD values displayed in **Models** and **Analytics** are calculated from the configurable per-1M token pricing table and are explicitly labeled **`Est.`** everywhere.
