# SkyeAR.50

**SkyeAR Autonomous Agent v3.1 (Hardened)**

A dual-persona autonomous agent framework designed for resilient task execution with oversight, continuity, and post-audit verification. Part of a broader 120+ module codebase.

---

## Overview

SkyeAR.50 implements a sophisticated **Executor + Observer** pattern that enables:

- **Autonomous Task Execution**: Execute sandbox-isolated commands with structured reasoning
- **Real-time Oversight**: Observer agent validates executor decisions before commitment
- **Code Auditing**: Specialized audit modes for code review and structural analysis
- **Continuity Learning**: Persistent lesson storage and systemic improvement tracking
- **Anti-Pattern Enforcement**: Pre-configured boundary conditions prevent known architectural violations

### Key Features

| Feature | Description |
|---------|-------------|
| **Dual Personas** | Executor (task execution) + Observer (oversight & continuity) |
| **Sandbox Security** | Command allowlist with strict category-based filtering |
| **Audit System** | Pre-read file content, line-number verification, upgrade suggestion |
| **Reflection** | Automatic lesson extraction every N turns |
| **Journal Integration** | Full evidence logging for mission lifecycle |
| **Model Profiles** | Temperature and context tuning for executor/observer/auditor modes |

---

## Architecture

### Core Components

#### SkyeARAgent Class
The main agent orchestrator managing mission execution lifecycle:

```javascript
new SkyeARAgent({
  executorClient,      // LLM client for task execution
  observerClient,      // LLM client for oversight
  sharedJournal,       // Evidence logging system
  marketClock,         // Timestamp provider
  continuityState,     // State persistence
  bootstrapDigest,     // Security seal
  continuityAdapter,   // Optional: lesson storage
  executorModelId,     // Default: "qwen2.5-coder:3b"
  observerModelId,     // Default: "qwen2.5:0.5b"
})
```

### Mission Execution Flow

```
1. executeMission(objective) → #runMission()
2. [Turn Loop]:
   ├─ #runExecutorTurn() → THOUGHT/EXECUTE/FINAL_ANSWER
   ├─ #runObserverTurn() → STATUS (APPROVE/REJECT) + DIRECTIVE
   ├─ #handleReject/Write/Comment() → state mutations
   ├─ #executeSandboxedCommand() → isolated execution
   └─ #runReflection() → every N turns
3. FINAL_ANSWER detected → #verifyAuditFindings() → mission complete
4. Fallback: max turns exceeded → #writeFatalTombstone()
```

### Command Sandbox

**Allowed Commands by Category:**

| Category | Commands |
|----------|----------|
| **READ** | `ls`, `cat`, `grep`, `find`, `wc`, `head`, `tail`, `file`, `cat -n`, `sed -n`, `awk` |
| **CODE** | `node`, `npm run`, `npm test`, `npx` |
| **EDIT** | `sed`, `awk`, `jq` |
| **SYSTEM** | `echo`, `date`, `uptime` |

**Blocked Patterns:** Shell metacharacters (`;`, `&`, `|`, `` ` ``, `$`, `()`, `[]`, `{}`, `<>`) are always rejected.

---

## API

### Public Methods

#### `executeMission(objective, maxTurns = 8)`
Execute a task objective with structured executor/observer loops.

**Parameters:**
- `objective` (string): Task description
- `maxTurns` (number): Maximum turns before timeout

**Returns:** Promise resolving to final answer or verified findings

**Example:**
```javascript
const result = await agent.executeMission(
  "Fix the import in src/config.js",
  maxTurns = 6
);
```

#### `auditMission(filePath, maxTurns = 10)`
Audit a file for structural violations and boundary breaches.

**Parameters:**
- `filePath` (string): Path to file for audit
- `maxTurns` (number): Maximum audit turns

**Returns:** Promise resolving to verified findings or upgrade suggestions

**Example:**
```javascript
const audit = await agent.auditMission("src/core/engine.js");
```

#### `getSkyeStatus()`
Return agent observability snapshot (read-only).

**Returns:**
```javascript
{
  component: "SkyeARAgent",
  executorModel: "qwen2.5-coder:3b",
  observerModel: "qwen2.5:0.5b",
  uptimeMs: 45230,
  healthy: true,
  missions: { totalMissions, successMissions, totalTurns, rejections, sandboxViolations },
  driftScore: 0.15,  // (rejections + violations) / totalTurns
  _ts: 1719041507000
}
```

#### `flush()`
Await pending journal evidence logs before shutdown.

**Returns:** Promise

---

## Configuration & Behavior

### Timeouts

```javascript
COMMAND_TIMEOUT_MS = 180_000      // 3 minutes: sandbox execution
MODEL_TIMEOUT_MS   = 400_000      // 6.67 minutes: LLM generation fallback
JOURNAL_TIMEOUT_MS = 2500         // 2.5 seconds: evidence logging
```

### Model Profiles

```javascript
executor:  { temperature: 0.2,  num_ctx: 2048, num_predict: 2048 }  // precise
observer:  { temperature: 0.1,  num_ctx: 2048, num_predict: 1024 }  // strict
reflector: { temperature: 0.35, num_ctx: 2048, num_predict: 1024 }  // creative
auditor:   { temperature: 0.0,  num_ctx: 4096, num_predict: 1024 }  // deterministic
```

### Reflection & Learning

- **Reflection Cycle:** Every `REFLECT_EVERY_N = 3` turns
- **Lesson Storage:** Continuity adapter persists systemic lessons and anti-patterns
- **Provenance Tracking:** All lessons tagged (EXECUTOR, OBSERVER, REFLECTOR)

---

## Error Handling

### Exception Types

**SkyeARAgentError**
```javascript
new SkyeARAgentError(message, context = null)
```
Base exception for agent failures (missing dependencies, boot seal mismatch, etc.)

**SkyeARSandboxError**
```javascript
new SkyeARSandboxError(cmd, reason)
// reasons: "not_in_allowlist", "timeout", or detailed error message
```
Command execution rejected or timed out.

### Typical Error Scenarios

| Scenario | Error | Resolution |
|----------|-------|-----------|
| Missing dependency | SkyeARAgentError: Missing dependency | Ensure all constructor params are valid |
| Boot seal mismatch | SkyeARAgentError: Boot seal mismatch | Verify continuityState.boot_seal matches bootstrapDigest.seal |
| Command blocked | SkyeARSandboxError: not_in_allowlist | Use only whitelisted commands |
| Execution timeout | SkyeARSandboxError: timeout | Increase COMMAND_TIMEOUT_MS or optimize command |
| Max turns exceeded | SkyeARAgentError: Mission exhausted N turns | Increase maxTurns or simplify objective |
| Empty model response | SkyeARAgentError: Empty model response | Check LLM client connectivity |

---

## Anti-Pattern & Boundary Rules

SkyeAR enforces anti-pattern compliance via `audit_rules.json`:

```json
{
  "anti_pattern": "Bypassing dependency injection by importing global configs without passing through the constructor options.",
  "symptom": "TypeError: Cannot read properties of null (reading 'readWithFallback')",
  "hexagonal_rule": "All external ports must be mapped inside the constructor's options object before calling #init."
}
```

**When audit mode detects violations**, the auditor refuses code changes and logs detailed findings with line references.

---

## Journal Evidence Logging

All mission events are logged via the shared journal:

| Event Type | Trigger | Details |
|------------|---------|---------|
| `skyear_mission_complete` | FINAL_ANSWER + success | objective, turns, lessonsGenerated |
| `skyear_mission_error` | Exception thrown | objective, error message, turn count |
| `skyear_fatal_tombstone` | Max turns exceeded | timeout reason |
| `skyear_agent_cycle` | End of executor/observer turn | turn, latencyMs, outcome, executorDigest |
| `skyear_agent_flush` | Explicit flush() call | timestamp only |

---

## Development & Extension

### Adding Custom Audit Rules

Update `data/audit_rules.json`:

```json
[
  {
    "anti_pattern": "Your anti-pattern description",
    "symptom": "Expected error or symptom",
    "hexagonal_rule": "Recommended fix or architectural rule"
  }
]
```

### Overriding Model Profiles

```javascript
const agent = new SkyeARAgent({
  // ... other options
});

// Modify at instantiation time or fork MODEL_PROFILES in source
```

### Extending Sandbox Commands

Edit `COMMAND_CATEGORIES` to add allowed commands:

```javascript
const COMMAND_CATEGORIES = Object.freeze({
  READ:  ["ls", "cat", /* ... */ ],
  CODE:  ["node", /* ... */ ],
  // Add CUSTOM category
});
```

---

## Example Usage

### Basic Task Execution

```javascript
import { SkyeARAgent } from './SkyeARAgent.js';

const agent = new SkyeARAgent({
  executorClient,
  observerClient,
  sharedJournal,
  marketClock,
  continuityState,
  bootstrapDigest,
});

try {
  const result = await agent.executeMission(
    "Find and list all .js files in src/",
    maxTurns: 4
  );
  console.log("Result:", result);
} catch (err) {
  console.error("Mission failed:", err.message);
}

// Check agent health
const status = agent.getSkyeStatus();
console.log("Drift Score:", status.driftScore);
```

### Audit & Upgrade Suggestion

```javascript
const audit = await agent.auditMission("src/core/trading.js");
console.log("Audit findings:\n", audit);

// For upgrade suggestions, prefix objective with AUDIT_UPGRADE:
const upgrade = await agent.auditMission("AUDIT_UPGRADE: src/utils/parser.js");
```

---

## Observability & Metrics

- **Drift Score**: `(rejections + sandboxViolations) / totalTurns` — Lower is better
- **Success Rate**: `successMissions / totalMissions`
- **Uptime**: Monotonic microsecond-precision uptime
- **Mission Metrics**: Tracks total missions, turns, rejections, sandbox violations

---

## License

Part of the SkyeAR 120+ module ecosystem. See repository root for license details.

---

## Support & Contribution

For issues, questions, or contributions, please open an issue or pull request on the [SkyeAR.50 repository](https://github.com/SkyeARAgent/SkyeAR.50).
