-- Policies, audit trail, incidents and event delivery.

CREATE TABLE policies (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description text NOT NULL DEFAULT '',
    published_version integer,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX policies_name ON policies (org_id, lower(name)) WHERE archived_at IS NULL;

CREATE TABLE policy_versions (
    org_id uuid NOT NULL,
    policy_id uuid NOT NULL,
    version integer NOT NULL,
    document jsonb NOT NULL,
    note text NOT NULL DEFAULT '',
    author_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz,
    published_by uuid,
    -- Set when this version restores an earlier one.
    restored_from integer,
    PRIMARY KEY (policy_id, version),
    FOREIGN KEY (org_id, policy_id) REFERENCES policies (org_id, id) ON DELETE CASCADE
);

CREATE TABLE policy_assignments (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    policy_id uuid NOT NULL,
    scope text NOT NULL CHECK (scope IN ('organization', 'department', 'team', 'project', 'user', 'device')),
    team_id uuid,
    project_id uuid,
    user_id uuid,
    device_id uuid,
    assigned_by uuid,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope IN ('team', 'department')) = (team_id IS NOT NULL)),
    CHECK ((scope = 'project') = (project_id IS NOT NULL)),
    CHECK ((scope = 'user') = (user_id IS NOT NULL)),
    CHECK ((scope = 'device') = (device_id IS NOT NULL)),
    FOREIGN KEY (org_id, policy_id) REFERENCES policies (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, device_id) REFERENCES devices (org_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX policy_assignments_once ON policy_assignments
    (policy_id, scope, COALESCE(team_id, project_id, user_id, device_id, org_id));

CREATE TABLE audit_heads (
    org_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    seq bigint NOT NULL DEFAULT 0,
    hash text NOT NULL,
    -- The chain is still verifiable from here after retention removed older events.
    pruned_seq bigint NOT NULL DEFAULT 0,
    pruned_hash text NOT NULL
);

CREATE TABLE audit_events (
    org_id uuid NOT NULL REFERENCES organizations(id),
    seq bigint NOT NULL,
    id uuid NOT NULL,
    occurred_at timestamptz NOT NULL,
    received_at timestamptz NOT NULL,
    source text NOT NULL CHECK (source IN ('server', 'device', 'gateway')),
    user_id uuid,
    device_id uuid,
    project_id text,
    category text NOT NULL,
    action text NOT NULL,
    outcome text NOT NULL,
    execution text,
    target text,
    policy_id text,
    policy_version integer,
    correlation_id text,
    metadata jsonb NOT NULL DEFAULT '{}',
    -- The exact text the hash covers.
    record text NOT NULL,
    hash text NOT NULL,
    PRIMARY KEY (org_id, seq),
    UNIQUE (org_id, id)
);
CREATE INDEX audit_time ON audit_events (org_id, occurred_at DESC);
CREATE INDEX audit_category ON audit_events (org_id, category, occurred_at DESC);
CREATE INDEX audit_user ON audit_events (org_id, user_id, occurred_at DESC);

CREATE FUNCTION audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.audit_prune', true) = 'on' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit events are append-only';
END $$;
CREATE TRIGGER audit_events_guard BEFORE UPDATE OR DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION audit_append_only();
CREATE TRIGGER audit_events_truncate BEFORE TRUNCATE ON audit_events
    FOR EACH STATEMENT EXECUTE FUNCTION audit_append_only();

CREATE TABLE audit_checkpoints (
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    seq bigint NOT NULL,
    hash text NOT NULL,
    signed_at timestamptz NOT NULL,
    key_id text NOT NULL,
    signature text NOT NULL,
    PRIMARY KEY (org_id, seq)
);

CREATE TABLE incidents (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind text NOT NULL,
    severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
    title text NOT NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
    -- Repeats of the same problem raise the count instead of a new incident.
    fingerprint text NOT NULL,
    occurrences integer NOT NULL DEFAULT 1,
    user_id uuid,
    device_id uuid,
    first_event_id uuid,
    last_event_id uuid,
    assignee_id uuid,
    resolution text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz,
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, assignee_id) REFERENCES users (org_id, id) ON DELETE SET NULL (assignee_id)
);
CREATE UNIQUE INDEX incidents_open ON incidents (org_id, fingerprint) WHERE status <> 'resolved';
CREATE INDEX incidents_recent ON incidents (org_id, updated_at DESC);

CREATE TABLE incident_notes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    incident_id uuid NOT NULL,
    author_id uuid,
    change text NOT NULL,
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (org_id, incident_id) REFERENCES incidents (org_id, id) ON DELETE CASCADE
);

CREATE TABLE approvals (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('dlp', 'budget')),
    requester_id uuid NOT NULL,
    device_id uuid,
    -- Hash of what is approved. The content itself stays on the device.
    fingerprint text NOT NULL,
    summary text NOT NULL,
    details jsonb NOT NULL DEFAULT '{}',
    reason text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired')),
    decided_by uuid,
    decided_at timestamptz,
    decision_note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, requester_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX approvals_pending ON approvals (org_id, requester_id, kind, fingerprint) WHERE status = 'pending';

CREATE TABLE webhooks (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL,
    url text NOT NULL,
    format text NOT NULL DEFAULT 'json' CHECK (format IN ('json', 'splunk')),
    secret bytea NOT NULL,
    -- Empty means every category.
    categories text[] NOT NULL DEFAULT '{}',
    enabled boolean NOT NULL DEFAULT true,
    -- Position in the audit trail. Delivery resumes here after an outage.
    cursor_seq bigint NOT NULL DEFAULT 0,
    failures integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_success_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id)
);

CREATE TABLE webhook_deliveries (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    webhook_id uuid NOT NULL,
    from_seq bigint NOT NULL,
    to_seq bigint NOT NULL,
    ok boolean NOT NULL,
    status integer,
    error text,
    attempted_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (org_id, webhook_id) REFERENCES webhooks (org_id, id) ON DELETE CASCADE
);
CREATE INDEX webhook_deliveries_recent ON webhook_deliveries (org_id, webhook_id, id DESC);
