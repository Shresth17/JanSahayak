"""Municipal department ontology, dynamic Geo-Radar radii, P0 hazard desk map, and safety signals."""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import Any


@dataclass(frozen=True)
class ServicePolicy:
    department: str
    service: str
    queue_name: str
    default_sla_hours: int
    radar_radius_m: float
    max_corroboration_boost: int = 6
    max_corroboration_tier: str = "P1"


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
            radar_radius_m=150.0, max_corroboration_boost=4,
        ),
        "power_outage": ServicePolicy(
            department="Electricity & Streetlighting",
            service="power_outage",
            queue_name="QUEUE_ELEC_POWER",
            default_sla_hours=12,
            radar_radius_m=400.0,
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
        "keywords": ("live wire", "electrocution", "sparking", "transformer blast", "exposed cable", "electric shock", "करंट दौड़ रहा", "तार में चिंगारी"),
        "service": "high_voltage_hazard",
        "hazard_score": 0.94,
        "hazard_category": "live_electrical_wire",
    },
    {
        "keywords": ("gas leak", "cylinder blast", "on fire", "fire spreading", "there is a fire", "आग नहीं बुझ रही", "fire broke out", "building burning", "heavy smoke", "आग लगी", "आग लाग", "गैस रिसाव", "chemical spill"),
        "service": "fire_or_gas_hazard",
        "hazard_score": 0.95,
        "hazard_category": "fire_or_gas_leak",
    },
    {
        "keywords": ("building collapse", "wall collapse", "sinkhole", "flash flood", "open manhole", "manhole open", "खुला मैनहोल", "इमारत गिर रही"),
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
        "keywords": (
            "electricity",
            "power cut",
            "power outage",
            "no power",
            "power supply",
            "blackout",
            "bijli",
            "voltage fluctuation",
        ),
        "service": "power_outage",
        "hazard_score": 0.45,
        "hazard_category": None,
    },
    {
        "keywords": (
            "water pipe",
            "pipeline",
            "water leak",
            "burst pipe",
            "no water",
            "contaminated water",
            "water supply",
            "drinking water",
            "tap water",
        ),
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


def get_department_for_service(service: str) -> str:
    """Resolve canonical municipal department name for a service key."""
    for dept, services in DEPARTMENT_ONTOLOGY.items():
        if service in services:
            return dept
    return "General Municipal Grievance"


def keyword_positions(text, pattern):
    for keyword in pattern["keywords"]:
        for match in re.finditer(r"(?<!\w)" + re.escape(keyword) + r"(?!\w)", text, re.I):
            if pattern.get("hazard_category"):
                before = text[max(0, match.start()-48):match.start()]
                after = text[match.end():match.end()+42]
                if re.search(r"(?:\bno|\bnot|\bwithout|\bdrill for|\bposter about|\bfalse alarm[: ])\s+(?:an? |any )?$", before, re.I):
                    continue
                if re.search(r"\b(?:drill|poster|movie|training)\b[^,.;]*$", before, re.I):
                    continue
                if re.match(r"\s*(?:नहीं|नाहीं|नइखे|drill|poster|training|awareness|was a false alarm)", after, re.I):
                    continue
            yield match.start()


def detect_civic_signal(text: str) -> dict[str, Any] | None:
    """Detect deterministic civic service & P0 safety signals from normalized text/transcripts."""
    lowered = text.lower()
    for pattern in _CIVIC_SIGNAL_PATTERNS:
        if next(keyword_positions(lowered, pattern), None) is not None:
            return pattern
    return None


def detect_all_civic_signals(text: str) -> list[dict[str, Any]]:
    """Detect all distinct department-level civic issues present in a text blob, preserving mention order (with P0 first)."""
    lowered = text.lower()
    matches_by_dept: dict[str, tuple[int, dict[str, Any]]] = {}
    for pattern in _CIVIC_SIGNAL_PATTERNS:
        positions = list(keyword_positions(lowered, pattern))
        if not positions:
            continue
        first_pos = min(positions)
        dept = get_department_for_service(str(pattern["service"]))
        existing = matches_by_dept.get(dept)
        if existing is None:
            matches_by_dept[dept] = (first_pos, pattern)
        elif float(pattern.get("hazard_score") or 0.0) > float(existing[1].get("hazard_score") or 0.0):
            matches_by_dept[dept] = (min(first_pos, existing[0]), pattern)

    ordered = sorted(
        matches_by_dept.values(),
        key=lambda item: (
            0 if float(item[1].get("hazard_score") or 0.0) >= 0.85 else 1,
            item[0],
        ),
    )
    return [item[1] for item in ordered]


def _extract_clause_for_signal(text: str, keywords: tuple[str, ...]) -> str:
    """Extract clauses specifically describing a matched signal from a multi-issue message."""
    clauses = [
        c.strip(" .,\t\n")
        for c in re.split(r"\s*(?:\band\b|\balso\b|[.;\n]+|\baur\b|\bऔर\b|\btatha\b)\s*", text, flags=re.IGNORECASE)
        if c and c.strip(" .,\t\n")
    ]
    matched_clauses = [c for c in clauses if any(kw in c.lower() for kw in keywords)]
    if matched_clauses:
        return "; ".join(dict.fromkeys(matched_clauses))
    return text.strip()


def extract_deterministic_issue_items(text: str) -> list[dict[str, Any]]:
    """Convert all detected civic signals in text into normalized multi-issue items."""
    signals = detect_all_civic_signals(text)
    if not signals:
        return []
    items: list[dict[str, Any]] = []
    for sig in signals:
        service = str(sig["service"])
        dept = get_department_for_service(service)
        clause = _extract_clause_for_signal(text, tuple(sig["keywords"]))
        title = service.replace("_", " ").title()
        items.append(
            {
                "title": title,
                "description": clause or text.strip(),
                "department_hint": dept,
                "service_hint": service,
                "hazard_score": float(sig.get("hazard_score") or 0.0),
            }
        )
    return items


def merge_llm_and_deterministic_issues(
    llm_issues: list[dict[str, Any]],
    citizen_text: str,
    synthesized_fallback: str = "",
) -> list[dict[str, Any]]:
    """Keep LLM-split issues and backfill missing distinct department issues caught deterministically."""
    normalized: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()
    for raw in llm_issues:
        title = str(raw.get("title") or "").strip()
        desc = str(raw.get("description") or "").strip()
        if not title and not desc:
            continue
        dept = str(raw.get("department_hint") or "").strip()
        svc = str(raw.get("service_hint") or "").strip()
        if svc and (not dept or dept not in DEPARTMENT_ONTOLOGY):
            resolved = get_department_for_service(svc)
            if resolved != "General Municipal Grievance":
                dept = resolved
        if not dept:
            sig = detect_civic_signal(f"{title} {desc}")
            if sig:
                svc = svc or str(sig["service"])
                dept = get_department_for_service(str(sig["service"]))
        key = (dept or title.lower(), svc or title.lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        normalized.append(
            {
                "title": title or desc[:60],
                "description": desc or title,
                "department_hint": dept or None,
                "service_hint": svc or None,
                "hazard_score": max((float(sig["hazard_score"]) for sig in detect_all_civic_signals(citizen_text) if sig["service"] == svc), default=0.0),
            }
        )

    probe_text = citizen_text.strip()
    deterministic = extract_deterministic_issue_items(probe_text)
    if len(normalized) <= 1 and len(deterministic) >= 2:
        represented_depts = {str(item.get("department_hint") or "") for item in normalized if item.get("department_hint")}
        if not normalized:
            return deterministic
        for det in deterministic:
            det_dept = str(det.get("department_hint") or "")
            det_svc = str(det.get("service_hint") or "")
            if det_dept and det_dept not in represented_depts:
                normalized.append(det)
                represented_depts.add(det_dept)
            elif det_dept in represented_depts and (det_dept, det_svc) not in seen_keys:
                # Avoid splitting high_voltage_hazard vs power_outage redundantly for the same dept unless clearly distinct non-hazard
                if len(llm_issues) >= 2:
                    continue
        if len(normalized) >= 2 and len(llm_issues) <= 1:
            # If the single LLM item combined two departments into one broad description, refine its description to its own issue clause
            first_dept = str(normalized[0].get("department_hint") or "")
            matching_det = next((d for d in deterministic if d.get("department_hint") == first_dept), None)
            if matching_det and len(normalized[0]["description"]) > len(matching_det["description"]) + 15:
                matching_desc = str(matching_det["description"])
                other_depts_kw = [
                    kw
                    for d in deterministic
                    if d.get("department_hint") != first_dept
                    for p in _CIVIC_SIGNAL_PATTERNS
                    if p["service"] == d.get("service_hint")
                    for kw in p["keywords"]
                ]
                lowered_first = normalized[0]["description"].lower()
                if any(kw in lowered_first for kw in other_depts_kw):
                    normalized[0]["description"] = matching_desc
                    normalized[0]["title"] = matching_det["title"]
                    normalized[0]["service_hint"] = matching_det["service_hint"]

    return normalized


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
    raise ValueError("Unknown municipal department/service pair")


def get_dynamic_radar_radius(department: str, service: str) -> float:
    return get_service_policy(department, service).radar_radius_m


def get_hazard_desk_mapping(hazard_category: str | None) -> HazardDeskMapping:
    if hazard_category and hazard_category in HAZARD_TO_DESK_MAP:
        return HAZARD_TO_DESK_MAP[hazard_category]
    return HAZARD_TO_DESK_MAP["default"]
