import { tidyLayout } from "./layout";
import type { WorkflowIR } from "./types";

const VERDICT = "Termine ta réponse par une ligne « VERDICT : CONFORME » ou « VERDICT : NON_CONFORME ».";

/**
 * Covers parallel steps and both branch kinds. The graph stays acyclic, as the engine requires: no retry loop.
 * Agents are Hermes profiles of this instance, so one is proposed for all steps and can be changed step by step.
 */
export function demoWorkflow(agentId?: string): WorkflowIR {
  const agent = (id: string, label: string, instructions: string) => ({
    id,
    type: "agent" as const,
    label,
    config: { agent_id: agentId, instructions, inputs: "", outputs: "", target: "*", human_validation: false, max_attempts: 1, timeout_seconds: 3600 },
    position: null,
  });
  const nodes = [
    { id: "demande", type: "trigger" as const, label: "Demande", config: {}, position: null },
    agent("architecte", "Agent Architecte", "Analyse la demande et décris l’architecture retenue, les fichiers à produire et les critères de réussite."),
    agent("developpeur", "Agent Développeur", "Réalise la solution décrite par l’architecte. Indique les fichiers produits et les commandes de lancement."),
    agent("qa", "Agent QA", `Exécute les tests disponibles et rapporte uniquement des résultats réels. ${VERDICT}`),
    agent("securite", "Agent Sécurité", `Audite le travail produit et classe les vulnérabilités trouvées par gravité. ${VERDICT}`),
    { id: "synthese", type: "aggregate" as const, label: "Agrégation des contrôles", config: {}, position: null },
    // not_contains: "NON_CONFORME" holds the word "CONFORME", and one failed control must be enough to refuse.
    { id: "conformite", type: "condition" as const, label: "Résultats conformes ?", config: { mode: "not_contains", value: "NON_CONFORME" }, position: null },
    { id: "validation", type: "approval" as const, label: "Validation humaine", config: { message: "Approuver la livraison de ce livrable ?" }, position: null },
    { id: "livrable", type: "output" as const, label: "Livrable final", config: {}, position: null },
    { id: "retour", type: "output" as const, label: "Sortie avec retour utilisateur", config: {}, position: null },
    { id: "corrections", type: "output" as const, label: "Sortie avec rapport de corrections", config: {}, position: null },
  ];
  const edges = [
    { id: "e1", source: "demande", target: "architecte", branch: null },
    { id: "e2", source: "architecte", target: "developpeur", branch: null },
    { id: "e3", source: "developpeur", target: "qa", branch: null },
    { id: "e4", source: "developpeur", target: "securite", branch: null },
    { id: "e5", source: "qa", target: "synthese", branch: null },
    { id: "e6", source: "securite", target: "synthese", branch: null },
    { id: "e7", source: "synthese", target: "conformite", branch: null },
    { id: "e8", source: "conformite", target: "validation", branch: "true" },
    { id: "e9", source: "conformite", target: "corrections", branch: "false" },
    { id: "e10", source: "validation", target: "livrable", branch: "approved" },
    { id: "e11", source: "validation", target: "retour", branch: "rejected" },
  ];
  return {
    name: "Livraison contrôlée",
    description: "Conception, développement, contrôles QA et sécurité en parallèle, puis validation humaine avant livraison.",
    nodes: tidyLayout(nodes, edges),
    edges,
  };
}
