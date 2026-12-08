"""LangGraph StateGraph assembly matching the JanSahayak grievance architecture."""

from __future__ import annotations

from typing import Any

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph

from jansahayak.adapters.base import AdapterBundle
from jansahayak.config import Settings
from jansahayak.nodes import (
    active_clarification_node,
    make_audio_agent_node,
    make_completeness_router,
    make_confidence_gate_router,
    make_create_case_node,
    make_cross_modal_fusion_node,
    make_dispatch_analytics_node,
    make_fake_closure_node,
    make_fold_case_node,
    make_geo_semantic_radar_node,
    make_hazard_router,
    make_hitl_operator_node,
    make_hitl_triage_node,
    make_json_validation_router,
    make_p0_fast_path_node,
    make_privacy_router_node,
    make_rules_engine_node,
    make_semantic_triage_node,
    make_text_normalizer_node,
    make_vision_agent_node,
    route_geo_match,
    route_modalities,
    self_correction_node,
)
from jansahayak.state import AgentState
from jansahayak.storage.base import CaseRepository


def build_jansahayak_graph(
    settings: Settings,
    adapters: AdapterBundle,
    repo: CaseRepository,
    checkpointer: Any | None = None,
):
    """Compile the JanSahayak LangGraph workflow with interrupt/resume checkpointing."""
    builder = StateGraph(AgentState)

    # Register nodes
    builder.add_node("privacy_router", make_privacy_router_node(settings))
    builder.add_node("audio_agent", make_audio_agent_node(adapters))
    builder.add_node("vision_agent", make_vision_agent_node(adapters))
    builder.add_node("text_normalizer", make_text_normalizer_node(adapters))
    builder.add_node("cross_modal_fusion", make_cross_modal_fusion_node(settings, adapters))

    builder.add_node("p0_fast_path", make_p0_fast_path_node(settings, repo))
    builder.add_node("active_clarification", active_clarification_node)

    builder.add_node("semantic_triage", make_semantic_triage_node(adapters))
    builder.add_node("self_correction", self_correction_node)
    builder.add_node("hitl_triage", make_hitl_triage_node(repo))

    builder.add_node("geo_semantic_radar", make_geo_semantic_radar_node(settings, adapters, repo))
    builder.add_node("fold_case", make_fold_case_node(settings, repo))
    builder.add_node("fake_closure", make_fake_closure_node(settings, repo))
    builder.add_node("create_case", make_create_case_node(repo))

    builder.add_node("triage_ready", lambda state: {})
    builder.add_node("hitl_operator", make_hitl_operator_node(repo))
    builder.add_node("rules_engine", make_rules_engine_node(repo))
    builder.add_node("dispatch_analytics", make_dispatch_analytics_node(repo))

    # Start -> Node 1 -> Parallel Modality Agents -> Node 2 (Cross-Modal Fusion)
    builder.add_edge(START, "privacy_router")
    builder.add_conditional_edges(
        "privacy_router",
        route_modalities,
        ["audio_agent", "vision_agent", "text_normalizer", "cross_modal_fusion"],
    )
    builder.add_edge("audio_agent", "cross_modal_fusion")
    builder.add_edge("vision_agent", "cross_modal_fusion")
    builder.add_edge("text_normalizer", "cross_modal_fusion")

    # Combined D_Hazard -> D_Complete decision after Cross-Modal Fusion
    hazard_router = make_hazard_router(settings)
    completeness_router = make_completeness_router(settings)

    def route_after_fusion(state: AgentState) -> str:
        if state.get("redirect_card"):
            return "redirect"
        if "instruction_filtered" not in (state.get("guardrail_flags") or []) and hazard_router(state) == "p0_fast_path":
            return "p0_fast_path"
        return completeness_router(state)

    builder.add_conditional_edges(
        "cross_modal_fusion",
        route_after_fusion,
        {
            "redirect": END,
            "p0_fast_path": "p0_fast_path",
            "active_clarification": "active_clarification",
            "semantic_triage": "semantic_triage",
        },
    )

    # P0 Fast-Path -> Node 6 (Rules Engine)
    builder.add_edge("p0_fast_path", "rules_engine")

    # Active Clarification Interrupt -> Citizen Reply (Delta Payload) -> Node 1
    builder.add_edge("active_clarification", "privacy_router")

    # Node 3 (Semantic Triage) -> D_JSON -> SelfCorr / HITL_Triage / Node 4
    builder.add_conditional_edges(
        "semantic_triage",
        make_json_validation_router(settings),
        {
            "geo_semantic_radar": "triage_ready",
            "self_correction": "self_correction",
            "hitl_triage": "hitl_triage",
        },
    )
    builder.add_edge("self_correction", "semantic_triage")
    builder.add_edge("hitl_triage", "geo_semantic_radar")

    # Node 4 (Geo-Semantic Radar) -> D_Match -> Fold / FakeClose / NewCase
    builder.add_conditional_edges(
        "geo_semantic_radar",
        route_geo_match,
        {
            "fold_case": "fold_case",
            "fake_closure": "fake_closure",
            "create_case": "create_case",
        },
    )

    # D_Conf -> Node 6 (Rules Engine) or Node 5 (HITL Operator Interrupt)
    conf_router = make_confidence_gate_router(settings)
    builder.add_conditional_edges("triage_ready", conf_router, {"rules_engine": "geo_semantic_radar", "hitl_operator": "hitl_operator"})
    builder.add_edge("hitl_operator", "geo_semantic_radar")
    for case_node in ("fold_case", "fake_closure", "create_case"):
        builder.add_edge(case_node, "rules_engine")

    # Node 6 -> Node 7 -> End
    builder.add_edge("rules_engine", "dispatch_analytics")
    builder.add_edge("dispatch_analytics", END)

    return builder.compile(checkpointer=checkpointer or MemorySaver())
