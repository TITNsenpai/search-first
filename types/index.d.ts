/**
 * Official TypeScript Declarations for `search-first-agent` (Zero Runtime Dependencies).
 *
 * Follows strict boundary discipline:
 *   - Discriminated unions over boolean flags (`ContractVerifyItem`, `LinkOrJunctionResult`, `CapabilityDoc`)
 *   - `readonly` by default on returned domain shapes
 *   - `unknown` at untrusted JSON/RPC boundaries (never `any`)
 */

export type CapabilityKind = "skill" | "plugin" | "mcp";
export type AgentTier = "A" | "B" | "C" | "D";
export type ContractStatus = "pass" | "fail" | "unverifiable";
export type ReceiptStatus = "pass" | "fail" | "unverified";
export type ConflictPrecedence = "prefer-self" | "prefer-other" | "unresolved";
export type OutcomeVerdict = "success" | "failure" | "correction";

export declare const SEARCH_FIRST_VERSION: string;
export declare const SEARCH_FIRST_SHORT_VERSION: string;
export declare const INSTALL_MANIFEST_NAME: ".search-first-install.json";
export declare const TIER_C_STANDING_RULE_SNIPPET: string;
export declare const ENGINE_VERIFY_TYPES: ReadonlySet<string>;
export declare const ATTESTED_VERIFY_TYPES: ReadonlySet<string>;
export declare const CONFLICT_PRECEDENCES: ReadonlySet<ConflictPrecedence>;

export interface AgentTierMetadata {
  readonly label: string;
  readonly agents: readonly string[];
  readonly enforced: string;
  readonly instructed: string;
}

export declare const AGENT_CAPABILITY_TIERS: Readonly<Record<AgentTier, AgentTierMetadata>>;

/* ---------------- Discriminated Contract Schema ---------------- */

export type ContractVerifyItem =
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "skill_read";
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "file_exists" | "json_valid";
      readonly path: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "file_matches" | "file_not_matches";
      readonly path: string;
      readonly pattern: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "command_exit_0";
      readonly command: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "command_output_matches";
      readonly command: string;
      readonly pattern: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "engine";
      readonly type: "red_then_green";
      readonly command: string;
      readonly pattern?: string;
      readonly required?: boolean;
    }
  | {
      readonly id: string;
      readonly kind: "attested";
      readonly type: "checklist";
      readonly prompt: string;
      readonly required?: boolean;
    };

export interface ContractConflictClause {
  readonly with: string;
  readonly reason?: string;
  readonly precedence?: ConflictPrecedence;
}

export interface SkillContract {
  readonly version: string;
  readonly precedence?: number;
  readonly triggers?: {
    readonly keywords?: readonly string[];
    readonly file_types?: readonly string[];
    readonly error_patterns?: readonly string[];
    readonly signals?: readonly string[];
  };
  readonly anti_triggers?: {
    readonly keywords?: readonly string[];
    readonly file_types?: readonly string[];
    readonly patterns?: readonly string[];
  };
  readonly requires?: {
    readonly files?: readonly string[];
    readonly tools?: readonly string[];
    readonly permissions?: readonly string[];
    readonly skills?: readonly string[];
  };
  readonly produces?: {
    readonly files?: readonly string[];
    readonly artifacts?: readonly string[];
  };
  readonly verify?: readonly ContractVerifyItem[];
  readonly conflicts?: readonly ContractConflictClause[];
}

export interface ParsedContractResult {
  readonly hasContract: boolean;
  readonly valid: boolean;
  readonly contract: SkillContract | null;
  readonly contractHash: string | null;
  readonly skillHash: string;
  readonly errors: readonly string[];
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
}

export interface ContractCheckResult {
  readonly id: string;
  readonly kind: "engine" | "attested";
  readonly type: string;
  readonly required?: boolean;
  readonly skipped?: boolean;
  readonly status: ContractStatus;
  readonly evidence: string;
}

export interface ContractVerificationReport {
  readonly skillId: string;
  readonly hasContract: boolean;
  readonly status: ContractStatus;
  readonly summary: string;
  readonly skippedCommandCount?: number;
  readonly checks: readonly ContractCheckResult[];
  readonly contractVersion?: string | null;
  readonly contractHash?: string | null;
  readonly skillHash?: string | null;
}

/* ---------------- Indexer & Routing ---------------- */

export interface SkillCapabilityDoc {
  readonly id: string;
  readonly kind?: "skill";
  readonly path: string;
  readonly description: string;
  readonly len: number;
  readonly q?: number;
  readonly workspaceOrigin?: boolean;
  readonly skillKind?: "planning" | "execution";
  readonly profiles?: readonly string[];
  readonly skillHash?: string;
  readonly contract?: SkillContract;
  readonly contractHash?: string;
  readonly contractVersion?: string;
  readonly concepts?: readonly (readonly [string, number])[];
  readonly simhash?: string;
}

export interface NonSkillCapabilityDoc {
  readonly id: string;
  readonly kind: "plugin" | "mcp";
  readonly path: string;
  readonly description: string;
  readonly len: number;
  readonly vendor?: string;
  readonly concepts?: readonly (readonly [string, number])[];
  readonly simhash?: string;
}

export type CapabilityDoc = SkillCapabilityDoc | NonSkillCapabilityDoc;

export interface CapabilityIndex {
  readonly version: string;
  readonly generatedAt: string;
  readonly docCount: number;
  readonly countsByKind: Readonly<Record<string, number>>;
  readonly avgDocLen: number;
  readonly postings: Readonly<Record<string, readonly number[]>>;
  readonly docs: readonly CapabilityDoc[];
  readonly cacheStats?: {
    readonly hits: number;
    readonly misses: number;
  };
  readonly diagnostics?: {
    readonly roots: readonly {
      readonly dir: string;
      readonly scope: string;
      readonly indexed: number;
      readonly duplicates: number;
      readonly blockedSymlinks: number;
      readonly unreadable: number;
    }[];
    readonly blockedTargetDirs: readonly {
      readonly dir: string;
      readonly count: number;
    }[];
    readonly totals: {
      readonly indexed: number;
      readonly duplicates: number;
      readonly blockedSymlinks: number;
      readonly unreadable: number;
    };
  };
}

export interface ScanCapabilitiesOptions {
  homeDir?: string;
  cwd?: string;
  extraDirs?: readonly string[];
  isolated?: boolean;
  includeWorkspace?: boolean;
  includeDiagnostics?: boolean;
  cachePath?: string | null;
  writeCachePaths?: readonly string[] | null;
}

export declare function estimateTokens(text: string): number;
export declare function clipWords(str: string, maxChars?: number): string;
export declare function formatRoutingCapsule(res: unknown, options?: Record<string, unknown>): string;

export declare function scanCapabilities(options?: ScanCapabilitiesOptions): CapabilityIndex;
export declare function scanWorkspaceOverlay(cwd?: string, options?: { globalIds?: ReadonlySet<string> }): CapabilityDoc[];
export declare function buildFastPathMap(
  index: CapabilityIndex,
  options?: { homeDir?: string }
): { readonly version: string; readonly docCount: number; readonly paths: Readonly<Record<string, string>> };
export declare function parseFrontmatter(content: string): {
  readonly name: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly skillKind?: string;
  readonly profiles?: readonly string[];
};
export declare function defaultScanRoots(
  homeDir?: string,
  cwd?: string,
  options?: { includeWorkspace?: boolean }
): { readonly kind: "skill"; readonly scope: string; readonly dir: string }[];
export declare function defaultPluginRoots(homeDir?: string): string[];

export interface MatchCandidate {
  readonly id: string;
  readonly kind: CapabilityKind;
  readonly score: number;
  readonly source: string;
  readonly level?: "SUGGEST" | "WARN" | "BLOCK";
  readonly reason?: string;
  readonly description?: string;
  readonly path?: string | null;
  readonly matched?: readonly string[];
  readonly explanation?: string;
  readonly contractFitScore?: number;
  readonly outcomeDelta?: number;
}

export type RoutingLevel = "NONE" | "SUGGEST" | "WARN" | "BLOCK";
export type RoutingPhase = "SIMPLE_TURN" | "PHASE_1_CLARIFY" | "PHASE_2_EXECUTE";

export type MatchCapabilitiesResult =
  | {
      readonly simpleTurn: true;
      readonly intentMode: "simple";
      readonly suppressedTerms: readonly string[];
      readonly level: "NONE";
      readonly phase: "SIMPLE_TURN";
      readonly candidates: readonly [];
      readonly matchedPlugins: readonly [];
      readonly matchedMcps: readonly [];
      readonly recommendedTools: readonly string[];
      readonly clarification: null;
      readonly playbooks: readonly unknown[];
      readonly guardrails: readonly { readonly id: string; readonly level: string; readonly message: string }[];
      readonly marketplaceHints: readonly unknown[];
      readonly projectType: string;
      readonly latencyMs: number;
    }
  | {
      readonly simpleTurn: false;
      readonly intentMode: string;
      readonly suppressedTerms: readonly string[];
      readonly level: RoutingLevel;
      readonly dominant: boolean;
      readonly phase: Exclude<RoutingPhase, "SIMPLE_TURN">;
      readonly candidates: readonly MatchCandidate[];
      readonly matchedPlugins: readonly MatchCandidate[];
      readonly matchedMcps: readonly MatchCandidate[];
      readonly recommendedTools: readonly string[];
      readonly clarification: { readonly domain: string; readonly questions: readonly unknown[] } | null;
      readonly playbooks: readonly unknown[];
      readonly guardrails: readonly { readonly id: string; readonly level: string; readonly message: string }[];
      readonly marketplaceHints: readonly unknown[];
      readonly projectType: string;
      readonly latencyMs: number;
      readonly subGoals?: readonly string[];
      readonly explanation?: string;
      readonly prunedByContract?: readonly { readonly id: string; readonly excludedBy: string }[];
    };

export declare function matchCapabilities(prompt: string, options?: Record<string, unknown>): MatchCapabilitiesResult;
export declare function splitSubGoals(prompt: string): string[];

/* ---------------- Contracts, Audit Sealing & Evidence Receipts ---------------- */

export declare function parseSkillContract(
  rawContent: string,
  options?: { skillId?: string; filePath?: string }
): ParsedContractResult;
export declare function validateContract(
  contract: unknown,
  options?: { skillId?: string; filePath?: string }
): { readonly valid: boolean; readonly errors: readonly string[]; readonly warnings: readonly { readonly code: string; readonly message: string }[] };
export declare function lintSkillContracts(options?: {
  homeDir?: string;
  cwd?: string;
  dirs?: readonly string[];
  strict?: boolean;
}): {
  readonly ok: boolean;
  readonly totalSkills: number;
  readonly withContract: number;
  readonly contractCoveragePct: string;
  readonly invalidCount: number;
  readonly uncheckableVerifyCount: number;
  readonly antiTriggerCoveragePct: string;
  readonly issues: readonly unknown[];
};
export declare function verifySkillContract(
  skillFileOrDoc: string | { readonly id: string; readonly contract: SkillContract; readonly workspaceOrigin?: boolean },
  options?: {
    skillId?: string;
    cwd?: string;
    auditPath?: string;
    attestations?: Readonly<Record<string, string>>;
    allowCommands?: boolean;
    sandboxInputs?: readonly string[] | null;
    workspaceTrusted?: boolean;
    sinceMs?: number;
    sessionId?: string | null;
    vars?: Readonly<Record<string, string>>;
  }
): ContractVerificationReport;
export declare function arbitrateConflicts(
  loadedSkills: readonly { readonly id: string; readonly contract?: SkillContract | null; readonly rawContent?: string }[],
  options?: { rulesConfig?: unknown }
): {
  readonly resolved: readonly { readonly winner: string; readonly loser: string; readonly reason: string }[];
  readonly unresolved: readonly { readonly skills: readonly [string, string]; readonly reason: string; readonly humanQuestion: string }[];
};
export declare function draftSkillContract(
  rawContent: string,
  options?: {
    skillId?: string;
    filePath?: string;
    maxChecklistItems?: number;
    maxCommands?: number;
    maxPromptChars?: number;
  }
): {
  readonly skillId: string;
  readonly filePath: string | null;
  readonly alreadyHasContract: boolean;
  readonly yamlBlock: string;
  readonly proposedContract: SkillContract;
  readonly validation: { readonly valid: boolean; readonly errors: readonly string[]; readonly warnings: readonly { readonly message: string }[] };
  readonly reviewNotes: readonly string[];
};
export declare function convertProseRulesToSkillContracts(
  rawMarkdown: string,
  options?: {
    filePath?: string | null;
    prefix?: string;
    single?: boolean;
    outDir?: string | null;
    write?: boolean;
    maxChecks?: number;
    includeSkillRead?: boolean;
    requireSkillRead?: boolean;
    suggestChecks?: boolean;
  }
): {
  readonly sourceFile: string | null;
  readonly draftOnly: boolean;
  readonly written: boolean;
  readonly requiresHumanApproval: boolean;
  readonly outDir: string | null;
  readonly writtenFiles: readonly string[];
  readonly skills: readonly {
    readonly skillId: string;
    readonly heading: string;
    readonly targetFile: string | null;
    readonly engineCheckCount: number;
    readonly attestedCheckCount: number;
    readonly totalRulesParsed: number;
    readonly reviewNotes: readonly string[];
    readonly suggestedChecks: readonly { readonly rule: string; readonly category: string; readonly template: string }[];
    readonly proposedContract: SkillContract;
    readonly yamlBlock: string;
    readonly skillMarkdown: string;
    readonly validation: { readonly valid: boolean; readonly errors: readonly string[]; readonly warnings: readonly { readonly message: string }[] };
  }[];
};
export declare function buildTaskState(prompt: string, options?: { cwd?: string; files?: readonly string[]; recentErrors?: readonly string[] }): Record<string, unknown>;
export declare function evaluateContractFit(contract: SkillContract, taskState: Record<string, unknown>): {
  readonly excluded: boolean;
  readonly excludedBy: string | null;
  readonly score: number;
  readonly matchedClauses: readonly string[];
};

export interface AuditIntegrityReport {
  readonly ok: boolean;
  readonly status: "empty" | "sealed" | "legacy-unsigned" | "unsealed" | "tampered";
  readonly sealed: boolean;
  readonly validCount: number;
  readonly unsealedCount: number;
  readonly tamperedCount: number;
  readonly malformedCount: number;
}

export type RedGreenProofResult =
  | {
      readonly status: "pass";
      readonly redExitCode: number | null;
      readonly greenExitCode: 0;
      readonly reason: string;
    }
  | {
      readonly status: "fail" | "unverified";
      readonly reason: string;
    };

export interface EvidenceReceipt {
  readonly status: ReceiptStatus;
  readonly verified: boolean;
  readonly skillsRead: readonly string[];
  readonly missingSkills: readonly string[];
  readonly missingCommands: readonly string[];
  readonly commands: readonly { readonly command: string; readonly exitCode: number | null; readonly ok: boolean | null }[];
  readonly failedCommands: readonly { readonly command: string; readonly exitCode: number | null }[];
  readonly filesChanged: readonly string[];
  readonly notTested: readonly string[];
}

export interface CompletionVerificationReport {
  readonly complete: boolean;
  readonly receipt?: EvidenceReceipt;
  readonly contractResults?: readonly ContractVerificationReport[];
  readonly failedContracts?: readonly string[];
  readonly unverifiableContracts?: readonly string[];
}

export declare function canonicalWorkspacePath(rawCwd: string): string;
export declare function redactSecretsAndPII(input: string): string;
export declare function scanSkillContentSecurity(
  rawContent: string,
  options?: { filePath?: string }
): { readonly category: string; readonly severity: "high" | "medium"; readonly line: number; readonly file: string; readonly snippet: string }[];
export declare function appendAuditEvent(auditPath: string, event: Record<string, unknown>): Record<string, unknown> | null;
export declare function readAuditEvents(
  auditPath: string,
  options?: { limit?: number; sessionId?: string | null; eventType?: string | null }
): Record<string, unknown>[];
export declare function verifyAuditLogIntegrity(auditPath: string): AuditIntegrityReport;
export declare function recordToolObservation(
  auditPath: string,
  observation: {
    toolName?: string;
    command?: string;
    exitCode?: number | null;
    isError?: boolean;
    output?: string;
    filePath?: string;
    cwd?: string;
    sessionId?: string | null;
    source?: string;
  }
): Record<string, unknown> | null;
export declare function recordCompletionEvidence(
  auditPath: string,
  evidence: { type: string; ref: string; ok?: boolean; summary?: string; sessionId?: string | null; cwd?: string; source?: string }
): Record<string, unknown> | null;
export declare function evaluateRedGreenProof(
  events: readonly Record<string, unknown>[],
  command: string,
  options?: { afterIndex?: number; outputPattern?: string | null }
): RedGreenProofResult;
export declare function buildEvidenceReceipt(auditPath: string, options?: Record<string, unknown>): EvidenceReceipt;
export declare function formatEvidenceReceiptMarkdown(receipt: EvidenceReceipt): string;
export declare function verifyCompletionEvidence(auditPath: string, options?: Record<string, unknown>): CompletionVerificationReport;
export declare function trustWorkspace(trustPath: string, cwd: string): { readonly trusted: boolean; readonly hash?: string; readonly skillCount?: number; readonly reason?: string; readonly securityWarnings?: readonly unknown[] };
export declare function untrustWorkspace(trustPath: string, cwd: string): { readonly removed: boolean };
export declare function isWorkspaceTrusted(trustPath: string, cwd: string): boolean;
export declare function issueExactCallApproval(approvalsPath: string, options: { toolName: string; argsOrCommand: unknown; ttlMs?: number }): { readonly hash: string; readonly toolName: string; readonly expiresAt: number };
export declare function listExactCallApprovals(approvalsPath: string): readonly { readonly hash: string; readonly toolName: string; readonly expiresAt: number }[];

/* ---------------- MCP, Installer, Auditor, Doctor & Workflows ---------------- */

export interface JsonRpcRequest {
  readonly jsonrpc?: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: {
    readonly content?: readonly { readonly type: "text"; readonly text: string }[];
    readonly isError?: boolean;
    readonly _meta?: Record<string, unknown>;
    readonly tools?: readonly unknown[];
    readonly [key: string]: unknown;
  };
  readonly error?: { readonly code: number; readonly message: string };
}

export declare function createMcpHandler(options?: {
  homeDir?: string;
  dataDir?: string | null;
  defaultCwd?: string;
  index?: CapabilityIndex | null;
}): (req: JsonRpcRequest) => JsonRpcResponse | null;
export declare function startMcpStdioServer(options?: { homeDir?: string; dataDir?: string | null; defaultCwd?: string }): void;
export declare function rankCapabilities(query: string, index: CapabilityIndex, options?: Record<string, unknown>): CapabilityDoc[];
export declare function confidence(ranked: readonly CapabilityDoc[], byId?: ReadonlyMap<string, unknown> | null): { readonly score: number; readonly ask?: readonly [string, string] };
export declare function resolveDataPaths(options?: { homeDir?: string; cwd?: string; dataDir?: string | null }): string;
export declare function splitEnvSkillDirs(rawValue?: string | null): string[];
export declare function discoverDynamicSkillDirs(homeDir?: string): string[];

export type LinkOrJunctionResult =
  | { readonly ok: true; readonly kind: "symlink" | "junction" | "existing-link" }
  | { readonly ok: false; readonly reason: string };

export interface DetectedAgent {
  readonly id: string;
  readonly tier: AgentTier;
  readonly marker: string;
  readonly skillsDir: string;
  readonly rulesFile: string;
  readonly mcpJson?: string;
  readonly isFallback?: boolean;
  readonly isWorkspace?: boolean;
  readonly isCustom?: boolean;
}

export interface CustomAdapterOptions {
  name?: string;
  skillsDir?: string | null;
  rulesFile?: string | null;
  mcpJson?: string | null;
  homeDir?: string;
  cwd?: string;
}

export declare function buildCustomAdapterSpec(options?: CustomAdapterOptions): DetectedAgent;
export declare function buildWorkspaceAdapterSpec(cwd?: string): DetectedAgent;
export declare function hasActiveWorkspaceInstall(cwd?: string): boolean;
export declare function buildIntegrationDescriptor(options?: {
  repoRoot?: string;
  homeDir?: string;
  cwd?: string;
  dataDir?: string | null;
  serverName?: string;
}): Record<string, unknown>;

export declare function detectAgents(
  homeDir?: string,
  options?: {
    fallbackUnknownToTierC?: boolean;
    onlyAgents?: readonly string[] | null;
    includeInstalled?: boolean;
    cwd?: string | null;
    includeWorkspace?: boolean;
    workspaceOnly?: boolean;
    customAdapters?: readonly (DetectedAgent | CustomAdapterOptions)[];
  }
): DetectedAgent[];
export declare function installAll(options: {
  repoRoot: string;
  homeDir?: string;
  cwd?: string | null;
  dryRun?: boolean;
  onlyAgents?: readonly string[] | null;
  useAbsoluteNode?: boolean;
  fallbackUnknownToTierC?: boolean;
  includeWorkspace?: boolean;
  workspaceOnly?: boolean;
  customAdapters?: readonly (DetectedAgent | CustomAdapterOptions)[];
}): { readonly agents: readonly string[]; readonly agentDetails: readonly { readonly id: string; readonly tier: AgentTier; readonly isFallback: boolean }[]; readonly actions: readonly string[] };
export declare function uninstallAll(options?: {
  homeDir?: string;
  cwd?: string | null;
  includeWorkspace?: boolean;
  workspaceOnly?: boolean;
  dryRun?: boolean;
  exactRestoreNewFiles?: boolean;
}): { readonly agents: readonly string[]; readonly actions: readonly string[] };
export declare function initProject(options: {
  repoRoot: string;
  targetDir?: string;
  dryRun?: boolean;
}): { readonly targetDir: string; readonly actions: readonly string[] };
export declare function linkOrJunctionSkillDir(
  srcDir: string,
  dstDir: string,
  options?: { force?: boolean }
): LinkOrJunctionResult;

export interface DoctorCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export declare function runDoctor(options?: {
  homeDir?: string;
  cwd?: string;
  dataDir?: string | null;
  onlyAgents?: readonly string[] | null;
  workspaceOnly?: boolean;
  customAdapters?: readonly (DetectedAgent | CustomAdapterOptions)[];
}): { readonly healthy: boolean; readonly checks: readonly DoctorCheck[] };

export interface CliDriftFinding {
  readonly code: string;
  readonly command: string;
  readonly flag?: string;
  readonly line: number;
  readonly file?: string;
}

export declare function auditSkillFile(
  filePath: string,
  options?: { slug?: string; fix?: boolean }
): { readonly file: string; readonly ok: boolean; readonly fixed: boolean; readonly defects: readonly string[] };
export declare function auditSkillBundle(
  skillDir: string,
  options?: { maxDepth?: number; strict?: boolean }
): {
  readonly ok: boolean;
  readonly healthy: boolean;
  readonly defects: readonly string[];
  readonly strictWarnings: readonly string[];
  readonly securityFindings: readonly unknown[];
};
export declare function auditAllSkills(options?: {
  homeDir?: string;
  cwd?: string;
  extraDirs?: readonly string[];
  fix?: boolean;
  strict?: boolean;
}): Record<string, unknown>;
export declare function auditGlobalRules(options?: { homeDir?: string; fix?: boolean; version?: string }): {
  readonly healthy: boolean;
  readonly issueCount: number;
  readonly fixedCount: number;
  readonly savedTokensPerTurn: number;
  readonly issues: readonly unknown[];
};
export declare function auditCliInvocationsInMarkdown(
  markdownText: string,
  options?: { filePath?: string | null }
): CliDriftFinding[];

export declare function detectInflectionPoint(
  event: {
    toolName?: string;
    command?: string;
    exitCode?: number | null;
    isError?: boolean;
    output?: string;
    filePath?: string | null;
    phase?: string | null;
  },
  scopeState?: Record<string, unknown>
): { readonly triggerType: "tool_failure" | "domain_shift" | "phase_transition" | "precondition_failure" | null; readonly query?: string; readonly signal?: string };
export declare function evaluateJitEvent(event: Record<string, unknown>, context: Record<string, unknown>): {
  readonly triggered: boolean;
  readonly reason?: string;
  readonly skillId?: string;
  readonly message?: string;
};

export declare function recordOutcomeEvent(outcomesPath: string, event: Record<string, unknown>): Record<string, unknown>;
export declare function readOutcomeEvents(outcomesPath: string, options?: { cwd?: string }): Record<string, unknown>[];
export declare function aggregateSkillOutcomes(outcomesPath: string, options?: { skillId?: string | null; cwd?: string }): Record<string, unknown>;
export declare function recordCorrectionEvalCase(
  feedbackEvalPath: string,
  entry: { prompt: string; wrongPick?: string | null; correctPick: string }
): { readonly added: boolean; readonly reason?: string };
export declare function loadFeedbackEvalCases(feedbackEvalPath: string): Record<string, unknown>[];

export declare function pinSkillVersion(dataDir: string, options: { skillId: string; filePath: string }): Record<string, unknown>;
export declare function verifyPinnedSkills(dataDir: string, options?: { skillId?: string | null }): { readonly ok: boolean; readonly checkedCount: number; readonly intactCount: number; readonly driftedCount: number; readonly missingCount: number; readonly pins: readonly unknown[] };
export declare function rollbackPinnedSkill(dataDir: string, options: { skillId: string; dryRun?: boolean }): Record<string, unknown>;
export declare function listPinnedSkills(dataDir: string): readonly Record<string, unknown>[];
export declare function unpinSkill(dataDir: string, options: { skillId: string }): { readonly ok: boolean };

export declare function buildHandoffPacket(options?: Record<string, unknown>): Record<string, unknown>;
export declare function writeHandoffPacket(outPath: string, packet: Record<string, unknown>): string;

export declare function workflow(action: "plan" | "check" | "next" | "verify" | "fail" | "choose" | "status", opts: Record<string, unknown>, env: { cwd: string; homeDir: string; dir: string; repo?: string }): Record<string, unknown>;
export declare function planRoles(goal: string): [string, string][];
export declare function checkSkills(ids: readonly string[], options: Record<string, unknown>): { readonly compatible: boolean; readonly problems: readonly string[]; readonly order: readonly unknown[] };

export declare function workspaceDigest(cwd: string, dataDir?: string | null): string | null;
export declare function compactInstructions(
  raw: string,
  options?: { query?: string; budget?: number }
): { readonly key: string; readonly text: string; readonly estimated: number; readonly original: number; readonly deferred: number };

export interface AcceleratorStatus {
  readonly available: boolean;
  readonly active: boolean;
  readonly binaryPath: string | null;
  readonly cargoAvailable: boolean;
  readonly version?: string | null;
  readonly threads?: number | null;
  readonly fallback: "node-js";
}

export declare function resolveRustAcceleratorBin(options?: { repoRoot?: string; homeDir?: string }): string | null;
export declare function getAcceleratorStatus(options?: { repoRoot?: string; homeDir?: string }): AcceleratorStatus;
export declare function buildRustAccelerator(options?: { repoRoot?: string; homeDir?: string }): {
  readonly ok: boolean;
  readonly binaryPath: string | null;
  readonly durationMs: number;
  readonly error?: string;
};
export declare function benchmarkAccelerators(options?: {
  cwd?: string;
  dataDir?: string | null;
  repoRoot?: string;
  homeDir?: string;
}): Record<string, unknown>;
