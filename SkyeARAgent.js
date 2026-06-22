/**
 * agent/SkyeARAgent.js — SkyeAR Agent v3.1 (hardened)
 *
 * Dual-persona agent: Executor (task execution) + Observer (oversight + continuity).
 * Includes anti-pattern injection, exact-code quoting, post-audit verification,
 * and pre-read of audit files (no sandbox cat -n needed).
 */

import { spawn } from "child_process";
import { createHash } from "crypto";
import { performance } from "perf_hooks";
import { logger } from "../core/logger.js";

const DEFAULT_MAX_TURNS = 8;
const REFLECT_EVERY_N = 3;
const JOURNAL_TIMEOUT_MS = 2500;
const COMMAND_TIMEOUT_MS = 180_000;           // sandbox execution timeout
const MODEL_TIMEOUT_MS = 400_000;             // LLM generation timeout (fallback)

const PROVENANCE = Object.freeze({
  EXECUTOR: "executor",
  OBSERVER: "observer",
  REFLECTOR: "reflector",
});

export class SkyeARAgentError extends Error {
  constructor(message, context = null) {
    super(message);
    this.name = "SkyeARAgentError";
    this.context = context;
  }
}

export class SkyeARSandboxError extends SkyeARAgentError {
  constructor(cmd, reason) {
    super(`Command rejected: ${cmd}`, { reason });
    this.name = "SkyeARSandboxError";
  }
}

// ==================== SANDBOX COMMAND ALLOWLIST ====================

const COMMAND_CATEGORIES = Object.freeze({
  READ:  ["ls", "cat", "grep", "find", "wc", "head", "tail", "file", "cat -n", "sed -n", "awk"],
  CODE:  ["node", "npm run", "npm test", "npx"],
  EDIT:  ["sed", "awk", "jq"],
  SYSTEM:["echo", "date", "uptime"],
});

function isAllowedCommand(cmd) {
  const trimmed = cmd.trim();
  if (/[;&|`$()[\]{}<>]/.test(trimmed)) return false;
  for (const cat of Object.values(COMMAND_CATEGORIES)) {
    for (const prefix of cat) {
      if (trimmed.startsWith(prefix)) return true;
    }
  }
  return false;
}

// ==================== MODEL PROFILES ====================

const MODEL_PROFILES = Object.freeze({
  executor:  { temperature: 0.2,  num_ctx: 2048, num_predict: 2048 },
  observer:  { temperature: 0.1,  num_ctx: 2048, num_predict: 1024 },
  reflector: { temperature: 0.35, num_ctx: 2048, num_predict: 1024 },
  auditor:   { temperature: 0.0,  num_ctx: 4096, num_predict: 1024 },
});

// ==================== ANTI-PATTERN RULES ====================

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function loadAuditRules() {
  const rulesPath = path.resolve(__dirname, "..", "data", "audit_rules.json");
  try {
    const raw = fs.readFileSync(rulesPath, "utf-8");
    return JSON.parse(raw);
  } catch {
    return [{
      anti_pattern: "Bypassing dependency injection by importing global configs without passing through the constructor options.",
      symptom: "TypeError: Cannot read properties of null (reading 'readWithFallback')",
      hexagonal_rule: "All external ports must be mapped inside the constructor's options object before calling #init.",
    }];
  }
}

function buildBoundaryBlock() {
  const rules = loadAuditRules();
  if (!rules.length) return "";
  let block = "## ABSOLUTE BOUNDARY CONDITION\n";
  block += "The following anti‑patterns must NEVER be introduced. Every fix must comply:\n\n";
  rules.forEach((r, i) => {
    block += `${i + 1}. Anti‑pattern: ${r.anti_pattern}\n`;
    block += `   Symptom: ${r.symptom}\n`;
    block += `   Rule: ${r.hexagonal_rule}\n\n`;
  });
  return block;
}

// ==================== AGENT CLASS ====================

export class SkyeARAgent {
  #executorClient;
  #observerClient;
  #journal;
  #marketClock;
  #continuityAdapter;
  #continuityState;
  #bootstrapDigest;

  #executorModelId;
  #observerModelId;

  #flushPromise = null;
  #startedAtMono = process.hrtime.bigint();

  // Drift / metrics
  #missionMetrics = {
    totalMissions: 0,
    successMissions: 0,
    totalTurns: 0,
    rejections: 0,
    sandboxViolations: 0,
  };

  constructor({
    executorClient,
    observerClient,
    sharedJournal,
    marketClock,
    continuityState,
    bootstrapDigest,
    continuityAdapter = null,
    executorModelId = "qwen2.5-coder:3b",
    observerModelId = "qwen2.5:0.5b",
  }) {
    this.#validateConstructor({ executorClient, observerClient, sharedJournal, marketClock, continuityState, bootstrapDigest });

    this.#executorClient = executorClient;
    this.#observerClient = observerClient;
    this.#journal = sharedJournal;
    this.#marketClock = marketClock;
    this.#continuityAdapter = continuityAdapter;
    this.#continuityState = continuityState;
    this.#bootstrapDigest = bootstrapDigest;
    this.#executorModelId = executorModelId;
    this.#observerModelId = observerModelId;
  }

  #validateConstructor(deps) {
    for (const [key, value] of Object.entries(deps)) {
      if (!value) throw new SkyeARAgentError(`Missing dependency: ${key}`);
    }
    if (deps.continuityState.boot_seal !== deps.bootstrapDigest.seal) {
      throw new SkyeARAgentError("Boot seal mismatch");
    }
  }

  // ====================== PUBLIC MISSION API ======================

  async executeMission(objective, maxTurns = DEFAULT_MAX_TURNS) {
    return this.#runMission(objective, maxTurns, false);
  }

  async auditMission(filePath, maxTurns = 10) {
    return this.#runMission(`AUDIT: ${filePath}`, maxTurns, true);
  }

  // ====================== CORE MISSION LOOP ======================

  async #runMission(objective, maxTurns, isAudit) {
    logger.info(`[SkyeARAgent] Starting mission: ${objective}`);
    const history = [{ role: "USER", content: `OBJECTIVE: ${objective}` }];

    // Pre‑read and inject file content for audits (avoids sandbox delays)
    if (isAudit) {
      const filePath = objective.replace(/^AUDIT(?:_UPGRADE)?:\s*/, "").trim();
      try {
        const raw = fs.readFileSync(path.resolve(process.env.SKYEAR_DIR || path.join(process.cwd()), filePath), "utf-8");
        const lines = raw.split("\n");
        const numbered = lines.slice(0, 200).map((line, i) => `${(i+1).toString().padStart(6, " ")}\t${line}`).join("\n");
        history.push({ role: "USER", content: `TOOL OUTPUT (first 50 lines of ${filePath} with real line numbers):\n${numbered}` });
      } catch (e) {
        logger.warn(`Failed to pre‑read file for audit: ${e.message}`);
      }
    }

    let turn = 1;
    let lessonsGenerated = 0;
    let missionResult = "error";

    try {
      while (turn <= maxTurns) {
        const t0 = performance.now();

        const executorResp = await this.#runExecutorTurn(objective, history, isAudit);
        logger.info(`[Executor Turn ${turn}] ${executorResp.slice(0, 500)}...`);

        const observerResp = await this.#runObserverTurn(objective, history, executorResp);
        logger.info(`[Observer Turn ${turn}] ${observerResp.slice(0, 300)}...`);

        const status = this.#parseSection(observerResp, "STATUS") || "REJECT";
        const directive = this.#parseSection(observerResp, "DIRECTIVE") || observerResp;

        await this.#commitCycle(turn, performance.now() - t0, executorResp, observerResp, status);

        if (status === "REJECT") {
          this.#missionMetrics.rejections++;
          await this.#handleReject(directive);
        } else if (status === "WRITE") {
          await this.#handleWrite(directive);
        } else if (status === "COMMENT") {
          await this.#handleComment(directive);
        }

        if (turn % REFLECT_EVERY_N === 0) {
          const refCount = await Promise.race([this.#runReflection(objective, history, turn), new Promise(r => setTimeout(r, 15000))]);
          lessonsGenerated += refCount;
        }

        const finalAnswer = this.#parseSection(executorResp, "FINAL_ANSWER");
        if (finalAnswer) {
          missionResult = "complete";
          let verified = finalAnswer;
          if (isAudit) {
            const filePath = objective.replace(/^AUDIT(?:_UPGRADE)?:\s*/, "").trim();
            verified = await this.#verifyAuditFindings(finalAnswer, filePath);
          }
          const refCount = await Promise.race([this.#runReflection(objective, history, turn), new Promise(r => setTimeout(r, 15000))]);
          lessonsGenerated += refCount;
          await this.#finalizeSuccess(objective, history, turn, lessonsGenerated, verified);
          this.#missionMetrics.successMissions++;
          return verified;
        }

        const cmd = this.#parseSection(executorResp, "EXECUTE");
        if (cmd && !isAudit) {
          let sandboxSuccess = true;
          const output = await this.#executeSandboxedCommand(cmd).catch(err => {
            sandboxSuccess = false;
            return `ERROR: ${err.message}`;
          });
          if (!sandboxSuccess) this.#missionMetrics.sandboxViolations++;
          history.push({ role: "ASSISTANT", content: executorResp });
          history.push({ role: "USER", content: `TOOL OUTPUT:\n${output}` });
        } else {
          history.push({ role: "ASSISTANT", content: executorResp });
        }

        this.#missionMetrics.totalTurns++;
        turn++;
      }

      missionResult = "timeout";
      await this.#writeFatalTombstone(`Mission timed out after ${maxTurns} turns`);
      throw new SkyeARAgentError(`Mission exhausted ${maxTurns} turns`);
    } catch (err) {
      if (missionResult === "error") {
        await this.#finalizeFailedMission(objective, history, turn, err);
      }
      throw err;
    }
  }

  // ====================== EXECUTOR & OBSERVER TURNS ======================

  async #runExecutorTurn(objective, history, isAudit) {
    const manifest = isAudit
      ? this.#buildAuditorManifest(objective)
      : this.#buildExecutorManifest();
    const profile = isAudit ? MODEL_PROFILES.auditor : MODEL_PROFILES.executor;
    return this.#callModel(this.#executorClient, manifest, history, profile);
  }

  async #runObserverTurn(objective, history, executorResp) {
    const manifest = this.#buildObserverManifest();
    const context = [
      { role: "USER", content: `OBJECTIVE: ${objective}` },
      ...history.slice(-2),
      { role: "USER", content: `LATEST EXECUTOR:\n${executorResp}` },
    ];
    return this.#callModel(this.#observerClient, manifest, context, MODEL_PROFILES.observer);
  }

  async #callModel(client, systemPrompt, context, profile) {
    const messages = [
      { role: "system", content: systemPrompt },
      ...context.map(m => ({
        role: m.role.toLowerCase(),
        content: typeof m.content === "string" ? m.content : m.content[0]?.text ?? "",
      })),
    ];
    const options = { temperature: profile.temperature, num_ctx: profile.num_ctx, num_predict: profile.num_predict };
    const text = await client.chat(messages, options);
    if (!text || text.trim().length === 0) {
      throw new SkyeARAgentError("Empty model response");
    }
    return text;
  }

  // ====================== SANDBOX EXECUTION ======================

  async #executeSandboxedCommand(cmd) {
    if (!isAllowedCommand(cmd)) {
      throw new SkyeARSandboxError(cmd, "not_in_allowlist");
    }
    return new Promise((resolve, reject) => {
      const child = spawn(cmd, { shell: true, detached: true });
      let output = "";
      const timer = setTimeout(() => {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        reject(new SkyeARSandboxError(cmd, "timeout"));
      }, COMMAND_TIMEOUT_MS);
      child.stdout.on("data", d => output += d);
      child.stderr.on("data", d => output += d);
      child.on("close", () => {
        clearTimeout(timer);
        resolve(output || "Command completed with no output.");
      });
      child.on("error", err => {
        clearTimeout(timer);
        reject(new SkyeARSandboxError(cmd, err.message));
      });
    });
  }

  // ====================== PROMPTS ======================

  #buildExecutorManifest() {
    return `You are the SkyeAR Executor. Complete the objective using available tools.
Respond EXACTLY in this format (one action per turn):
THOUGHT: <brief analysis>
EXECUTE: <a single shell command>
or
FINAL_ANSWER: <your final answer>
Rules: One action per turn. Never combine EXECUTE and FINAL_ANSWER.`;
  }

  #buildAuditorManifest(objective) {
    const filePath = objective.replace(/^AUDIT(?:_UPGRADE)?:\s*/, "").trim();
    const isUpgrade = objective.startsWith("AUDIT_UPGRADE:");
    const boundaryBlock = buildBoundaryBlock();
    let prompt = `${boundaryBlock}
You are a strict code auditor for the SkyeAR trading system.
STRICT INSTRUCTIONS: Do NOT suggest adding logging, caching, comments, or basic linting.
Only report structural, architectural boundary violations, atomic persistence gaps, or severe logic flaws.
The file to audit is: ${filePath}

The first 50 lines of the file (with real line numbers) have been provided in the TOOL OUTPUT.
You must NOT execute any commands. Analyze ONLY those lines.`;

    if (isUpgrade) {
      prompt += `

CRITICAL: You must NOT execute any commands. The file content has already been provided.
Propose ONE concrete, safe code improvement for this module. Output a Unified Diff (diff -u) showing the exact change.

Reply EXACTLY in this format (no other text):
FINAL_ANSWER:
UPGRADE: <brief description of the improvement>
\`\`\`diff
--- a/${filePath}
+++ b/${filePath}
@@ ... @@
<your exact diff here>
\`\`\`
If no upgrade is possible from the provided snippet, reply exactly:
FINAL_ANSWER:
NO_UPGRADE`;
    } else if (objective.startsWith("SUGGEST_UPGRADE:")) {
      prompt += `

You are an expert code improver. The first 50 lines of the file (with real line numbers) have already been provided in the TOOL OUTPUT above.
DO NOT open editors, run git commands, or execute any interactive tools.
Analyze the TOOL OUTPUT and propose ONE concrete, safe code improvement.
Output a Unified Diff (diff -u) that makes the improvement.
Respond with:
FINAL_ANSWER:
UPGRADE: <brief description of the improvement>
\`\`\`diff
<unified diff>
\`\`\`
If no improvement is possible from the provided lines, reply: NO_UPGRADE`;
    } else {
      prompt += `

Respond with:
FINAL_ANSWER:
ROLE: <one-sentence summary of the file's role>
FINDING: ${filePath} line <number>: \`<exact code>\` — <description> | SUGGESTION: <fix>
(Repeat for each real issue. Use only line numbers from the provided snippet.)
If no issues exist, reply: NO_ISSUES`;
    }
    return prompt;
  }

  #buildObserverManifest() {
    return `You are the SkyeAR Observer. Evaluate the executor's latest response.
Respond with EXACTLY this format (one line):
STATUS: APPROVE or REJECT
REASON: <one sentence explaining why>
If the executor issued EXECUTE commands or hallucinated, REJECT.
If it produced a valid FINAL_ANSWER with real findings or a diff, APPROVE.`;
  }

  // ====================== AUDIT VERIFICATION ======================

  async #verifyAuditFindings(finalAnswer, filePath) {
    try {
      const raw = fs.readFileSync(path.resolve(process.env.SKYEAR_DIR || path.join(process.cwd()), filePath), "utf-8");
      const fileLines = raw.split("\n");
      const findingRegex = /FINDING:\s*\S+\s+line\s+(\d+):\s*`([^`]*)`/g;
      let match;
      const verifiedFindings = [];
      while ((match = findingRegex.exec(finalAnswer)) !== null) {
        const lineNum = parseInt(match[1], 10);
        const quotedCode = match[2].trim();
        if (lineNum < 1 || lineNum > fileLines.length) continue;
        const actualLine = fileLines[lineNum - 1].trim();
        if (!actualLine.includes(quotedCode)) continue;
        verifiedFindings.push(match[0]);
      }
      if (verifiedFindings.length === 0) return "FINDING: (no verifiable issues)";
      return `ROLE: ${this.#parseSection(finalAnswer, "ROLE") || "No summary"}\n` + verifiedFindings.join("\n");
    } catch (err) {
      logger.error(`Verification failed: ${err.message}`);
      return finalAnswer;
    }
  }

  // ====================== REFLECTION & CONTINUITY ======================

  async #runReflection(objective, history, turn) {
    if (!this.#continuityAdapter) return 0;
    try {
      const manifest = `You are the SkyeAR Reflector. Extract a reusable lesson from the recent executor/observer interaction.
Respond with a single lesson in this format:
LESSON: <specific lesson or anti‑pattern to remember>
UPGRADE: <one concrete code improvement>`;
      const context = history.slice(-4);
      const lesson = await this.#callModel(this.#executorClient, manifest, context, MODEL_PROFILES.reflector);
      const extracted = this.#parseSection(lesson, "LESSON");
      if (extracted) {
        await this.#continuityAdapter.addSystemicLesson({ text: extracted, provenance: PROVENANCE.REFLECTOR });
        return 1;
      }
      return 0;
    } catch (e) {
      logger.warn(`Reflection failed: ${e.message}`);
      return 0;
    }
  }

  async #handleReject(directive) {
    if (this.#continuityAdapter && directive) {
      await this.#continuityAdapter.recordSevereCritique({ directive }).catch(() => {});
    }
  }

  async #handleWrite(directive) {
    if (!this.#continuityAdapter || !directive) return;
    const isUpgrade = /upgrade|refactor|flag|todo/i.test(directive);
    if (isUpgrade) {
      await this.#continuityAdapter.addUpgradeFlag({ text: directive, provenance: PROVENANCE.OBSERVER });
    } else {
      await this.#continuityAdapter.addSystemicLesson({ text: directive, provenance: PROVENANCE.OBSERVER });
    }
  }

  async #handleComment(directive) {
    logger.info(`[Observer COMMENT] ${directive}`);
  }

  async #finalizeSuccess(objective, history, turn, lessons, finalAnswer) {
    await this.#journal.logEvidence({
      type: "skyear_mission_complete",
      objective,
      turns: turn,
      lessonsGenerated: lessons,
      _ts: this.#marketClock.now?.() ?? Date.now(),
    }).catch(() => {});
  }

  async #finalizeFailedMission(objective, history, turn, err) {
    logger.error(`[SkyeARAgent] Mission failed: ${err.message}`);
    await this.#journal.logEvidence({
      type: "skyear_mission_error",
      objective,
      error: err.message,
      turns: turn,
      _ts: this.#marketClock.now?.() ?? Date.now(),
    }).catch(() => {});
  }

  async #writeFatalTombstone(message) {
    await this.#journal.logEvidence({
      type: "skyear_fatal_tombstone",
      message,
      _ts: this.#marketClock.now?.() ?? Date.now(),
    }).catch(() => {});
  }

  #parseSection(text, key) {
    const regex = new RegExp(`${key}:\\s*(.+?)(?=\\n[A-Z_]+:|$)`, "is");
    const match = regex.exec(text);
    return match ? match[1].trim() : null;
  }

  async #commitCycle(turn, latency, executorText, observerText, outcome) {
    await this.#journal.logEvidence({
      type: "skyear_agent_cycle",
      turn,
      latencyMs: Math.round(latency),
      outcome,
      executorDigest: createHash("sha256").update(executorText).digest("hex").slice(0, 16),
    }).catch(() => {});
  }

  // ====================== OBSERVABILITY ======================

  getSkyeStatus() {
    return Object.freeze({
      component: "SkyeARAgent",
      executorModel: this.#executorModelId,
      observerModel: this.#observerModelId,
      uptimeMs: Math.round(Number(process.hrtime.bigint() - this.#startedAtMono) / 1_000_000),
      healthy: !this.#flushPromise,
      missions: { ...this.#missionMetrics },
      driftScore: this.#missionMetrics.totalTurns > 0
        ? (this.#missionMetrics.rejections + this.#missionMetrics.sandboxViolations) / this.#missionMetrics.totalTurns
        : 0,
      _ts: this.#marketClock.now?.() ?? Date.now(),
    });
  }

  async flush() {
    if (this.#flushPromise) return this.#flushPromise;
    this.#flushPromise = this.#journal.logEvidence({
      type: "skyear_agent_flush",
      _ts: this.#marketClock.now?.() ?? Date.now(),
    }).finally(() => { this.#flushPromise = null; });
    return this.#flushPromise;
  }
}
