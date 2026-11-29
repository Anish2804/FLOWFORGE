import { describe, expect, it } from "vitest";
import type { WorkflowDetail } from "../../types/api";
import { autoLayout, connectionProblem, toDefinition, toFlow, uniqueName, wouldCreateCycle } from "./graph";

const task = (id: string, name: string, x = 0, y = 0) => ({
  id, workflow_id: "w", name, task_type: "DELAY" as const, configuration: { seconds: 1 },
  timeout_seconds: 60, max_retries: 3, position_x: x, position_y: y,
});

const diamond: WorkflowDetail = {
  id: "w", name: "d", description: "", status: "DRAFT", version: 1, created_at: "", updated_at: "",
  task_count: 4, last_execution: null,
  tasks: [task("a", "A"), task("b", "B"), task("c", "C"), task("d", "D")],
  dependencies: [
    { id: "1", workflow_id: "w", task_id: "b", depends_on_task_id: "a" },
    { id: "2", workflow_id: "w", task_id: "c", depends_on_task_id: "a" },
    { id: "3", workflow_id: "w", task_id: "d", depends_on_task_id: "b" },
    { id: "4", workflow_id: "w", task_id: "d", depends_on_task_id: "c" },
  ],
};

describe("graph conversion", () => {
  it("maps dependencies to prerequisite -> dependent edges and round-trips", () => {
    const { nodes, edges } = toFlow(diamond);
    expect(edges.map((e) => `${e.source}->${e.target}`)).toEqual(["a->b", "a->c", "b->d", "c->d"]);
    const def = toDefinition(nodes, edges);
    expect(def.tasks.map((t) => t.name)).toEqual(["A", "B", "C", "D"]);
    expect(def.dependencies).toContainEqual({ task: "D", depends_on: "B" });
    expect(def.dependencies).toHaveLength(4);
  });

  it("auto-lays out workflows with no stored positions by dependency depth", () => {
    const { nodes } = toFlow(diamond);
    const x = Object.fromEntries(nodes.map((n) => [n.data.name, n.position.x]));
    expect(x.A).toBeLessThan(x.B);
    expect(x.B).toBe(x.C);
    expect(x.D).toBeGreaterThan(x.B);
  });

  it("keeps stored positions", () => {
    const wf = { ...diamond, tasks: [task("a", "A", 100, 50)], dependencies: [] };
    expect(toFlow(wf).nodes[0].position).toEqual({ x: 100, y: 50 });
  });

  it("autoLayout terminates on cycles", () => {
    const pos = autoLayout(["x", "y"], [["x", "y"], ["y", "x"]]);
    expect(Object.keys(pos)).toEqual(["x", "y"]);
  });
});

describe("connection rules", () => {
  const edges = [{ source: "a", target: "b" }, { source: "b", target: "c" }];
  it("detects cycles, self loops and duplicates", () => {
    expect(wouldCreateCycle(edges, "c", "a")).toBe(true);
    expect(wouldCreateCycle(edges, "a", "c")).toBe(false);
    expect(connectionProblem(edges, "a", "a")).toMatch(/itself/);
    expect(connectionProblem(edges, "a", "b")).toMatch(/already exists/);
    expect(connectionProblem(edges, "c", "a")).toMatch(/cycle/);
    expect(connectionProblem(edges, "a", "c")).toBeNull();
  });

  it("generates unique task names", () => {
    expect(uniqueName("DELAY", ["delay_1", "delay_2"])).toBe("delay_3");
  });
});

describe("edge execution state", () => {
  it("encodes dependency progress without client-side simulation", async () => {
    const { edgeState } = await import("./graph");
    expect(edgeState(undefined, undefined)).toBe("");
    expect(edgeState("COMPLETED", "RUNNING")).toBe("flow");
    expect(edgeState("COMPLETED", "COMPLETED")).toBe("done");
    expect(edgeState("FAILED", "SKIPPED")).toBe("blocked");
    expect(edgeState("SKIPPED", "SKIPPED")).toBe("muted");
    expect(edgeState("RUNNING", "PENDING")).toBe("");
  });
});
