import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import WorkflowWorkspace from "@/components/workflow/WorkflowWorkspace";
import "./styles.css";

// #/nouveau, #/nouveau?depart=vide, #/workflows/<id>, #/workflows/<id>?execution=<id>
export function readRoute() {
  const [path, query] = window.location.hash.replace(/^#/, "").split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(query);
  return { workflowId: parts[0] === "workflows" ? parts[1] ?? null : null, execution: params.get("execution"), blank: params.get("depart") === "vide" };
}

function App() {
  const [route, setRoute] = useState(readRoute);
  // The editor rewrites the address with replaceState, which fires no event: this only sees real navigation.
  useEffect(() => {
    const update = () => setRoute(readRoute());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return <WorkflowWorkspace key={route.workflowId ?? "nouveau"} workflowId={route.workflowId} initialExecution={route.execution} startBlank={route.blank} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
