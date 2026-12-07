export {
  buildRegistry,
  discoverInput,
  discoverySteps,
  knownHostsLine,
  operations,
  phpPolicy,
} from './catalog';
export {
  type BackupArtifact,
  type EnvTransform,
  envTransforms,
  readSmallFile,
  streamFile,
} from './catalog/backup';
export {
  type ComparisonReport,
  compareFacts,
  type Difference,
  selectPaths,
} from './catalog/compare';
export { buildTargetEnv, type EnvBuildOptions } from './catalog/restore';
export { results } from './catalog/results';
export type {
  AnyOperation,
  OpContext,
  OperationDefinition,
  OpResult,
  ServerRow,
} from './catalog/types';
export { defineOperation } from './catalog/types';
export {
  latestDiscovery,
  type NewFinding,
  persistDiscovery,
  recomputeServerStatus,
  runDriftScan,
  syncFindings,
} from './discovery';
export { checkApproval } from './engine/approvals';
export { Engine, type EngineDeps, RemoteNotAllowedError } from './engine/engine';
export {
  type CreateRunInput,
  createRun,
  InlineRunner,
  type StepSpec,
  type WorkflowRunner,
} from './engine/runs';
export {
  approvalStep,
  approvalsNeeded,
  diffPlans,
  generatePlan,
  groupMembers,
  type PlanInput,
  type StepDiff,
} from './plan';
export { policiesDir, readPolicy } from './policies';
export {
  latestProfiles,
  type ProfileIssue,
  profileTemplate,
  saveProfileVersion,
  validateProfile,
} from './profiles';
export { Redactor, redact } from './redact';
export { inputHash, loadScript, scriptsDir, sha256 } from './scripts';
export {
  type ExecRequest,
  type ExecResult,
  HostKeyMismatchError,
  type RemoteExecutor,
  type ScannedHostKey,
  SshExecutor,
  shellQuote,
  type Target,
} from './ssh/executor';
export { demoRepoFiles, FakeExecutor } from './ssh/fake-executor';
export * from './ssh/keys';
export { render, templatesDir } from './templates';
