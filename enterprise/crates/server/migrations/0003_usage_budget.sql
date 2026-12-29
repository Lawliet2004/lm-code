-- Providers, usage and budgets. Money is stored in millionths of a US dollar.

CREATE TABLE providers (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    api text NOT NULL CHECK (api IN ('openai', 'anthropic')),
    base_url text NOT NULL,
    credential bytea,
    enabled boolean NOT NULL DEFAULT true,
    timeout_seconds integer NOT NULL DEFAULT 600 CHECK (timeout_seconds BETWEEN 5 AND 3600),
    max_retries integer NOT NULL DEFAULT 2 CHECK (max_retries BETWEEN 0 AND 5),
    health text NOT NULL DEFAULT 'unknown' CHECK (health IN ('unknown', 'healthy', 'degraded', 'down')),
    health_checked_at timestamptz,
    health_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, name),
    UNIQUE (org_id, id)
);

CREATE TABLE models (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    provider_id uuid NOT NULL,
    -- The name people use, and the name sent to the provider.
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    upstream_name text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    context_tokens integer CHECK (context_tokens > 0),
    max_output_tokens integer CHECK (max_output_tokens > 0),
    -- Tried in order after a failure, only when a policy allows fallback.
    fallback_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, name),
    UNIQUE (org_id, id),
    CHECK (fallback_id IS DISTINCT FROM id),
    FOREIGN KEY (org_id, provider_id) REFERENCES providers (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, fallback_id) REFERENCES models (org_id, id) ON DELETE SET NULL (fallback_id)
);

-- Prices per million tokens, entered by an administrator.
CREATE TABLE prices (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    provider text NOT NULL,
    model text NOT NULL,
    input_micros bigint NOT NULL CHECK (input_micros >= 0),
    output_micros bigint NOT NULL CHECK (output_micros >= 0),
    cached_micros bigint CHECK (cached_micros >= 0),
    request_micros bigint NOT NULL DEFAULT 0 CHECK (request_micros >= 0),
    effective_from timestamptz NOT NULL DEFAULT now(),
    created_by uuid,
    UNIQUE (org_id, provider, model, effective_from)
);

CREATE TABLE usage_records (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id),
    -- Chosen by the client. A repeated upload cannot be counted twice.
    request_id text NOT NULL,
    occurred_at timestamptz NOT NULL,
    user_id uuid,
    device_id uuid,
    project_id uuid,
    team_id uuid,
    source text NOT NULL CHECK (source IN ('gateway', 'device')),
    path text NOT NULL DEFAULT 'chat',
    provider text NOT NULL,
    model text NOT NULL DEFAULT '',
    input_tokens bigint CHECK (input_tokens >= 0),
    output_tokens bigint CHECK (output_tokens >= 0),
    cached_tokens bigint CHECK (cached_tokens >= 0),
    reasoning_tokens bigint CHECK (reasoning_tokens >= 0),
    tool_calls integer NOT NULL DEFAULT 0 CHECK (tool_calls >= 0),
    latency_ms bigint CHECK (latency_ms >= 0),
    failed boolean NOT NULL DEFAULT false,
    -- reported: by the provider. estimated: counted by us. unavailable: unknown.
    token_basis text NOT NULL CHECK (token_basis IN ('reported', 'estimated', 'unavailable')),
    cost_micros bigint CHECK (cost_micros >= 0),
    cost_basis text NOT NULL CHECK (cost_basis IN ('priced', 'estimated', 'unavailable')),
    cost_label text,
    UNIQUE (org_id, request_id),
    CHECK ((cost_basis = 'unavailable') = (cost_micros IS NULL))
);
CREATE INDEX usage_time ON usage_records (org_id, occurred_at DESC);
CREATE INDEX usage_user ON usage_records (org_id, user_id, occurred_at DESC);

CREATE TABLE budgets (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    scope text NOT NULL CHECK (scope IN ('organization', 'department', 'team', 'user', 'project', 'provider', 'model', 'label')),
    -- A row ID, or a provider, model or label pattern.
    scope_value text,
    period text NOT NULL CHECK (period IN ('daily', 'monthly', 'custom')),
    period_days integer CHECK (period_days BETWEEN 1 AND 366),
    anchor date NOT NULL DEFAULT CURRENT_DATE,
    limit_micros bigint NOT NULL CHECK (limit_micros > 0),
    hard boolean NOT NULL DEFAULT false,
    -- Refuse usage whose cost cannot be measured. Only used with a hard limit.
    block_unmeasured boolean NOT NULL DEFAULT true,
    thresholds integer[] NOT NULL DEFAULT '{50,80,100}',
    enabled boolean NOT NULL DEFAULT true,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    CHECK ((scope = 'organization') = (scope_value IS NULL)),
    CHECK ((period = 'custom') = (period_days IS NOT NULL))
);

CREATE TABLE budget_periods (
    org_id uuid NOT NULL,
    budget_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    spent_micros bigint NOT NULL DEFAULT 0 CHECK (spent_micros >= 0),
    reserved_micros bigint NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
    -- Extra spending an administrator approved for this period.
    extra_micros bigint NOT NULL DEFAULT 0 CHECK (extra_micros >= 0),
    alerted integer NOT NULL DEFAULT 0,
    PRIMARY KEY (budget_id, starts_at),
    FOREIGN KEY (org_id, budget_id) REFERENCES budgets (org_id, id) ON DELETE CASCADE
);

CREATE TABLE budget_reservations (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    request_id text NOT NULL,
    user_id uuid NOT NULL,
    amount_micros bigint NOT NULL CHECK (amount_micros >= 0),
    status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'settled', 'released', 'expired')),
    -- What is needed to charge the reservation if the client never reports.
    usage jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    UNIQUE (org_id, request_id)
);
CREATE INDEX reservations_held ON budget_reservations (expires_at) WHERE status = 'held';

CREATE TABLE budget_holds (
    org_id uuid NOT NULL,
    reservation_id uuid NOT NULL REFERENCES budget_reservations(id) ON DELETE CASCADE,
    budget_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    PRIMARY KEY (reservation_id, budget_id),
    FOREIGN KEY (budget_id, starts_at) REFERENCES budget_periods (budget_id, starts_at) ON DELETE CASCADE
);
