#!/usr/bin/env node
/**
 * Local Multi-Agent Orchestrator for Personal Finance System
 * Executes scoped handoffs from .agents-team/HANDOFFS/<id>.md using:
 *   - Gemini CLI (default when installed & authenticated with Google account)
 *   - Gemini API fallback via GEMINI_API_KEY (Google AI Studio free tier)
 * Enforces real Git worktrees under ../pfs-worktrees/<id> for parallel mode,
 * allowed_files / forbidden_files diff validation, and fast/full gates.
 */

import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const ROOT_DIR = process.cwd();
const HANDOFFS_DIR = path.join(ROOT_DIR, ".agents-team", "HANDOFFS");
const BOARD_PATH = path.join(ROOT_DIR, ".agents-team", "BOARD.md");
const SKILLS_DIR = path.join(ROOT_DIR, ".agents", "skills");
const WORKTREES_BASE = path.resolve(ROOT_DIR, "..", "pfs-worktrees");
const BASE_BRANCH = "develop";

const IS_WIN = process.platform === "win32";
const DEFAULT_API_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

/** Parse CLI arguments. */
function parseArgs(argv) {
  const args = {
    all: false,
    cleanup: false,
    dryRun: false,
    provider: "auto",
    model: DEFAULT_API_MODEL,
    targets: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--all") args.all = true;
    else if (token === "--cleanup") args.cleanup = true;
    else if (token === "--dry-run") args.dryRun = true;
    else if (token === "--provider" && argv[i + 1]) {
      args.provider = argv[++i];
    } else if (token.startsWith("--provider=")) {
      args.provider = token.slice("--provider=".length);
    } else if (token === "--model" && argv[i + 1]) {
      args.model = argv[++i];
    } else if (token.startsWith("--model=")) {
      args.model = token.slice("--model=".length);
    } else if (!token.startsWith("-")) {
      args.targets.push(token);
    }
  }
  return args;
}

/** Normalize Windows/POSIX relative paths. */
function normPath(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

/** Match a relative path against a simple glob pattern (*, **). */
function matchesGlob(filePath, pattern) {
  const normFile = normPath(filePath);
  const normPat = normPath(pattern);
  if (!normPat) return false;
  if (normPat === normFile) return true;
  if (normPat.endsWith("/")) return normFile.startsWith(normPat);

  const escaped = normPat
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`^${escaped}$`).test(normFile);
}

/** Extract a bullet list following a markdown key like `allowed_files:`. */
function extractList(content, key) {
  const lines = content.split(/\r?\n/);
  const keyRegex = new RegExp(`^(?:[-*]\\s*)?(?:\\*\\*)?${key}(?:\\*\\*)?:\\s*(.*)$`, "i");
  const items = [];

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(keyRegex);
    if (!match) continue;

    const inline = match[1].trim().replace(/^`|`$/g, "");
    if (inline && inline !== "[]" && !inline.startsWith("#")) {
      inline.split(",").forEach((part) => {
        const cleaned = part.trim().replace(/^`|`$/g, "").replace(/^['"]|['"]$/g, "");
        if (cleaned) items.push(normPath(cleaned));
      });
    }

    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      const bullet = next.match(/^\s*[-*]\s+`?([^`]+?)`?\s*$/);
      if (bullet) {
        items.push(normPath(bullet[1].trim().replace(/^['"]|['"]$/g, "")));
        continue;
      }
      if (next.trim() === "") break;
      if (!/^\s+/.test(next)) break;
    }
    break;
  }

  return Array.from(new Set(items));
}

/** Extract a scalar field from markdown or frontmatter. */
function extractScalar(content, keys, fallback = "") {
  for (const key of keys) {
    const regex = new RegExp(
      `^(?:[-*]\\s*)?(?:\\*\\*)?${key}(?:\\*\\*)?:\\s*\`?([^\`\\r\\n]+?)\`?\\s*$`,
      "im"
    );
    const match = content.match(regex);
    if (match && match[1]) return match[1].trim();
  }
  return fallback;
}

/** Parse a handoff markdown file. */
function parseHandoff(filePath) {
  const raw = fs.readFileSync(filePath, "utf-8");
  const baseName = path.basename(filePath, ".md");
  const agentId = extractScalar(raw, ["agent_id", "agent", "role"], "");
  const modeRaw = extractScalar(raw, ["mode"], "sequential").toLowerCase();
  const gateRaw = extractScalar(raw, ["gate", "gate level", "gate_level"], "fast").toLowerCase();
  const statusRaw = extractScalar(raw, ["status"], "PENDING").toUpperCase();

  return {
    id: baseName,
    filePath,
    raw,
    agentId,
    mode: modeRaw === "parallel" ? "parallel" : "sequential",
    gate: gateRaw === "full" ? "full" : "fast",
    status: statusRaw,
    allowedFiles: extractList(raw, "allowed_files"),
    forbiddenFiles: extractList(raw, "forbidden_files"),
  };
}

/** Resolve target handoff files. */
function resolveTargets(args) {
  if (!fs.existsSync(HANDOFFS_DIR)) {
    fs.mkdirSync(HANDOFFS_DIR, { recursive: true });
  }

  if (args.all) {
    return fs
      .readdirSync(HANDOFFS_DIR)
      .filter((name) => name.endsWith(".md") && !name.endsWith(".result.md"))
      .map((name) => path.join(HANDOFFS_DIR, name))
      .filter((full) => {
        const resultFile = full.replace(/\.md$/, ".result.md");
        if (fs.existsSync(resultFile)) return false;
        const parsed = parseHandoff(full);
        return parsed.status !== "COMPLETED";
      });
  }

  return args.targets.map((target) => {
    if (fs.existsSync(target)) return path.resolve(target);
    const withMd = target.endsWith(".md") ? target : `${target}.md`;
    const inHandoffs = path.join(HANDOFFS_DIR, withMd);
    if (fs.existsSync(inHandoffs)) return inHandoffs;
    throw new Error(`Handoff not found: ${target} (checked ${inHandoffs})`);
  });
}

/** Load the agent's SKILL.md as system instructions. */
function loadSkillPrompt(agentId) {
  if (!agentId) return "";
  const skillPath = path.join(SKILLS_DIR, agentId, "SKILL.md");
  if (!fs.existsSync(skillPath)) return "";
  return fs.readFileSync(skillPath, "utf-8");
}

/** Run a synchronous command and return output/status. */
function runSync(cmd, cmdArgs, cwd) {
  return spawnSync(cmd, cmdArgs, {
    cwd,
    encoding: "utf-8",
    shell: IS_WIN,
  });
}

/** Run an async command streaming logs and capturing exit code. */
function runAsync(cmd, cmdArgs, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, cmdArgs, {
      cwd,
      shell: IS_WIN,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      resolve({ status: 1, stdout, stderr: `${stderr}\n${err.message}`.trim() });
    });
    child.on("close", (code) => {
      resolve({ status: code ?? 1, stdout, stderr });
    });
  });
}

/** Detect if Gemini CLI is installed. */
function hasGeminiCli() {
  const probe = IS_WIN
    ? spawnSync("where", ["gemini"], { encoding: "utf-8", shell: true })
    : spawnSync("which", ["gemini"], { encoding: "utf-8" });
  return probe.status === 0;
}

/** Invoke Gemini CLI with skill instructions and handoff brief. */
async function invokeGeminiCli(prompt, cwd) {
  return new Promise((resolve) => {
    const child = spawn("gemini", ["-p", "-"], {
      cwd,
      shell: IS_WIN,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      resolve({ ok: false, provider: "gemini-cli", output: "", error: err.message });
    });
    child.on("close", (code) => {
      resolve({
        ok: code === 0,
        provider: "gemini-cli",
        output: stdout.trim(),
        error: code === 0 ? "" : stderr.trim() || `gemini exited with code ${code}`,
      });
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

/** Invoke Gemini REST API directly via native fetch using GEMINI_API_KEY. */
async function invokeGeminiApi(systemPrompt, userPrompt, model) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { ok: false, provider: "gemini-api", output: "", error: "GEMINI_API_KEY is not set." };
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      return {
        ok: false,
        provider: "gemini-api",
        output: "",
        error: `Gemini API HTTP ${response.status}: ${errText.slice(0, 400)}`,
      };
    }

    const data = await response.json();
    const text =
      data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("\n").trim() || "";
    return { ok: true, provider: `gemini-api:${model}`, output: text, error: "" };
  } catch (err) {
    return {
      ok: false,
      provider: "gemini-api",
      output: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Ensure a parallel Git worktree exists off develop. */
function createWorktree(id) {
  fs.mkdirSync(WORKTREES_BASE, { recursive: true });
  const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "-");
  const worktreePath = path.join(WORKTREES_BASE, safeId);
  const branchName = `handoff/${safeId}`;

  if (fs.existsSync(worktreePath)) {
    return { worktreePath, branchName, created: false };
  }

  const addRes = runSync(
    "git",
    ["worktree", "add", "-B", branchName, worktreePath, BASE_BRANCH],
    ROOT_DIR
  );
  if (addRes.status !== 0) {
    throw new Error(`Failed to create worktree ${worktreePath}: ${addRes.stderr || addRes.stdout}`);
  }
  return { worktreePath, branchName, created: true };
}

/** Remove an isolated worktree when --cleanup is passed. */
function cleanupWorktree(worktreePath) {
  if (!worktreePath || !fs.existsSync(worktreePath)) return;
  runSync("git", ["worktree", "remove", "--force", worktreePath], ROOT_DIR);
}

/** Collect modified/untracked files inside cwd and validate against handoff scope. */
function validateDiffScope(cwd, handoff) {
  const diffRes = runSync("git", ["diff", "--name-only"], cwd);
  const untrackedRes = runSync("git", ["ls-files", "--others", "--exclude-standard"], cwd);

  const changed = Array.from(
    new Set(
      `${diffRes.stdout || ""}\n${untrackedRes.stdout || ""}`
        .split(/\r?\n/)
        .map((line) => normPath(line))
        .filter(Boolean)
    )
  );

  const violations = [];
  for (const file of changed) {
    const isForbidden = handoff.forbiddenFiles.some((pat) => matchesGlob(file, pat));
    if (isForbidden) {
      violations.push(`FORBIDDEN: ${file}`);
      continue;
    }
    if (handoff.allowedFiles.length > 0) {
      const isAllowed = handoff.allowedFiles.some((pat) => matchesGlob(file, pat));
      if (!isAllowed) {
        violations.push(`OUT_OF_SCOPE: ${file}`);
      }
    }
  }

  return { changed, violations };
}

/** Execute fast or full verification gate. */
async function runGate(cwd, gateLevel) {
  const steps = [
    { name: "tsc", cmd: "npx", args: ["tsc", "--noEmit"] },
    { name: "lint", cmd: "npm", args: ["run", "lint"] },
  ];
  if (gateLevel === "full") {
    steps.push({ name: "vitest", cmd: "npx", args: ["vitest", "run"] });
    steps.push({ name: "build", cmd: "npm", args: ["run", "build"] });
  }

  const results = [];
  for (const step of steps) {
    const res = await runAsync(step.cmd, step.args, cwd);
    results.push({ name: step.name, exitCode: res.status });
    if (res.status !== 0) {
      return { ok: false, results, failedStep: step.name, error: (res.stderr || res.stdout).slice(0, 600) };
    }
  }
  return { ok: true, results, failedStep: null, error: "" };
}

/** Write handoff result markdown and append concise entry to BOARD.md. */
function writeResultAndBoard(handoff, summary) {
  const resultPath = path.join(HANDOFFS_DIR, `${handoff.id}.result.md`);
  const today = new Date().toISOString().slice(0, 10);
  const gateText = summary.gateResults.map((g) => `${g.name}=${g.exitCode}`).join(", ") || "skipped";

  const body = `# Result: ${handoff.id}

- **Date:** ${today}
- **Agent:** \`${handoff.agentId || "unspecified"}\`
- **Mode:** \`${handoff.mode}\`
- **Provider:** \`${summary.provider}\`
- **Worktree:** \`${summary.cwd}\`
- **Status:** \`${summary.status}\`
- **Gate (${handoff.gate}):** ${gateText}
- **Files Changed:** ${summary.changed.length > 0 ? summary.changed.map((f) => `\`${f}\``).join(", ") : "None"}
- **Scope Violations:** ${summary.violations.length > 0 ? summary.violations.join("; ") : "None"}
${summary.error ? `- **Error:** ${summary.error}\n` : ""}
## Agent Output (excerpt)

${summary.output ? summary.output.slice(0, 1500) : "_No output captured._"}
`;
  fs.writeFileSync(resultPath, body, "utf-8");

  if (fs.existsSync(BOARD_PATH)) {
    const board = fs.readFileSync(BOARD_PATH, "utf-8");
    const entry = `\n### ${today} - ORCHESTRATOR (${handoff.id})\nAgent: \`${handoff.agentId || "unspecified"}\` · Mode: \`${handoff.mode}\` · Gate: \`${handoff.gate}\` (${gateText}) · Status: **${summary.status}** · Result: \`.agents-team/HANDOFFS/${handoff.id}.result.md\`\n`;
    const marker = "# 10. FINAL RELEASE GATE";
    const updated = board.includes(marker)
      ? board.replace(marker, `${entry}\n${marker}`)
      : `${board.trimEnd()}\n${entry}`;
    fs.writeFileSync(BOARD_PATH, updated, "utf-8");
  }
}

/** Execute a single handoff task. */
async function executeHandoff(filePath, args) {
  const handoff = parseHandoff(filePath);
  const skillPrompt = loadSkillPrompt(handoff.agentId);
  const combinedPrompt = [
    skillPrompt ? `# SYSTEM SKILL (${handoff.agentId})\n\n${skillPrompt}` : "",
    `# HANDOFF BRIEF (${handoff.id})\n\n${handoff.raw}`,
    "Follow allowed_files and forbidden_files strictly. Stay on develop (never push/merge to main).",
  ]
    .filter(Boolean)
    .join("\n\n---\n\n");

  if (args.dryRun) {
    console.log(
      `[DRY-RUN] ${handoff.id} | agent=${handoff.agentId || "none"} | mode=${handoff.mode} | gate=${handoff.gate} | allowed=${handoff.allowedFiles.length} | forbidden=${handoff.forbiddenFiles.length}`
    );
    return { ok: true, id: handoff.id };
  }

  let cwd = ROOT_DIR;
  let worktreePath = null;
  if (handoff.mode === "parallel") {
    const wt = createWorktree(handoff.id);
    cwd = wt.worktreePath;
    worktreePath = wt.worktreePath;
  }

  let agentRes = { ok: false, provider: "none", output: "", error: "No Gemini provider available." };
  const cliAvailable = hasGeminiCli();

  if (args.provider === "cli" || (args.provider === "auto" && cliAvailable)) {
    agentRes = await invokeGeminiCli(combinedPrompt, cwd);
    if (!agentRes.ok && args.provider === "auto" && process.env.GEMINI_API_KEY) {
      agentRes = await invokeGeminiApi(skillPrompt, handoff.raw, args.model);
    }
  } else if (args.provider === "api" || (args.provider === "auto" && process.env.GEMINI_API_KEY)) {
    agentRes = await invokeGeminiApi(skillPrompt, handoff.raw, args.model);
  }

  const scope = validateDiffScope(cwd, handoff);
  let gateRes = { ok: false, results: [], failedStep: null, error: "" };
  let status = "COMPLETED";
  let finalError = agentRes.error;

  if (!agentRes.ok) {
    status = "FAILED";
  } else if (scope.violations.length > 0) {
    status = "BLOCKED";
    finalError = `Scope violation detected: ${scope.violations.join(", ")}`;
  } else {
    gateRes = await runGate(cwd, handoff.gate);
    if (!gateRes.ok) {
      status = "FAILED";
      finalError = `Gate step "${gateRes.failedStep}" failed: ${gateRes.error}`;
    }
  }

  writeResultAndBoard(handoff, {
    provider: agentRes.provider,
    cwd,
    status,
    changed: scope.changed,
    violations: scope.violations,
    gateResults: gateRes.results,
    output: agentRes.output,
    error: finalError,
  });

  if (args.cleanup && worktreePath) {
    cleanupWorktree(worktreePath);
  }

  console.log(`[${status}] ${handoff.id} (${agentRes.provider}) -> .agents-team/HANDOFFS/${handoff.id}.result.md`);
  return { ok: status === "COMPLETED", id: handoff.id };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.all && args.targets.length === 0) {
    console.error("Usage: npm run orchestrate -- <handoff-file-or-id> | --all [--cleanup] [--provider cli|api|auto] [--dry-run]");
    process.exit(1);
  }

  const targetFiles = resolveTargets(args);
  if (targetFiles.length === 0) {
    console.log("No pending handoffs found.");
    return;
  }

  const parallel = [];
  const sequential = [];
  for (const file of targetFiles) {
    const parsed = parseHandoff(file);
    if (parsed.mode === "parallel") parallel.push(file);
    else sequential.push(file);
  }

  let hasFailure = false;

  if (parallel.length > 0) {
    const results = await Promise.all(parallel.map((f) => executeHandoff(f, args)));
    if (results.some((r) => !r.ok)) hasFailure = true;
  }

  for (const file of sequential) {
    const res = await executeHandoff(file, args);
    if (!res.ok) {
      hasFailure = true;
      break;
    }
  }

  if (hasFailure) process.exit(1);
}

main().catch((err) => {
  console.error("Orchestrator error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
