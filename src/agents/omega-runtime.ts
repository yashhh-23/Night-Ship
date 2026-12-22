/**
 * Real `@future-agi/omega-core` runtime integration for Night-Ship (M2).
 * Registers the three Night-Ship roles (Planner, Investigator, Verifier)
 * inside Omega and executes auditable, structured handoffs.
 */
import {
  createOmega,
  InMemoryMemoryStore,
  agent,
  tool,
  defineWorkflow,
  inputStep,
  agentStep,
  toolStep,
  outputStep,
  workflowEdge,
  echoModel,
  chatCompletionsModel,
  createWorkflowCheckpointer,
} from '@future-agi/omega-core';
import { FileWorkflowRunStore } from '@future-agi/omega-core/workflow-runs';

export type OmegaProviderMode = 'echo' | 'groq' | 'gemini';
export type OmegaRoleId = 'planner' | 'investigator' | 'verifier';

export interface OmegaCrewReceipt {
  engine: 'omega-core';
  providerMode: OmegaProviderMode | 'custom';
  modelId: string;
  workflowId: string;
  workflowRunId: string;
  traceId: string;
  stepId: string;
  runtimeRunId: string;
  runtimeTraceId: string | null;
  agentId: OmegaRoleId;
  status: 'succeeded';
  checkpointCount: number;
  summary: string;
}

export class OmegaConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OmegaConfigurationError';
  }
}

export class OmegaExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OmegaExecutionError';
  }
}

export class OmegaHandoffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OmegaHandoffError';
  }
}

export interface ResolveProviderOptions {
  providerMode?: OmegaProviderMode;
  model?: string;
  provider?: any;
  env?: Record<string, string | undefined>;
  maxModelCalls?: number;
}

export function resolveOmegaProvider(options: ResolveProviderOptions = {}) {
  const mode = options.providerMode ?? 'echo';
  const env = options.env ?? process.env;

  if (options.provider) {
    return {
      provider: options.provider,
      providerMode: 'custom' as const,
      modelId: options.model ?? options.provider.id ?? 'custom',
    };
  }

  if (mode === 'groq') {
    const apiKey = env.GROQ_API_KEY;
    if (!apiKey) {
      throw new OmegaConfigurationError('Missing required GROQ_API_KEY for groq provider mode.');
    }
    const modelId = options.model ?? 'llama-3.1-8b-instant';
    const rawModel = chatCompletionsModel({
      id: 'groq',
      model: modelId,
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey,
    });
    return { provider: wrapModelCalls(rawModel, options.maxModelCalls), providerMode: 'groq' as const, modelId };
  }

  if (mode === 'gemini') {
    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new OmegaConfigurationError('Missing required GEMINI_API_KEY for gemini provider mode.');
    }
    const modelId = options.model ?? 'gemini-2.5-flash';
    const rawModel = chatCompletionsModel({
      id: 'gemini',
      model: modelId,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
      apiKey,
    });
    return { provider: wrapModelCalls(rawModel, options.maxModelCalls), providerMode: 'gemini' as const, modelId };
  }

  const modelId = options.model ?? 'echo';
  const rawModel = echoModel('echo');
  return { provider: wrapModelCalls(rawModel, options.maxModelCalls), providerMode: 'echo' as const, modelId };
}

function wrapModelCalls(model: any, maxCalls?: number) {
  if (!maxCalls) return model;
  let calls = 0;
  return {
    ...model,
    id: model.id,
    supports: model.supports,
    billing: model.billing,
    billingSource: model.billingSource,
    honorsMaxOutputTokens: model.honorsMaxOutputTokens,
    smokeContract: model.smokeContract,
    hardBudget: model.hardBudget,
    async generate(prompt: any, options: any) {
      calls += 1;
      if (calls > maxCalls) {
        throw new OmegaExecutionError(`Maximum model calls exceeded: ${calls} > ${maxCalls}`);
      }
      return model.generate(prompt, options);
    },
  };
}

export interface CreateNightShipOmegaOptions extends ResolveProviderOptions {
  checkpointFile?: string;
  toolsHandlers?: {
    planCatalog?: (input: any) => Promise<any> | any;
    replayCase?: (input: any) => Promise<any> | any;
    investigateCase?: (input: any) => Promise<any> | any;
    verifyCase?: (input: any) => Promise<any> | any;
  };
}

export function createNightShipOmega(options: CreateNightShipOmegaOptions = {}) {
  const { provider, providerMode, modelId } = resolveOmegaProvider(options);

  const planner = agent({
    id: 'planner',
    name: 'Night-Ship Planner',
    instructions:
      'Prioritize delivery compatibility replay scenarios (legacy V1, current V2, lost-ack retry, conflict rejection). Always preserve mandatory deterministic controls.',
    model: modelId,
    tools: [],
  });

  const investigator = agent({
    id: 'investigator',
    name: 'Night-Ship Investigator',
    instructions:
      'Inspect confirmed mismatches between expected intent and fresh SQLite reads. Group duplicate failures by causeKey and propose repair only for allowed domain paths.',
    model: modelId,
    tools: [],
  });

  const verifier = agent({
    id: 'verifier',
    name: 'Night-Ship Verifier',
    instructions:
      'Verify fresh-connection evidence, sentinel order integrity, and exact-SHA CI/SonarQube gates before returning clear or hold.',
    model: modelId,
    tools: [],
  });

  const handlers = options.toolsHandlers ?? {};

  const planCatalogTool = tool({
    name: 'planCatalog',
    description: 'Build validated evaluation plan from catalog',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    execute: async (input: any) => (handlers.planCatalog ? handlers.planCatalog(input) : { orderedCaseIds: [] }),
  });

  const replayCaseTool = tool({
    name: 'replayCase',
    description: 'Execute scenario replay and produce finding',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    execute: async (input: any) => (handlers.replayCase ? handlers.replayCase(input) : { finding: 'pass' }),
  });

  const investigateCaseTool = tool({
    name: 'investigateCase',
    description: 'Investigate replay result and triage root cause',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    execute: async (input: any, context: any) => {
      const res = handlers.investigateCase ? handlers.investigateCase(input, context) : { reportCase: input, investigation: null };
      return res;
    },
  });

  const verifyCaseTool = tool({
    name: 'verifyCase',
    description: 'Verify evidence and make final decision',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    execute: async (input: any, context: any) => {
      const res = handlers.verifyCase ? handlers.verifyCase(input, context) : { decision: 'clear', caseId: input?.reportCase?.id ?? 'case', missingEvidence: [], summary: 'ok' };
      return res;
    },
  });

  const tools = {
    planCatalog: planCatalogTool,
    replayCase: replayCaseTool,
    investigateCase: investigateCaseTool,
    verifyCase: verifyCaseTool,
  };

  const app = createOmega({
    providers: [provider],
    tools: [planCatalogTool, replayCaseTool, investigateCaseTool, verifyCaseTool],
    agents: [planner, investigator, verifier],
    defaultAgent: 'planner',
    memory: new InMemoryMemoryStore(),
    maxTurns: 1,
  });

  let checkpointer: any;
  if (options.checkpointFile) {
    checkpointer = createWorkflowCheckpointer({
      store: new FileWorkflowRunStore(options.checkpointFile),
      durability: 'sync',
    });
  }

  return {
    app,
    agents: { planner, investigator, verifier },
    tools,
    providerMode,
    modelId,
    checkpointer,
  };
}

export function buildPlannerWorkflow(agents: any, tools: any) {
  return defineWorkflow({
    id: 'planner-workflow',
    name: 'Night-Ship Planner Workflow',
    steps: [
      inputStep('input'),
      toolStep('plan_tool', tools.planCatalog),
      outputStep('final', { inputFrom: 'nodes.plan_tool.content' }),
      agentStep('planner_agent', agents.planner, {
        input: 'Plan compatibility replay batch using upstream output: {{nodes.plan_tool.content}}',
      }),
    ],
    edges: [
      workflowEdge('input', 'plan_tool'),
      workflowEdge('plan_tool', 'planner_agent'),
      workflowEdge('planner_agent', 'final'),
    ],
  });
}

export function buildCaseWorkflow(agents: any, tools: any) {
  return defineWorkflow({
    id: 'case-workflow',
    name: 'Night-Ship Case Workflow',
    steps: [
      inputStep('input'),
      toolStep('replay_tool', tools.replayCase),
      toolStep('investigator_tool', tools.investigateCase, { inputFrom: 'nodes.replay_tool.content' }),
      agentStep('investigator_agent', agents.investigator, {
        input: 'Investigate upstream replay result and triage: {{nodes.investigator_tool.content}}',
      }),
      toolStep('verifier_tool', tools.verifyCase, { inputFrom: 'nodes.investigator_tool.content' }),
      agentStep('verifier_agent', agents.verifier, {
        input: 'Verify upstream evidence and decision: {{nodes.verifier_tool.content}}',
      }),
      outputStep('final', { inputFrom: 'nodes.verifier_tool.content' }),
    ],
    edges: [
      workflowEdge('input', 'replay_tool'),
      workflowEdge('replay_tool', 'investigator_tool'),
      workflowEdge('investigator_tool', 'investigator_agent'),
      workflowEdge('investigator_agent', 'verifier_tool'),
      workflowEdge('verifier_tool', 'verifier_agent'),
      workflowEdge('verifier_agent', 'final'),
    ],
  });
}

export function extractOmegaReceipt(
  workflowRun: any,
  stepId: string,
  agentId: OmegaRoleId,
  meta: { providerMode: OmegaProviderMode | 'custom'; modelId: string; workflowId: string },
): OmegaCrewReceipt {
  if (workflowRun.status !== 'succeeded') {
    throw new OmegaExecutionError(`Workflow run ${workflowRun.id} failed or did not succeed (status: ${workflowRun.status})`);
  }

  const steps = workflowRun.steps ?? workflowRun.run?.steps ?? [];
  const step = steps.find((s: any) => s.nodeId === stepId || s.id === stepId);
  if (!step) {
    throw new OmegaExecutionError(`Step ${stepId} not found in workflow run ${workflowRun.id}`);
  }

  if (step.status !== 'succeeded') {
    throw new OmegaExecutionError(`Step ${stepId} did not succeed (status: ${step.status}, error: ${step.error ?? 'unknown'})`);
  }

  const runtimeRunId = step.runtimeRunId;
  if (typeof runtimeRunId !== 'string' || runtimeRunId.length === 0) {
    throw new OmegaExecutionError(`Step ${stepId} missing valid runtimeRunId`);
  }

  const workflowRunId = workflowRun.id;
  const traceId = workflowRun.traceId;
  if (typeof workflowRunId !== 'string' || workflowRunId.length === 0 || typeof traceId !== 'string' || traceId.length === 0) {
    throw new OmegaExecutionError(`Workflow run missing valid id or traceId`);
  }

  const checkpointCount = workflowRun.checkpoints?.length ?? workflowRun.run?.checkpoints?.length ?? 0;
  const summary = typeof step.output === 'string' ? step.output : JSON.stringify(step.output ?? step.toolResult ?? '');

  return {
    engine: 'omega-core',
    providerMode: meta.providerMode,
    modelId: meta.modelId,
    workflowId: meta.workflowId,
    workflowRunId,
    traceId,
    stepId,
    runtimeRunId,
    runtimeTraceId: step.runtimeTraceId ?? null,
    agentId,
    status: 'succeeded',
    checkpointCount,
    summary: summary.slice(0, 300),
  };
}

export function validatePlannerHandoff(value: any) {
  if (!value || typeof value !== 'object') {
    throw new OmegaHandoffError('Planner handoff must be an object');
  }
  if (!Array.isArray(value.orderedCaseIds) || value.orderedCaseIds.length === 0 || !value.orderedCaseIds.every((id: any) => typeof id === 'string')) {
    throw new OmegaHandoffError('Planner handoff orderedCaseIds must be a non-empty string array');
  }
  if (typeof value.reason !== 'string' || value.reason.length === 0) {
    throw new OmegaHandoffError('Planner handoff reason must be a non-empty string');
  }
  if (!Array.isArray(value.unknowns) || !value.unknowns.every((u: any) => typeof u === 'string')) {
    throw new OmegaHandoffError('Planner handoff unknowns must be a string array');
  }
  return value as { orderedCaseIds: string[]; reason: string; unknowns: string[] };
}

export function validateInvestigatorHandoff(value: any) {
  if (!value || typeof value !== 'object') {
    throw new OmegaHandoffError('Investigator handoff must be an object');
  }
  if (typeof value.causeKey !== 'string' || value.causeKey.length === 0) {
    throw new OmegaHandoffError('Investigator handoff causeKey must be a non-empty string');
  }
  if (!['reproduce', 'repair', 'defer'].includes(value.action)) {
    throw new OmegaHandoffError("Investigator handoff action must be 'reproduce', 'repair', or 'defer'");
  }
  if (!Array.isArray(value.paths) || !value.paths.every((p: any) => typeof p === 'string')) {
    throw new OmegaHandoffError('Investigator handoff paths must be a string array');
  }
  if (typeof value.confidenceReason !== 'string' || value.confidenceReason.length === 0) {
    throw new OmegaHandoffError('Investigator handoff confidenceReason must be a non-empty string');
  }
  if (!Array.isArray(value.evidenceCaseIds) || value.evidenceCaseIds.length === 0 || !value.evidenceCaseIds.every((id: any) => typeof id === 'string')) {
    throw new OmegaHandoffError('Investigator handoff evidenceCaseIds must be a non-empty string array');
  }
  return value as { causeKey: string; action: 'reproduce' | 'repair' | 'defer'; paths: string[]; confidenceReason: string; evidenceCaseIds: string[] };
}

export function validateVerifierHandoff(value: any) {
  if (!value || typeof value !== 'object') {
    throw new OmegaHandoffError('Verifier handoff must be an object');
  }
  if (typeof value.caseId !== 'string' || value.caseId.length === 0) {
    throw new OmegaHandoffError('Verifier handoff caseId must be a non-empty string');
  }
  if (!['clear', 'hold', 'ready', 'review'].includes(value.decision)) {
    throw new OmegaHandoffError("Verifier handoff decision must be 'clear', 'hold', 'ready', or 'review'");
  }
  if (!Array.isArray(value.missingEvidence) || !value.missingEvidence.every((m: any) => typeof m === 'string')) {
    throw new OmegaHandoffError('Verifier handoff missingEvidence must be a string array');
  }
  if (typeof value.summary !== 'string') {
    throw new OmegaHandoffError('Verifier handoff summary must be a string');
  }
  return value as { caseId: string; decision: 'clear' | 'hold' | 'ready' | 'review'; missingEvidence: string[]; summary: string };
}
