"""Read one officer queue page from a consistent database snapshot."""
from datetime import datetime, timezone
from typing import Any, Callable

from jansahayak.rules.ontology import DEPARTMENT_ONTOLOGY
from jansahayak.storage.base import (
    CaseGroup, DEFAULT_STARVATION_DAILY_INCREMENT, MAX_DAILY_URGENCY_INCREMENT, OPEN_REPORT_FILTER,
    URGENCY_MIN_SCORE, URGENCY_RANK,
)


def read_case_page(
    cursor, *, postgres: bool, hydrate: Callable, page: int, limit: int,
    department: str | None, status: str | None, search: str | None,
    as_of: datetime | None, summary_only: bool, case_group: CaseGroup | None = None,
) -> dict[str, Any]:
    if page < 1 or limit < 1:
        raise ValueError("Page and limit must be positive")
    stamp = as_of or datetime.now(timezone.utc)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    param = "%s" if postgres else "?"
    low, high = ("LEAST", "GREATEST") if postgres else ("MIN", "MAX")
    clauses, args = [], []
    if department:
        clauses.append(f"LOWER(department) = LOWER({param})")
        args.append(department.strip())
    if search and search.strip():
        fields = ("case_id", "issue_summary", "department", "service", "ward_or_gp")
        contains = "STRPOS" if postgres else "INSTR"
        clauses.append("(" + " OR ".join(
            f"{contains}(LOWER({field}), LOWER({param})) > 0" for field in fields
        ) + ")")
        args.extend([search.strip()] * len(fields))
    scope_where = " WHERE " + " AND ".join(clauses) if clauses else ""
    resolved = "status IN ('CLOSED', 'RESOLVED')"
    filters = []
    status_args = []
    if case_group == "resolved":
        filters.append(resolved)
    elif case_group == "active":
        filters.append(f"NOT ({resolved})")
    if status:
        filters.append(f"status = {param}")
        status_args.append(status.strip().upper())
    selection = " AND ".join(filters) or "1 = 1"
    # Tab counts share the officer's desk and search. Only the page total uses the status filter.
    cursor.execute(f"""
        SELECT COUNT(*) AS scope_total, COUNT(CASE WHEN {resolved} THEN 1 END) AS resolved_total,
               COUNT(CASE WHEN {selection} THEN 1 END) AS total,
               COUNT(CASE WHEN status = 'IN_PROGRESS' THEN 1 END) AS under_review
        FROM master_cases {scope_where}
    """, [*status_args, *args])
    counts = cursor.fetchone()
    total = counts["total"]
    where = " WHERE " + " AND ".join([*clauses, selection])
    pages = max(1, (total + limit - 1) // limit)
    current = min(page, pages)
    offset = (current - 1) * limit

    # Rank the narrow working set before joining the page to case text or report history.
    anchor = "COALESCE(aging_anchor_at, created_at)"
    elapsed = (f"FLOOR(EXTRACT(EPOCH FROM ({param}::timestamptz - {anchor})) / 86400)" if postgres
               else f"CAST((julianday({param}) - julianday({anchor})) AS INTEGER)")
    tier_rank = "CASE urgency " + " ".join(f"WHEN '{tier}' THEN {rank}" for tier, rank in URGENCY_RANK.items()) + " ELSE 0 END"
    aged_rank = "CASE " + " ".join(
        f"WHEN score >= {URGENCY_MIN_SCORE[tier]} THEN {rank}" for tier, rank in URGENCY_RANK.items()
    ) + " ELSE 1 END"
    elapsed_hours = (f"EXTRACT(EPOCH FROM ({param}::timestamptz - created_at)) / 3600.0" if postgres
                     else f"(julianday({param}) - julianday(created_at)) * 24.0")
    vulnerability = ("metadata_json #>> '{severity,vulnerability,points}'" if postgres
                     else "json_extract(metadata_json, '$.severity.vulnerability.points')")
    caps = "CASE service " + " ".join(
        f"WHEN '{policy.service}' THEN {policy.max_corroboration_boost}"
        for services in DEPARTMENT_ONTOLOGY.values() for policy in services.values()) + " ELSE 6 END"
    sort_columns = ("finished", "ranking_score DESC", "created_at", "case_id")
    if case_group == "resolved":
        sort_columns = ("closed_at DESC NULLS LAST", "updated_at DESC", "case_id")
    inner_order = ", ".join(sort_columns)
    outer_order = ", ".join(f"p.{column}" for column in sort_columns)
    projection = (
        "m.case_id, m.department, m.service, m.issue_summary, m.ward_or_gp, m.status, m.escalation_level, m.closed_at, "
        "p.score AS urgency_score, p.effective_rank"
        if summary_only else
        f"m.*, (SELECT COUNT(*) FROM case_reports WHERE case_id = m.case_id AND {OPEN_REPORT_FILTER}) AS open_report_count"
    )
    factors = ("intrinsic", "vulnerability", "sla_pressure", "corroboration", "recurrence", "aging")
    projection += ", p.ranking_score, " + ", ".join("p." + key for key in factors)
    cursor.execute(f"""
        WITH aged AS (
            SELECT master_cases.case_id, created_at, priority_score, unique_reporter_count, updated_at, closed_at,
                   CASE WHEN {resolved} THEN 1 ELSE 0 END AS finished,
                   CASE WHEN status IN ('OPEN', 'REOPENED_L2', 'ESCALATED_DM')
                        THEN {high}(0, {elapsed}) ELSE 0 END AS days,
                   {high}(0, {elapsed_hours}) AS hours, sla_hours,
                   r.intrinsic AS evidence_score, COALESCE(r.vulnerability, CAST({vulnerability} AS NUMERIC), 0) AS vulnerability,
                   {low}({caps}, 3.0 * LN({high}(1, unique_reporter_count))) AS corroboration,
                   CASE status WHEN 'ESCALATED_DM' THEN 20 WHEN 'REOPENED_L2' THEN 12 ELSE 0 END AS recurrence,
                   {tier_rank} AS stored_rank,
                   {low}(100, {high}(1, ROUND(CAST(urgency_score AS NUMERIC), 2))) AS base_score,
                   CASE WHEN daily_urgency_escalation AND daily_urgency_increment > 0
                        THEN ROUND(CAST({low}(daily_urgency_increment, {MAX_DAILY_URGENCY_INCREMENT}) AS NUMERIC), 2)
                        ELSE {DEFAULT_STARVATION_DAILY_INCREMENT} END AS increment
            FROM master_cases LEFT JOIN case_risk r USING(case_id) {where}
        ), scored AS (
            SELECT aged.*, COALESCE(evidence_score, {high}(0, base_score / 1.4 - vulnerability)) AS intrinsic,
                   {low}(15, days * increment) AS aging,
                   20 * POWER({low}(1, hours / {high}(1, sla_hours)), 1.3) AS sla_pressure,
                   {low}(CASE WHEN stored_rank = 4 THEN 100 ELSE {high}(base_score,84.99) END,
                         ROUND(CAST(base_score + {low}(15, days * increment) AS NUMERIC), 2)) AS score FROM aged
        ), ranked AS (
            SELECT scored.*, (intrinsic + vulnerability + sla_pressure + corroboration + recurrence + aging) AS ranking_score, CASE WHEN days > 0 THEN {high}(stored_rank, {aged_rank})
                                  ELSE stored_rank END AS effective_rank FROM scored
        ), page_rows AS (
            SELECT * FROM ranked ORDER BY {inner_order} LIMIT {param} OFFSET {param}
        )
        SELECT {projection} FROM page_rows p JOIN master_cases m ON m.case_id = p.case_id
        ORDER BY {outer_order}
    """, [stamp.isoformat(), stamp.isoformat(), *args, *status_args, limit, offset])
    tiers = {rank: tier for tier, rank in URGENCY_RANK.items()}
    cases = []
    for rank, row in enumerate(cursor.fetchall(), offset + 1):
        if summary_only:
            item = {key: row[key] for key in row.keys() if key not in factors}
            item["urgency"] = tiers.get(item.pop("effective_rank"), "P2")
            item["urgency_score"] = float(item["urgency_score"])
        else:
            item = hydrate(row, as_of=stamp)
        item["ranking_breakdown"] = {key: round(float(row[key]), 2) for key in factors}
        item["ranking_score"] = round(float(row["ranking_score"]), 2)
        item["rank"] = rank
        cases.append(item)
    return {"cases": cases, "page": current, "page_size": limit, "total": total,
            "total_pages": pages, "under_review_count": counts["under_review"],
            "resolved_total": counts["resolved_total"], "active_total": counts["scope_total"] - counts["resolved_total"]}
