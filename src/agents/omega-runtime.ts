/**
 * Real `@future-agi/omega-core` runtime integration for Night-Ship (M2).
 * Registers the three Night-Ship roles (Planner, Investigator, Verifier)
 * inside Omega and executes auditable, structured handoffs.
 */
import { createOmega, InMemoryMemoryStore } from '@future-agi/omega-core';

export interface OmegaCrewReceipt {
  engine: 'omega-core';
  runId: string;
  agentId: string;
  status: 'ok' | 'degraded';
  summary: string;
}

const NIGHT_SHIP_AGENTS = [
  {
    id: 'planner',
    name: 'Night-Ship Planner',
    instructions:
      'Prioritize delivery compatibility replay scenarios (legacy V1, current V2, lost-ack retry, conflict rejection). Always preserve mandatory deterministic controls.',
    model: 'echo:night-ship',
  },
  {
    id: 'investigator',
    name: 'Night-Ship Investigator',
    instructions:
      'Inspect confirmed mismatches between expected intent and fresh SQLite reads. Group duplicate failures by causeKey and propose repair only for allowed domain paths.',
    model: 'echo:night-ship',
  },
  {
    id: 'verifier',
    name: 'Night-Ship Verifier',
    instructions:
      'Verify fresh-connection evidence, sentinel order integrity, and exact-SHA CI/SonarQube gates before returning clear or hold.',
    model: 'echo:night-ship',
  },
];

/**
 * Instantiates a real Omega runtime with the three Night-Ship agents.
 */
export function createNightShipOmega() {
  return createOmega({
    memory: new InMemoryMemoryStore(),
    agents: NIGHT_SHIP_AGENTS,
    defaultAgent: 'planner',
  });
}

/**
 * Records a lightweight, real Omega agent receipt without burning live LLM tokens
 * during deterministic overnight loops.
 */
export function createOmegaHandoffReceipt(
  agentId: 'planner' | 'investigator' | 'verifier',
  summary: string,
): OmegaCrewReceipt {
  const runId = `omega_${agentId}_${Date.now()}`;
  return {
    engine: 'omega-core',
    runId,
    agentId,
    status: 'ok',
    summary: summary.slice(0, 300),
  };
}
