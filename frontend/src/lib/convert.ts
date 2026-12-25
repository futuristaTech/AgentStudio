// Maps the API's steps and dependencies to the graph the editor works on, without losing a field.

import { isFinitePosition, tidyLayout } from "./layout";
import { BRANCHES, type ApiDefinition, type ApiStep, type IREdge, type IRNode, type WorkflowIR } from "./types";

export function fromApi(definition: ApiDefinition): WorkflowIR {
  const nodes: IRNode[] = definition.steps.map((s) => {
    const type = s.kind ?? "agent";
    const config: Record<string, unknown> =
      type === "agent"
        ? {
            agent_id: s.agent_id ?? undefined,
            instructions: s.instructions ?? "",
            inputs: s.inputs ?? "",
            outputs: s.outputs ?? "",
            target: s.target ?? "*",
            human_validation: s.human_validation ?? false,
            max_attempts: s.max_attempts ?? 1,
            timeout_seconds: s.timeout_seconds ?? 3600,
            // Workflows saved before this setting keep the previous behavior: a person answers.
            question_mode: s.question_mode ?? "human",
            question_agent_id: s.question_agent_id ?? undefined,
          }
        : type === "condition"
          ? { mode: s.condition_mode ?? "contains", value: s.condition_value ?? "" }
          : type === "approval"
            ? { message: s.message ?? "" }
            : {};
    return { id: s.id, type, label: s.name, config, position: s.position ?? null };
  });
  const edges: IREdge[] = definition.steps.flatMap((s) =>
    (s.dependencies ?? []).map((dep) => ({ id: `${dep}__${s.id}`, source: dep, target: s.id, branch: s.branches?.[dep] ?? null })),
  );
  return {
    name: definition.name,
    description: definition.description ?? "",
    // Workflows from before the editor have no positions: they get one layout, saved at the next save.
    nodes: nodes.every((n) => isFinitePosition(n.position)) ? nodes : tidyLayout(nodes, edges),
    edges,
  };
}

export function toApi(ir: WorkflowIR): ApiDefinition {
  const kinds = new Map(ir.nodes.map((n) => [n.id, n.type]));
  const steps: ApiStep[] = ir.nodes.map((n) => {
    const incoming = ir.edges.filter((e) => e.target === n.id);
    const branches = Object.fromEntries(incoming.filter((e) => BRANCHES[kinds.get(e.source)!] && e.branch).map((e) => [e.source, e.branch as string]));
    const step: ApiStep = { id: n.id, name: n.label, kind: n.type, dependencies: incoming.map((e) => e.source), branches, position: n.position ?? null };
    if (n.type === "agent") {
      const c = n.config;
      Object.assign(step, {
        agent_id: c.agent_id ?? null,
        instructions: c.instructions ?? "",
        inputs: c.inputs ?? "",
        outputs: c.outputs ?? "",
        target: c.target ?? "*",
        human_validation: c.human_validation ?? false,
        max_attempts: c.max_attempts ?? 1,
        timeout_seconds: c.timeout_seconds ?? 3600,
        question_mode: c.question_mode === "agent" ? "agent" : "human",
        question_agent_id: c.question_mode === "agent" ? ((c.question_agent_id as string | undefined) ?? null) : null,
      });
    }
    if (n.type === "condition") Object.assign(step, { condition_mode: n.config.mode ?? "contains", condition_value: n.config.value ?? "" });
    if (n.type === "approval") step.message = (n.config.message as string) ?? "";
    return step;
  });
  return { name: ir.name, description: ir.description, steps };
}

/** Stable text of what the server would store, independent of local edge identifiers. */
export const fingerprint = (ir: WorkflowIR) => JSON.stringify(toApi(ir));
