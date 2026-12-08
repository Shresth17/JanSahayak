-- PostgreSQL + PostGIS + pgvector schema for JanSahayak Civic Grievance Agent
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS master_cases (
    case_id TEXT PRIMARY KEY,
    department TEXT NOT NULL,
    service TEXT NOT NULL,
    issue_summary TEXT NOT NULL,
    urgency TEXT NOT NULL,
    urgency_score DOUBLE PRECISION NOT NULL DEFAULT 45.0,
    daily_urgency_escalation BOOLEAN NOT NULL DEFAULT FALSE,
    daily_urgency_increment DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    escalation_reason TEXT,
    sla_hours INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'OPEN', -- OPEN, IN_PROGRESS, CLOSED, REOPENED_L2
    escalation_level INTEGER NOT NULL DEFAULT 0, -- 0=L0, 1=L1, 2=L2
    ward_or_gp TEXT,
    geom GEOGRAPHY(Point, 4326),
    lat DOUBLE PRECISION,
    lon DOUBLE PRECISION,
    embedding vector(384) NOT NULL,
    unique_reporter_count INTEGER NOT NULL DEFAULT 1,
    base_priority DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    priority_score DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    assigned_queue TEXT,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    aging_anchor_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    work_started_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_master_cases_dept_service ON master_cases (department, service);
CREATE INDEX IF NOT EXISTS idx_master_cases_geom ON master_cases USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_master_cases_embedding ON master_cases USING ivfflat (embedding vector_cosine_ops) WITH (lists = 50);

CREATE TABLE IF NOT EXISTS case_citizens (
    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
    citizen_hash TEXT NOT NULL,
    first_reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    report_count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (case_id, citizen_hash)
);

CREATE TABLE IF NOT EXISTS case_reports (
    case_id TEXT NOT NULL REFERENCES master_cases(case_id) ON DELETE CASCADE,
    report_id TEXT NOT NULL,
    summary TEXT NOT NULL,
    kind TEXT NOT NULL,
    details JSONB,
    closed_at TIMESTAMPTZ,
    closed_by TEXT,
    review_started_at TIMESTAMPTZ,
    review_started_by TEXT,
    resolution_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (case_id, report_id)
);
CREATE INDEX IF NOT EXISTS idx_case_reports_case ON case_reports(case_id, created_at);

CREATE TABLE IF NOT EXISTS p0_incidents (
    p0_master_id TEXT PRIMARY KEY,
    hazard_category TEXT NOT NULL,
    desk_queue TEXT NOT NULL,
    geom GEOGRAPHY(Point, 4326) NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lon DOUBLE PRECISION NOT NULL,
    report_count INTEGER NOT NULL DEFAULT 1,
    citizen_hashes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_p0_incidents_geom ON p0_incidents USING GIST (geom);

CREATE TABLE IF NOT EXISTS dm_audit_feed (
    event_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS triage_corrections (
    correction_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    stage TEXT NOT NULL, -- HITL_TRIAGE | HITL_OPERATOR
    original_json JSONB,
    corrected_json JSONB NOT NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_ledger (
    entry_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    case_id TEXT,
    node_name TEXT NOT NULL,
    action TEXT NOT NULL,
    details_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS dispatch_events (
    dispatch_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    case_id TEXT NOT NULL,
    queue_name TEXT NOT NULL,
    is_p0 BOOLEAN NOT NULL DEFAULT FALSE,
    receipt_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_threads (
    thread_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    interrupt_type TEXT,
    master_case_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_threads_interrupt ON agent_threads (interrupt_type);
