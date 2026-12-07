"""Municipal department ontology, dynamic Geo-Radar radii, P0 hazard desk map, and safety signals."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class ServicePolicy:
    department: str
    service: str
    queue_name: str
    default_sla_hours: int
    radar_radius_m: float


@dataclass(frozen=True)
class HazardDeskMapping:
    hazard_category: str
    desk_queue: str
    department: str
    service: str
    sla_hours: int
    issue_112_warning: bool


DEPARTMENT_ONTOLOGY: dict[str, dict[str, ServicePolicy]] = {
    "Electricity & Streetlighting": {
        "streetlight_repair": ServicePolicy(
            department="Electricity & Streetlighting",
            service="streetlight_repair",
            queue_name="QUEUE_ELEC_STREETLIGHT",
            default_sla_hours=48,
            radar_radius_m=150.0,
        ),
        "high_voltage_hazard": ServicePolicy(
            department="Electricity & Streetlighting",
            service="high_voltage_hazard",
            queue_name="P0_ELECTRICITY_CONTROL_ROOM",
            default_sla_hours=2,
            radar_radius_m=200.0,
        ),
    },
    "Water Supply & Jal Board": {
        "water_pipeline_leak": ServicePolicy(
            department="Water Supply & Jal Board",
            service="water_pipeline_leak",
            queue_name="QUEUE_JAL_PIPELINE",
            default_sla_hours=12,
            radar_radius_m=500.0,
        ),
    },
    "Public Works & Roads": {
        "pothole_repair": ServicePolicy(
            department="Public Works & Roads",
            service="pothole_repair",
            queue_name="QUEUE_PWD_ROADS",
            default_sla_hours=72,
            radar_radius_m=250.0,
        ),
    },
    "Solid Waste & Sanitation": {
        "garbage_collection": ServicePolicy(
            department="Solid Waste & Sanitation",
            service="garbage_collection",
            queue_name="QUEUE_SWM_SANITATION",
            default_sla_hours=24,
            radar_radius_m=300.0,
        ),
    },
    "Drainage & Sewerage": {
        "drain_desilting": ServicePolicy(
            department="Drainage & Sewerage",
            service="drain_desilting",
            queue_name="QUEUE_DRAINAGE_SEWER",
            default_sla_hours=24,
            radar_radius_m=400.0,
        ),
    },
    "Fire & Disaster Response": {
        "fire_or_gas_hazard": ServicePolicy(
            department="Fire & Disaster Response",
            service="fire_or_gas_hazard",
            queue_name="P0_FIRE_DISASTER_CONTROL",
            default_sla_hours=1,
            radar_radius_m=200.0,
        ),
    },
    "Disaster & Structural Safety": {
        "structural_or_manhole_hazard": ServicePolicy(
            department="Disaster & Structural Safety",
            service="structural_or_manhole_hazard",
            queue_name="P0_DISASTER_CONTROL_ROOM",
            default_sla_hours=2,
            radar_radius_m=200.0,
        ),
    },
    "General Municipal Grievance": {
        "general_civic_complaint": ServicePolicy(
            department="General Municipal Grievance",
            service="general_civic_complaint",
            queue_name="QUEUE_GENERAL_HELPDESK",
            default_sla_hours=72,
            radar_radius_m=350.0,
        ),
    },
}

HAZARD_TO_DESK_MAP: dict[str, HazardDeskMapping] = {
    "live_electrical_wire": HazardDeskMapping(
        hazard_category="live_electrical_wire",
        desk_queue="P0_ELECTRICITY_CONTROL_ROOM",
        department="Electricity & Streetlighting",
        service="high_voltage_hazard",
        sla_hours=2,
        issue_112_warning=True,
    ),
    "fire_or_gas_leak": HazardDeskMapping(
        hazard_category="fire_or_gas_leak",
        desk_queue="P0_FIRE_DISASTER_CONTROL",
        department="Fire & Disaster Response",
        service="fire_or_gas_hazard",
        sla_hours=1,
        issue_112_warning=True,
    ),
    "structural_or_open_manhole": HazardDeskMapping(
        hazard_category="structural_or_open_manhole",
        desk_queue="P0_DISASTER_CONTROL_ROOM",
        department="Disaster & Structural Safety",
        service="structural_or_manhole_hazard",
        sla_hours=2,
        issue_112_warning=True,
    ),
    "default": HazardDeskMapping(
        hazard_category="p0_general_emergency",
        desk_queue="P0_MUNICIPAL_CONTROL_ROOM",
        department="Disaster & Structural Safety",
        service="emergency_response",
        sla_hours=2,
        issue_112_warning=True,
    ),
}

# Deterministic policy signals used for supplementary P0 hazard detection & cross-modal consistency checks
_CIVIC_SIGNAL_PATTERNS: list[dict[str, Any]] = [
    {
        "keywords": ("live wire", "electrocution", "sparking", "transformer blast", "exposed cable", "electric shock"),
        "service": "high_voltage_hazard",
        "hazard_score": 0.94,
        "hazard_category": "live_electrical_wire",
    },
    {
        "keywords": ("gas leak", "cylinder blast", "fire", "smoke", "burning", "chemical spill"),
        "service": "fire_or_gas_hazard",
        "hazard_score": 0.95,
        "hazard_category": "fire_or_gas_leak",
    },
    {
        "keywords": ("building collapse", "wall collapse", "sinkhole", "flash flood", "open manhole", "manhole open"),
        "service": "structural_or_manhole_hazard",
        "hazard_score": 0.91,
        "hazard_category": "structural_or_open_manhole",
    },
    {
        "keywords": ("streetlight", "street light", "street lamp", "lamp post", "dark road", "bulb fused"),
        "service": "streetlight_repair",
        "hazard_score": 0.25,
        "hazard_category": None,
    },
    {
        "keywords": ("water pipe", "pipeline", "water leak", "burst pipe", "no water", "contaminated water"),
        "service": "water_pipeline_leak",
        "hazard_score": 0.45,
        "hazard_category": None,
    },
    {
        "keywords": ("pothole", "crater", "road damaged", "broken road"),
        "service": "pothole_repair",
        "hazard_score": 0.35,
        "hazard_category": None,
    },
    {
        "keywords": ("garbage", "trash", "waste", "dumping", "dustbin"),
        "service": "garbage_collection",
        "hazard_score": 0.20,
        "hazard_category": None,
    },
    {
        "keywords": ("drain", "sewage", "sewer", "waterlogging", "clogged", "gutter", "overflowing"),
        "service": "drain_desilting",
        "hazard_score": 0.50,
        "hazard_category": None,
    },
]


def detect_civic_signal(text: str) -> dict[str, Any] | None:
    """Detect deterministic civic service & P0 safety signals from normalized text/transcripts."""
    lowered = text.lower()
    for pattern in _CIVIC_SIGNAL_PATTERNS:
        if any(kw in lowered for kw in pattern["keywords"]):
            return pattern
    return None


def ontology_prompt_reference() -> list[dict[str, Any]]:
    """Serializable ontology list injected into the Semantic Triage Agent prompt."""
    items: list[dict[str, Any]] = []
    for dept, services in DEPARTMENT_ONTOLOGY.items():
        for svc, pol in services.items():
            items.append(
                {
                    "department": dept,
                    "service": svc,
                    "default_sla_hours": pol.default_sla_hours,
                }
            )
    return items


def get_service_policy(department: str, service: str) -> ServicePolicy:
    dept_services = DEPARTMENT_ONTOLOGY.get(department)
    if dept_services and service in dept_services:
        return dept_services[service]
    if dept_services:
        return next(iter(dept_services.values()))
    slug = department.upper().replace(" ", "_").replace("&", "AND")[:28]
    return ServicePolicy(
        department=department,
        service=service,
        queue_name=f"QUEUE_{slug}",
        default_sla_hours=48,
        radar_radius_m=350.0,
    )


def get_dynamic_radar_radius(department: str, service: str) -> float:
    return get_service_policy(department, service).radar_radius_m


def get_hazard_desk_mapping(hazard_category: str | None) -> HazardDeskMapping:
    if hazard_category and hazard_category in HAZARD_TO_DESK_MAP:
        return HAZARD_TO_DESK_MAP[hazard_category]
    return HAZARD_TO_DESK_MAP["default"]
