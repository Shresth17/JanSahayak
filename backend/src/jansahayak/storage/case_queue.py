"""Read one officer queue page from a consistent database snapshot."""
from datetime import datetime, timezone
from typing import Any, Callable

from jansahayak.storage.base import (
    DEFAULT_STARVATION_DAILY_INCREMENT, MAX_DAILY_URGENCY_INCREMENT, OPEN_REPORT_FILTER,
    URGENCY_MIN_SCORE, URGENCY_RANK,
)


def read_case_page(
    cursor, *, postgres: bool, hydrate: Callable, page: int, limit: int,
    department: str | None, status: str | None, search: str | None,
    as_of: datetime | None, summary_only: bool,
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
    if status:
        clauses.append(f"status = {param}")
        args.append(status.strip().upper())
    if search and search.strip():
        fields = ("case_id", "issue_summary", "department", "service", "ward_or_gp")
        contains = "STRPOS" if postgres else "INSTR"
        clauses.append("(" + " OR ".join(
            f"{contains}(LOWER({field}), LOWER({param})) > 0" for field in fields
        ) + ")")
        args.extend([search.strip()] * len(fields))
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    cursor.execute(
        "SELECT COUNT(*) AS total, COUNT(CASE WHEN status = 'IN_PROGRESS' THEN 1 END) AS under_review "
        "FROM master_cases" + where, args,
    )
    counts = cursor.fetchone()
    total = counts["total"]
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
    sort_columns = ("finished", "score DESC", "effective_rank DESC", "priority_score DESC",
                    "unique_reporter_count DESC", "updated_at DESC", "case_id")
    inner_order = ", ".join(sort_columns)
    outer_order = ", ".join(f"p.{column}" for column in sort_columns)
    projection = (
        "m.case_id, m.department, m.service, m.issue_summary, m.ward_or_gp, m.status, m.escalation_level, "
        "p.score AS urgency_score, p.effective_rank"
        if summary_only else
        f"m.*, (SELECT COUNT(*) FROM case_reports WHERE case_id = m.case_id AND {OPEN_REPORT_FILTER}) AS open_report_count"
    )
    cursor.execute(f"""
        WITH aged AS (
            SELECT case_id, priority_score, unique_reporter_count, updated_at,
                   CASE WHEN status IN ('CLOSED', 'RESOLVED') THEN 1 ELSE 0 END AS finished,
                   CASE WHEN status IN ('OPEN', 'REOPENED_L2', 'ESCALATED_DM')
                        THEN {high}(0, {elapsed}) ELSE 0 END AS days,
                   {tier_rank} AS stored_rank,
                   {low}(100, {high}(1, ROUND(CAST(urgency_score AS NUMERIC), 2))) AS base_score,
                   CASE WHEN daily_urgency_escalation AND daily_urgency_increment > 0
                        THEN ROUND(CAST({low}(daily_urgency_increment, {MAX_DAILY_URGENCY_INCREMENT}) AS NUMERIC), 2)
                        ELSE {DEFAULT_STARVATION_DAILY_INCREMENT} END AS increment
            FROM master_cases {where}
        ), scored AS (
            SELECT aged.*, {low}(100, ROUND(CAST(base_score + days * increment AS NUMERIC), 2)) AS score FROM aged
        ), ranked AS (
            SELECT scored.*, CASE WHEN days > 0 THEN {high}(stored_rank, {aged_rank})
                                  ELSE stored_rank END AS effective_rank FROM scored
        ), page_rows AS (
            SELECT * FROM ranked ORDER BY {inner_order} LIMIT {param} OFFSET {param}
        )
        SELECT {projection} FROM page_rows p JOIN master_cases m ON m.case_id = p.case_id
        ORDER BY {outer_order}
    """, [stamp.isoformat(), *args, limit, offset])
    tiers = {rank: tier for tier, rank in URGENCY_RANK.items()}
    cases = []
    for rank, row in enumerate(cursor.fetchall(), offset + 1):
        if summary_only:
            item = dict(row)
            item["urgency"] = tiers.get(item.pop("effective_rank"), "P2")
            item["urgency_score"] = float(item["urgency_score"])
        else:
            item = hydrate(row, as_of=stamp)
        item["rank"] = rank
        cases.append(item)
    return {"cases": cases, "page": current, "page_size": limit, "total": total,
            "total_pages": pages, "under_review_count": counts["under_review"]}
