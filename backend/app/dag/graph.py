"""Pure DAG algorithms (no database access).

Conventions: an edge is ``(prerequisite, dependent)`` — the prerequisite must complete before the
dependent can start. Node order given by the caller is used as a deterministic tie-breaker so the
same input always produces the same topological order.
"""

from __future__ import annotations

import heapq
from collections.abc import Hashable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Generic, TypeVar

K = TypeVar("K", bound=Hashable)


class CycleError(ValueError):
    def __init__(self, cycles: list[list[object]]) -> None:
        super().__init__(f"Graph contains {len(cycles)} cycle(s)")
        self.cycles = cycles


@dataclass
class ValidationResult(Generic[K]):
    valid: bool
    errors: list[str] = field(default_factory=list)
    cycles: list[list[K]] = field(default_factory=list)
    missing_references: list[K] = field(default_factory=list)
    self_dependencies: list[K] = field(default_factory=list)
    duplicate_edges: list[tuple[K, K]] = field(default_factory=list)
    topological_order: list[K] = field(default_factory=list)


class DAG(Generic[K]):
    """Adjacency representation. Construction does not raise; call ``validate()``."""

    def __init__(self, nodes: Iterable[K], edges: Iterable[tuple[K, K]]) -> None:
        self.nodes: list[K] = []
        self._index: dict[K, int] = {}
        self.duplicate_nodes: list[K] = []
        for n in nodes:
            if n in self._index:
                self.duplicate_nodes.append(n)
                continue
            self._index[n] = len(self.nodes)
            self.nodes.append(n)

        self.raw_edges: list[tuple[K, K]] = list(edges)
        self.successors: dict[K, list[K]] = {n: [] for n in self.nodes}
        self.predecessors: dict[K, list[K]] = {n: [] for n in self.nodes}
        self.missing_references: list[K] = []
        self.self_dependencies: list[K] = []
        self.duplicate_edges: list[tuple[K, K]] = []
        seen: set[tuple[K, K]] = set()
        for pre, dep in self.raw_edges:
            bad = [x for x in (pre, dep) if x not in self._index]
            if bad:
                self.missing_references.extend(x for x in bad if x not in self.missing_references)
                continue
            if pre == dep:
                if pre not in self.self_dependencies:
                    self.self_dependencies.append(pre)
                continue
            if (pre, dep) in seen:
                if (pre, dep) not in self.duplicate_edges:
                    self.duplicate_edges.append((pre, dep))
                continue
            seen.add((pre, dep))
            self.successors[pre].append(dep)
            self.predecessors[dep].append(pre)

    @property
    def edges(self) -> list[tuple[K, K]]:
        return [(p, d) for p in self.nodes for d in self.successors[p]]

    # ------------------------------------------------------------------ algorithms

    def topological_sort(self) -> list[K]:
        """Kahn's algorithm with a min-heap on input position for determinism. O((V+E) log V)."""
        indegree = {n: len(self.predecessors[n]) for n in self.nodes}
        heap = [self._index[n] for n in self.nodes if indegree[n] == 0]
        heapq.heapify(heap)
        order: list[K] = []
        while heap:
            node = self.nodes[heapq.heappop(heap)]
            order.append(node)
            for succ in self.successors[node]:
                indegree[succ] -= 1
                if indegree[succ] == 0:
                    heapq.heappush(heap, self._index[succ])
        if len(order) != len(self.nodes):
            raise CycleError(self.find_cycles())  # type: ignore[arg-type]
        return order

    def find_cycles(self) -> list[list[K]]:
        """One concrete cycle per strongly connected component that contains a cycle.

        Uses iterative Tarjan SCC, then a DFS inside each component to extract a cycle path,
        returned as ``[n1, n2, ..., n1]`` following prerequisite -> dependent direction.
        """
        index_of: dict[K, int] = {}
        low: dict[K, int] = {}
        on_stack: set[K] = set()
        stack: list[K] = []
        sccs: list[list[K]] = []
        counter = 0
        for root in self.nodes:
            if root in index_of:
                continue
            work: list[tuple[K, int]] = [(root, 0)]
            while work:
                node, child_i = work.pop()
                if child_i == 0:
                    index_of[node] = low[node] = counter
                    counter += 1
                    stack.append(node)
                    on_stack.add(node)
                succs = self.successors[node]
                if child_i < len(succs):
                    work.append((node, child_i + 1))
                    child = succs[child_i]
                    if child not in index_of:
                        work.append((child, 0))
                    elif child in on_stack:
                        low[node] = min(low[node], index_of[child])
                    continue
                if low[node] == index_of[node]:
                    comp: list[K] = []
                    while True:
                        w = stack.pop()
                        on_stack.discard(w)
                        comp.append(w)
                        if w == node:
                            break
                    sccs.append(comp)
                if work:
                    parent = work[-1][0]
                    low[parent] = min(low[parent], low[node])
        cycles: list[list[K]] = []
        for comp in sccs:
            if len(comp) > 1:
                cycles.append(self._cycle_in(set(comp)))
        cycles.sort(key=lambda c: self._index[c[0]])
        return cycles

    def _cycle_in(self, comp: set[K]) -> list[K]:
        start = min(comp, key=lambda n: self._index[n])
        path: list[K] = [start]
        position = {start: 0}
        node = start
        while True:
            nxt = min((s for s in self.successors[node] if s in comp), key=lambda n: self._index[n])
            if nxt in position:
                return [*path[position[nxt] :], nxt]
            position[nxt] = len(path)
            path.append(nxt)
            node = nxt

    def levels(self) -> list[list[K]]:
        """Group nodes by longest-path depth; nodes in one level are mutually independent."""
        depth: dict[K, int] = {}
        for n in self.topological_sort():
            depth[n] = max((depth[p] + 1 for p in self.predecessors[n]), default=0)
        grouped: dict[int, list[K]] = {}
        for n in self.nodes:
            grouped.setdefault(depth[n], []).append(n)
        return [grouped[d] for d in sorted(grouped)]

    def ready_nodes(self, completed: Iterable[K], not_started: Iterable[K]) -> list[K]:
        """Nodes from ``not_started`` whose prerequisites are all in ``completed``."""
        done = set(completed)
        return [n for n in not_started if all(p in done for p in self.predecessors.get(n, ()))]

    def dependencies_complete(self, node: K, completed: Iterable[K]) -> bool:
        done = set(completed)
        return all(p in done for p in self.predecessors[node])

    def descendants(self, node: K) -> set[K]:
        out: set[K] = set()
        todo = list(self.successors[node])
        while todo:
            n = todo.pop()
            if n not in out:
                out.add(n)
                todo.extend(self.successors[n])
        return out

    # ------------------------------------------------------------------ validation

    def validate(self) -> ValidationResult[K]:
        result: ValidationResult[K] = ValidationResult(
            valid=False,
            missing_references=list(self.missing_references),
            self_dependencies=list(self.self_dependencies),
            duplicate_edges=list(self.duplicate_edges),
        )
        if not self.nodes:
            result.errors.append("Workflow has no tasks")
        if self.duplicate_nodes:
            result.errors.append(f"Duplicate task identifiers: {sorted(map(str, set(self.duplicate_nodes)))}")
        for ref in self.missing_references:
            result.errors.append(f"Dependency references unknown task '{ref}'")
        for n in self.self_dependencies:
            result.errors.append(f"Task '{n}' depends on itself")
        for pre, dep in self.duplicate_edges:
            result.errors.append(f"Duplicate dependency: '{dep}' depends on '{pre}' more than once")
        try:
            result.topological_order = self.topological_sort()
        except CycleError as exc:
            result.cycles = exc.cycles  # type: ignore[assignment]
            for cyc in result.cycles:
                result.errors.append("Cycle detected: " + " -> ".join(map(str, cyc)))
        result.valid = not result.errors
        if not result.valid:
            result.topological_order = []
        return result


def build_dag(nodes: Iterable[K], dependencies: Mapping[K, Iterable[K]]) -> DAG[K]:
    """Convenience: ``dependencies[task] = [prerequisites...]``."""
    edges = [(pre, task) for task, pres in dependencies.items() for pre in pres]
    return DAG(nodes, edges)
