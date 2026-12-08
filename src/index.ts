/**
 * The public face of the kernel: what a host imports instead of reaching into
 * `src/`, so the modules behind it stay free to move.
 *
 * A host builds an `Agent` (its own tools, its own persona, its own file
 * system), subscribes to its `AgentEvent`s, and saves conversations through
 * `session`. Everything else — the loop, the SSE parser, the tool files — is
 * this app's own business.
 */

export { Agent, runLoop, trimHistory } from "./agent";
export type { AgentOptions, LoopResult, RunLoopOptions } from "./agent";
export { chat, fetchTransport, readStream, requestBody, retryable } from "./client";
export type { Transport } from "./client";
export { config, refreshConfig, loadEnvFile, mergedEnvironment, parseDotenv, PREFIX } from "./config";
export type { Config } from "./config";
export {
  appRoot,
  dataDirectory,
  modulePath,
  sessionDir,
  setDataRoot,
  workdir,
} from "./paths";
export { createMemoryFs, cleanPath, parentOf, realFs } from "./fs";
export type { DirentLike, FsLike, StatLike } from "./fs";
export {
  append,
  createFileStore,
  createMemoryStore,
  latest,
  list,
  load,
  newSessionId,
  openSession,
  save,
  store,
  titleFor,
} from "./session";
export type {
  SessionEvent,
  SessionEventInput,
  SessionHeader,
  SessionLogStore,
  SessionRecord,
  SessionStats,
  SessionSummary,
  SessionView,
  SessionStore,
  StoredSession,
} from "./session";
export {
  SESSION_FORMAT_VERSION,
  assistantMessage,
  deriveMessages,
  deriveStats,
  deriveUsage,
  encodeEvent,
  foldSession,
  parseEvent,
  planRepair,
  recovered,
  titleSet,
  toolResult,
  usageEvent,
  userMessage,
} from "./session-log";
export { codingTools, runTool, runToolOf, specs, tools } from "./tools";
export { catalogText, discoverSkills, findSkill, skillCatalogLine } from "./skills";
export type { Skill, SkillOptions, SkillRoot, SkillSource } from "./skills";
export {
  activeProvider,
  loadProviders,
  parseProviders,
  providers,
  resolveProvider,
  resetLegacyWarnings,
  setProvidersFile,
} from "./providers";
export type { ProviderConfig, ProviderModel, ProvidersFile, ResolvedProvider } from "./providers";
export {
  credentialRef,
  isCredentialRefName,
  maskCredential,
  normalizeApiKey,
  resolveSecret,
} from "./secrets";
export type {
  ApiKeyCheck,
  ApiKeyRejection,
  CredentialRef,
  RefDescription,
  SecretHit,
  SecretSources,
} from "./secrets";
export {
  credentialsPath,
  describeRef,
  environmentSources,
  loadSecrets,
  parseSecrets,
  renderRef,
  resetSecretsCache,
  resolveRef,
  secretsSnapshot,
  setCredentialsPath,
  setRef,
  unsetRef,
} from "./secrets-file";
export type { SecretsDocument } from "./secrets-file";
export type { Exec, ExecResult, PwshExec, PwshResult, Tool, ToolContext } from "./tools/types";
export type {
  AgentEvent,
  ChatResult,
  Message,
  StreamEvent,
  ToolCall,
  ToolSpec,
  Usage,
} from "./model";
