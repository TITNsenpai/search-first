/**
 * Public programmatic ESM SDK entrypoint for `search-first-agent`.
 * Paired with strict zero-dependency TypeScript declarations in `../types/index.d.ts`.
 */

export {
  SEARCH_FIRST_VERSION,
  SEARCH_FIRST_SHORT_VERSION,
  estimateTokens,
  clipWords,
  formatRoutingCapsule
} from "./capsule.mjs";

export {
  scanCapabilities,
  scanWorkspaceOverlay,
  buildFastPathMap,
  parseFrontmatter,
  defaultScanRoots,
  defaultPluginRoots
} from "./indexer.mjs";

export { matchCapabilities, splitSubGoals } from "./matcher.mjs";

export {
  ENGINE_VERIFY_TYPES,
  ATTESTED_VERIFY_TYPES,
  CONFLICT_PRECEDENCES,
  parseSkillContract,
  validateContract,
  lintSkillContracts,
  verifySkillContract,
  arbitrateConflicts,
  draftSkillContract,
  convertProseRulesToSkillContracts,
  buildTaskState,
  evaluateContractFit
} from "./contracts.mjs";

export {
  createMcpHandler,
  startMcpStdioServer,
  rankCapabilities,
  confidence,
  resolveDataPaths
} from "./mcp_server.mjs";

export {
  INSTALL_MANIFEST_NAME,
  AGENT_CAPABILITY_TIERS,
  TIER_C_STANDING_RULE_SNIPPET,
  buildCustomAdapterSpec,
  buildWorkspaceAdapterSpec,
  hasActiveWorkspaceInstall,
  buildIntegrationDescriptor,
  detectAgents,
  installAll,
  uninstallAll,
  initProject,
  linkOrJunctionSkillDir
} from "./installer.mjs";

export { discoverDynamicSkillDirs, splitEnvSkillDirs } from "./recall.mjs";

export { runDoctor } from "./doctor.mjs";

export {
  auditSkillFile,
  auditSkillBundle,
  auditAllSkills,
  auditGlobalRules,
  auditCliInvocationsInMarkdown
} from "./auditor.mjs";

export {
  canonicalWorkspacePath,
  redactSecretsAndPII,
  scanSkillContentSecurity,
  appendAuditEvent,
  readAuditEvents,
  verifyAuditLogIntegrity,
  recordToolObservation,
  recordCompletionEvidence,
  evaluateRedGreenProof,
  buildEvidenceReceipt,
  formatEvidenceReceiptMarkdown,
  verifyCompletionEvidence,
  trustWorkspace,
  untrustWorkspace,
  isWorkspaceTrusted,
  issueExactCallApproval,
  listExactCallApprovals
} from "./security.mjs";

export { detectInflectionPoint, evaluateJitEvent } from "./jit.mjs";

export {
  recordOutcomeEvent,
  readOutcomeEvents,
  aggregateSkillOutcomes,
  recordCorrectionEvalCase,
  loadFeedbackEvalCases
} from "./outcomes.mjs";

export {
  pinSkillVersion,
  verifyPinnedSkills,
  rollbackPinnedSkill,
  listPinnedSkills,
  unpinSkill
} from "./pinning.mjs";

export { buildHandoffPacket, writeHandoffPacket } from "./handoff.mjs";

export { workflow, planRoles, checkSkills } from "./workflow.mjs";

export { workspaceDigest } from "./integrity.mjs";

export { compactInstructions } from "./budget.mjs";

export {
  resolveRustAcceleratorBin,
  getAcceleratorStatus,
  buildRustAccelerator,
  benchmarkAccelerators
} from "./accel.mjs";
