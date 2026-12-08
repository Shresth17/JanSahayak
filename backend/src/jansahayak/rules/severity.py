"""Evidence-grounded severity dimensions. Queue pressure is calculated separately."""
import re

RUBRIC = {
    "domain": [
        ("life_safety_hazard", 40, r"live wire|open manhole|gas leak|on fire|building collapse|electrocution|खुला मैनहोल|गैस रिसाव|आग लगी|चिंगारी"),
        ("public_health_contamination", 32, r"contaminated water|sewage.{0,40}(?:water supply|drinking water)|air pollution|dangerous smog|वायु प्रदूषण|medical waste|stagnant floodwater|गंदा पानी|गन्दा पानी|दूषित पानी|सीवर.{0,25}पानी"),
        ("essential_utility_disruption", 24, r"no (?:drinking )?water|water (?:outage|cut|supply)|power (?:outage|cut)|burst pipe|pipeline burst|water leak|बिजली.{0,12}(?:गुल|नहीं)|पानी.{0,12}(?:बंद|नहीं|नाहीं)"),
        ("mobility_or_sanitation_block", 16, r"pothole|blocked drain|garbage|sewage|waterlogging|गड्ढ|कूड़ा|नाली|जलभराव")],
    "scope": [("critical_arterial_or_mainline",14,r"main (?:pipeline|line|road)|highway|मुख्य (?:सड़क|पाइपलाइन)"),
              ("ward_or_colony",10,r"(?:entire|whole|across the) (?:ward|colony|village)|पूरे? (?:वार्ड|गाँव|गांव|मोहल्ले)"),
              ("street_or_cluster",6,r"several (?:homes|houses)|whole street|कई घर|पूरी गली")],
    "vulnerability": [("hospital_or_clinic",15,r"hospital|clinic|अस्पताल|क्लिनिक"),("school_or_anganwadi",12,r"school|anganwadi|स्कूल|विद्यालय|आंगनवाड़ी"),
                      ("elderly_or_disabled_impacted",10,r"elderly|disabled|बुज़ुर्ग|बुजुर्ग|दिव्यांग"),("market_or_transit_hub",8,r"market|bus stand|रेलवे स्टेशन|बाज़ार|बाजार")],
    "deterioration": [("actively_worsening",10,r"gushing|sparking|rapidly rising|तेजी से बढ़|चिंगारी"),("gradual",4,r"getting worse|spreading|increasing|बढ़ रह|फैल रह")],
}
DEFAULTS = {"domain": ("routine_maintenance",8), "scope": ("individual_household",2), "vulnerability": ("none",0), "deterioration": ("static",0)}


def assess(evidence, proposed=None):
    factors = {}
    for key, rules in RUBRIC.items():
        value, points = DEFAULTS[key]
        quote = ""
        for label, weight, pattern in rules:
            match = re.search(pattern, evidence, re.I)
            if not match or re.search(r"\b(?:no|not|without)\s+(?:a |any )?$", evidence[max(0,match.start()-20):match.start()], re.I):
                continue
            value, points, quote = label, weight, match.group()
            proposal = (proposed or {}).get(key, {})
            cited = proposal.get("quote")
            if isinstance(cited, str) and cited and cited in evidence and proposal.get("value") == label and re.search(pattern, cited, re.I):
                quote = cited[:140]
            break
        factors[key] = {"value": value, "points": points, "quote": quote}
    return factors


def ground_triage(triage, state):
    from jansahayak.rules.ontology import get_service_policy
    canonical = state.get("canonical") or {}
    history = [str(m.get("text", "")) for m in state.get("conversation_history") or [] if m.get("role") == "citizen"]
    evidence = " ".join(history) if history else str(canonical.get("merged_description") or "")
    if len(state.get("pending_multi_issues") or []) > 1:
        from jansahayak.rules.ontology import extract_deterministic_issue_items
        match = next((i for i in extract_deterministic_issue_items(evidence) if i["service_hint"] == triage["service"]), None)
        if match:
            evidence = match["description"]
    factors = assess(evidence + " " + str(canonical.get("landmark") or ""), triage.get("severity_signals"))
    triage["severity_signals"] = factors
    score = sum(f["points"] for f in factors.values())
    triage["urgency_score"] = min(84, round(score * 1.4))
    triage["urgency"] = "P1" if triage["urgency_score"] >= 65 else "P2" if triage["urgency_score"] >= 35 else "P3"
    rate = factors["deterioration"]["points"]
    triage["daily_urgency_escalation"] = bool(rate)
    triage["daily_urgency_increment"] = 2 if rate == 10 else 1 if rate else 0
    triage["sla_hours"] = get_service_policy(triage["department"], triage["service"]).default_sla_hours
    triage["escalation_reason"] = None
    audio, vision = state.get("audio_result") or {}, state.get("vision_result") or {}
    uncertain = len(evidence.strip()) < 25 or audio.get("low_clarity") or (vision.get("detected_issue") and vision["detected_issue"] != triage["service"])
    if uncertain or (state.get("raw_payload") or {}).get("metadata", {}).get("location_source") == "profile":
        triage["confidence"] = min(0.8, triage["confidence"])
    return triage


def decision_evidence(state):
    from jansahayak.privacy import detect_language
    canonical = state.get("canonical") or {}
    raw = state.get("raw_payload") or {}
    audio = state.get("audio_result") or {}
    language = next(iter(canonical.get("detected_languages") or []), None)
    if not language or language == "unknown":
        language = audio.get("detected_language") or detect_language(
            audio.get("transcript") or raw.get("text") or "", raw.get("language_hint"))
    location = canonical.get("location") or raw.get("location") or (state.get("vision_result") or {}).get("exif_location")
    return {"modalities": sorted({m for event in state.get("audit_log") or [] for m in event.get("active_modalities", [])}),
            "language": language,
            "gps": bool(location), "conflicts_checked": len(canonical.get("modality_conflicts") or []),
            "pii_masked": state.get("redactions") or 0, "identity_hashed": bool(state.get("citizen_hash")),
            "human_verified": bool(state.get("human_verified")), "flags": state.get("guardrail_flags") or [],
            "severity": (state.get("triage_output") or {}).get("severity_signals") or {}}
