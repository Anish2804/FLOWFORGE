from __future__ import annotations

import random

import pytest

from app.dag.graph import DAG, CycleError, build_dag

DIAMOND_EDGES = [("A", "B"), ("A", "C"), ("B", "D"), ("C", "D")]


def diamond() -> DAG[str]:
    return DAG(["A", "B", "C", "D"], DIAMOND_EDGES)


class TestTopologicalSort:
    def test_diamond_order_and_levels(self) -> None:
        g = diamond()
        assert g.topological_sort() == ["A", "B", "C", "D"]
        assert g.levels() == [["A"], ["B", "C"], ["D"]]

    def test_deterministic_tie_break_uses_input_order(self) -> None:
        g = DAG(["z", "y", "x"], [])
        assert g.topological_sort() == ["z", "y", "x"]

    def test_order_respects_every_edge_on_random_dags(self) -> None:
        rng = random.Random(7)
        for _ in range(25):
            n = rng.randint(1, 60)
            nodes = list(range(n))
            edges = {(a, b) for a in nodes for b in nodes if a < b and rng.random() < 0.1}
            shuffled = nodes[:]
            rng.shuffle(shuffled)
            order = DAG(shuffled, edges).topological_sort()
            pos = {v: i for i, v in enumerate(order)}
            assert sorted(order) == nodes
            assert all(pos[a] < pos[b] for a, b in edges)
            # determinism
            assert DAG(shuffled, edges).topological_sort() == order

    def test_large_graph_1000_nodes(self) -> None:
        nodes = [f"t{i}" for i in range(1000)]
        edges = [(f"t{i}", f"t{i + 1}") for i in range(999)] + [(f"t{i}", f"t{i + 7}") for i in range(993)]
        g = DAG(nodes, edges)
        assert g.topological_sort() == nodes
        assert g.validate().valid

    def test_cycle_raises(self) -> None:
        with pytest.raises(CycleError) as info:
            DAG(["A", "B", "C"], [("A", "B"), ("B", "C"), ("C", "A")]).topological_sort()
        assert info.value.cycles == [["A", "B", "C", "A"]]


class TestCycleDetection:
    def test_reports_one_cycle_per_component(self) -> None:
        g = DAG(
            ["A", "B", "C", "D", "E", "F"],
            [("A", "B"), ("B", "A"), ("C", "D"), ("D", "E"), ("E", "C"), ("E", "F")],
        )
        assert g.find_cycles() == [["A", "B", "A"], ["C", "D", "E", "C"]]

    def test_cycle_downstream_of_valid_prefix(self) -> None:
        g = DAG(["root", "x", "y"], [("root", "x"), ("x", "y"), ("y", "x")])
        result = g.validate()
        assert not result.valid
        assert result.cycles == [["x", "y", "x"]]
        assert result.topological_order == []
        assert "Cycle detected: x -> y -> x" in result.errors

    def test_acyclic_has_no_cycles(self) -> None:
        assert diamond().find_cycles() == []

    def test_deep_chain_cycle_no_recursion_limit(self) -> None:
        n = 5000
        nodes = list(range(n))
        edges = [(i, i + 1) for i in range(n - 1)] + [(n - 1, 0)]
        cycles = DAG(nodes, edges).find_cycles()
        assert len(cycles) == 1 and len(cycles[0]) == n + 1


class TestValidation:
    def test_valid_diamond(self) -> None:
        r = diamond().validate()
        assert r.valid and r.errors == [] and r.topological_order == ["A", "B", "C", "D"]

    def test_missing_self_and_duplicate(self) -> None:
        g = DAG(["A", "B"], [("A", "B"), ("A", "B"), ("B", "B"), ("ghost", "A")])
        r = g.validate()
        assert not r.valid
        assert r.missing_references == ["ghost"]
        assert r.self_dependencies == ["B"]
        assert r.duplicate_edges == [("A", "B")]
        assert len(r.errors) == 3
        # invalid edges are excluded from the adjacency structure
        assert g.edges == [("A", "B")]

    def test_empty_graph_invalid(self) -> None:
        r = DAG([], []).validate()
        assert not r.valid and r.errors == ["Workflow has no tasks"]

    def test_duplicate_nodes_reported(self) -> None:
        r = DAG(["A", "A"], []).validate()
        assert not r.valid and "Duplicate task identifiers" in r.errors[0]


class TestScheduling:
    def test_ready_nodes_progression_on_diamond(self) -> None:
        g = diamond()
        assert g.ready_nodes(completed=[], not_started=g.nodes) == ["A"]
        assert g.ready_nodes(completed=["A"], not_started=["B", "C", "D"]) == ["B", "C"]
        # D needs BOTH B and C
        assert g.ready_nodes(completed=["A", "B"], not_started=["C", "D"]) == ["C"]
        assert g.ready_nodes(completed=["A", "B", "C"], not_started=["D"]) == ["D"]

    def test_dependencies_complete_and_descendants(self) -> None:
        g = diamond()
        assert not g.dependencies_complete("D", ["A", "B"])
        assert g.dependencies_complete("D", ["B", "C"])
        assert g.descendants("A") == {"B", "C", "D"}
        assert g.descendants("D") == set()

    def test_build_dag_from_dependency_mapping(self) -> None:
        g = build_dag(["A", "B", "C", "D"], {"B": ["A"], "C": ["A"], "D": ["B", "C"]})
        assert sorted(g.edges) == sorted(DIAMOND_EDGES)

    def test_wide_fanout_level(self) -> None:
        nodes = ["src", *[f"w{i}" for i in range(120)], "sink"]
        edges = [("src", f"w{i}") for i in range(120)] + [(f"w{i}", "sink") for i in range(120)]
        levels = DAG(nodes, edges).levels()
        assert [len(level) for level in levels] == [1, 120, 1]
