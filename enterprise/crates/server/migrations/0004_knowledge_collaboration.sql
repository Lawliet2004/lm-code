-- Shared knowledge, resources and collaboration.

CREATE TABLE knowledge_sources (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    kind text NOT NULL CHECK (kind IN ('upload', 'git', 'github', 'gitlab', 'confluence', 'notion', 'sharepoint')),
    category text NOT NULL DEFAULT 'documentation',
    config jsonb NOT NULL DEFAULT '{}',
    credential bytea,
    -- source: permissions come from the system the documents live in.
    -- declared: an administrator states who may read them.
    access text NOT NULL CHECK (access IN ('source', 'declared')),
    audience text[] NOT NULL DEFAULT '{}',
    project_id uuid,
    classification text NOT NULL DEFAULT 'internal' CHECK (classification IN ('public', 'internal', 'confidential', 'restricted')),
    status text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'queued', 'syncing', 'failed')),
    sync_interval_minutes integer CHECK (sync_interval_minutes BETWEEN 5 AND 10080),
    last_synced_at timestamptz,
    last_error text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, name),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE
);

CREATE TABLE knowledge_documents (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    source_id uuid NOT NULL,
    external_id text NOT NULL,
    title text NOT NULL,
    url text,
    version integer NOT NULL DEFAULT 1,
    content_hash text NOT NULL,
    -- Who may read it: organization, team:<id>, user:<id>, project:<id> or
    -- email:<address>. An empty list means nobody.
    acl text[] NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id),
    UNIQUE (source_id, external_id),
    FOREIGN KEY (org_id, source_id) REFERENCES knowledge_sources (org_id, id) ON DELETE CASCADE
);
CREATE INDEX knowledge_documents_acl ON knowledge_documents USING gin (acl);

CREATE TABLE knowledge_versions (
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    version integer NOT NULL,
    content_hash text NOT NULL,
    content text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (document_id, version),
    FOREIGN KEY (org_id, document_id) REFERENCES knowledge_documents (org_id, id) ON DELETE CASCADE
);

CREATE TABLE knowledge_chunks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    document_id uuid NOT NULL,
    ordinal integer NOT NULL,
    heading text NOT NULL DEFAULT '',
    content text NOT NULL,
    search tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', heading), 'A') || setweight(to_tsvector('english', content), 'B')
    ) STORED,
    embedding real[],
    embedding_model text,
    UNIQUE (document_id, ordinal),
    FOREIGN KEY (org_id, document_id) REFERENCES knowledge_documents (org_id, id) ON DELETE CASCADE
);
CREATE INDEX knowledge_chunks_search ON knowledge_chunks USING gin (search);
CREATE INDEX knowledge_chunks_org ON knowledge_chunks (org_id, document_id);

CREATE TABLE knowledge_evaluations (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL,
    -- [{"question": "...", "documentIds": ["..."]}]
    cases jsonb NOT NULL,
    results jsonb,
    run_at timestamptz,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE resources (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('skill', 'prompt', 'standard', 'checklist', 'workflow', 'plugin', 'connector', 'projectTemplate', 'instructions', 'agent')),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description text NOT NULL DEFAULT '',
    category text NOT NULL DEFAULT '',
    published_version integer,
    -- Installed without asking and cannot be turned off.
    mandatory boolean NOT NULL DEFAULT false,
    -- Empty means the whole organization.
    team_ids uuid[] NOT NULL DEFAULT '{}',
    deprecated_at timestamptz,
    deprecation_note text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, kind, name),
    UNIQUE (org_id, id)
);

CREATE TABLE resource_versions (
    org_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    version integer NOT NULL,
    content jsonb NOT NULL,
    -- Permissions the content asks for, computed by the server.
    capabilities text[] NOT NULL DEFAULT '{}',
    content_hash text NOT NULL,
    note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'inReview', 'approved', 'rejected', 'published', 'withdrawn')),
    author_id uuid,
    reviewer_id uuid,
    review_note text,
    reviewed_at timestamptz,
    key_id text,
    signature text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (resource_id, version),
    FOREIGN KEY (org_id, resource_id) REFERENCES resources (org_id, id) ON DELETE CASCADE
);

CREATE TABLE resource_installs (
    org_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    user_id uuid NOT NULL,
    version integer NOT NULL,
    installed_at timestamptz NOT NULL DEFAULT now(),
    uses bigint NOT NULL DEFAULT 0,
    last_used_at timestamptz,
    PRIMARY KEY (resource_id, user_id),
    FOREIGN KEY (org_id, resource_id) REFERENCES resources (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE shares (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    project_id uuid,
    kind text NOT NULL CHECK (kind IN ('conversation', 'artifact')),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    owner_id uuid NOT NULL,
    classification text NOT NULL CHECK (classification IN ('public', 'internal', 'confidential', 'restricted')),
    -- Encrypted. Removed when the share is revoked or expires.
    payload bytea,
    payload_hash text NOT NULL,
    audience text[] NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, owner_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE comments (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    share_id uuid NOT NULL,
    author_id uuid NOT NULL,
    body text NOT NULL CHECK (length(body) BETWEEN 1 AND 8000),
    mentions uuid[] NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    FOREIGN KEY (org_id, share_id) REFERENCES shares (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, author_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE reviews (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    share_id uuid NOT NULL,
    requester_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changesRequested')),
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    UNIQUE (share_id, reviewer_id),
    FOREIGN KEY (org_id, share_id) REFERENCES shares (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, requester_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, reviewer_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

-- Runs of shared workflows and tasks, reported by the devices that ran them.
CREATE TABLE workflow_runs (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    resource_id uuid,
    resource_version integer,
    title text NOT NULL,
    status text NOT NULL CHECK (status IN ('requested', 'running', 'succeeded', 'failed', 'cancelled')),
    requested_by uuid NOT NULL,
    executed_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, resource_id) REFERENCES resources (org_id, id) ON DELETE SET NULL (resource_id),
    FOREIGN KEY (org_id, requested_by) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE activity (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    actor_id uuid,
    action text NOT NULL,
    subject text NOT NULL,
    subject_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE
);
CREATE INDEX activity_project ON activity (org_id, project_id, id DESC);

CREATE TABLE notifications (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    link text,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX notifications_user ON notifications (org_id, user_id, id DESC);

CREATE TABLE deletion_requests (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id uuid NOT NULL,
    reason text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
    requested_by uuid,
    run_after timestamptz NOT NULL,
    completed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
