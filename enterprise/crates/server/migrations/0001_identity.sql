-- Organizations, people, sessions and devices.
-- Every tenant table carries org_id. Composite foreign keys that include it
-- make a reference to another tenant's row impossible.

CREATE TABLE organizations (
    id uuid PRIMARY KEY,
    slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    settings jsonb NOT NULL DEFAULT '{}',
    -- Raised by every change that can affect a device's policy.
    policy_revision bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    suspended_at timestamptz
);

CREATE TABLE signing_keys (
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    key_id text NOT NULL,
    public_key text NOT NULL,
    private_key bytea NOT NULL,
    -- The previous key signs its replacement, so devices can follow a rotation.
    endorsed_by text,
    endorsement text,
    created_at timestamptz NOT NULL DEFAULT now(),
    retired_at timestamptz,
    PRIMARY KEY (org_id, key_id)
);

CREATE TABLE users (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    email text NOT NULL CHECK (email = lower(email) AND position('@' in email) > 1),
    name text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'deactivated')),
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'sso', 'scim')),
    external_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz,
    deactivated_at timestamptz,
    UNIQUE (org_id, email),
    UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX users_external ON users (org_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE teams (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    kind text NOT NULL DEFAULT 'team' CHECK (kind IN ('team', 'department')),
    parent_id uuid,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description text NOT NULL DEFAULT '',
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'scim')),
    external_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, name),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, parent_id) REFERENCES teams (org_id, id),
    CHECK (parent_id IS DISTINCT FROM id)
);

CREATE TABLE team_members (
    org_id uuid NOT NULL,
    team_id uuid NOT NULL,
    user_id uuid NOT NULL,
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (team_id, user_id),
    FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX team_members_user ON team_members (org_id, user_id);

CREATE TABLE projects (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description text NOT NULL DEFAULT '',
    team_id uuid,
    -- Repository URLs or folder names that identify the project on a device.
    matchers text[] NOT NULL DEFAULT '{}',
    classification text NOT NULL DEFAULT 'internal' CHECK (classification IN ('public', 'internal', 'confidential', 'restricted')),
    cost_label text,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    UNIQUE (org_id, name),
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE SET NULL (team_id),
    FOREIGN KEY (org_id, created_by) REFERENCES users (org_id, id) ON DELETE SET NULL (created_by)
);

CREATE TABLE project_members (
    org_id uuid NOT NULL,
    project_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL DEFAULT 'member' CHECK (role IN ('manager', 'member', 'viewer')),
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, user_id),
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX project_members_user ON project_members (org_id, user_id);

CREATE TABLE roles (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
    description text NOT NULL DEFAULT '',
    permissions text[] NOT NULL,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, name),
    UNIQUE (org_id, id)
);

CREATE TABLE role_assignments (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    -- Exactly one of a built-in role name and a custom role.
    builtin text,
    role_id uuid,
    scope text NOT NULL DEFAULT 'organization' CHECK (scope IN ('organization', 'team', 'project')),
    team_id uuid,
    project_id uuid,
    granted_by uuid,
    granted_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((builtin IS NULL) <> (role_id IS NULL)),
    CHECK ((scope = 'team') = (team_id IS NOT NULL)),
    CHECK ((scope = 'project') = (project_id IS NOT NULL)),
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, role_id) REFERENCES roles (org_id, id),
    FOREIGN KEY (org_id, team_id) REFERENCES teams (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX role_assignments_once ON role_assignments
    (org_id, user_id, COALESCE(builtin, role_id::text), scope, COALESCE(team_id, project_id, org_id));

CREATE TABLE role_history (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id uuid NOT NULL,
    role text NOT NULL,
    scope text NOT NULL,
    scope_id uuid,
    change text NOT NULL CHECK (change IN ('granted', 'revoked')),
    changed_by uuid,
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX role_history_user ON role_history (org_id, user_id, id DESC);

CREATE TABLE auth_connections (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('entra', 'okta', 'google', 'keycloak', 'saml-broker', 'oidc')),
    issuer text NOT NULL,
    client_id text NOT NULL,
    client_secret bytea,
    allowed_domains text[] NOT NULL DEFAULT '{}',
    -- Create an account at first sign-in.
    provision boolean NOT NULL DEFAULT false,
    default_role text NOT NULL DEFAULT 'member' CHECK (default_role IN ('member', 'developer')),
    require_mfa boolean NOT NULL DEFAULT false,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (org_id, id)
);

CREATE TABLE identities (
    org_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    subject text NOT NULL,
    user_id uuid NOT NULL,
    linked_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (connection_id, subject),
    FOREIGN KEY (org_id, connection_id) REFERENCES auth_connections (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE login_transactions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    connection_id uuid,
    state_hash text UNIQUE,
    nonce text,
    pkce_verifier bytea,
    -- Ties the browser that started the sign-in to the one that finishes it.
    browser_hash text NOT NULL,
    -- Set when a desktop app is waiting for the result.
    desktop_redirect text,
    desktop_state text,
    desktop_challenge text,
    expires_at timestamptz NOT NULL
);

CREATE TABLE auth_codes (
    code_hash text PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    challenge text NOT NULL,
    method text NOT NULL,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

-- One-time codes for the first owner and for recovery.
CREATE TABLE setup_codes (
    code_hash text PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('setup', 'recovery', 'invite')),
    created_by uuid,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);

CREATE TABLE devices (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    platform text NOT NULL,
    os_version text NOT NULL DEFAULT '',
    app_version text NOT NULL DEFAULT '',
    -- Reported by the app: managed by a file that needs administrator rights.
    os_managed boolean NOT NULL DEFAULT false,
    enrolled_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoked_by uuid,
    policy_revision bigint,
    policy_status text NOT NULL DEFAULT 'pending' CHECK (policy_status IN ('pending', 'applied', 'stale', 'failed')),
    policy_error text,
    policy_reported_at timestamptz,
    last_audit_seq bigint NOT NULL DEFAULT 0,
    audit_backlog bigint NOT NULL DEFAULT 0,
    UNIQUE (org_id, id),
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE
);
CREATE INDEX devices_user ON devices (org_id, user_id);

CREATE TABLE sessions (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('console', 'desktop')),
    token_hash text NOT NULL UNIQUE,
    refresh_hash text UNIQUE,
    -- Seeing this again means a refresh token was copied.
    used_refresh_hashes text[] NOT NULL DEFAULT '{}',
    device_id uuid,
    method text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    -- No refresh can extend a session past this point.
    ends_at timestamptz NOT NULL,
    revoked_at timestamptz,
    client text NOT NULL DEFAULT '',
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, device_id) REFERENCES devices (org_id, id) ON DELETE CASCADE
);
CREATE INDEX sessions_user ON sessions (org_id, user_id);

CREATE TABLE api_tokens (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name text NOT NULL,
    purpose text NOT NULL CHECK (purpose IN ('scim', 'siem', 'gateway')),
    token_hash text NOT NULL UNIQUE,
    hint text NOT NULL,
    -- A gateway key acts for one person, so policies and budgets apply.
    user_id uuid,
    project_id uuid,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    expires_at timestamptz,
    revoked_at timestamptz,
    CHECK ((purpose = 'gateway') = (user_id IS NOT NULL)),
    FOREIGN KEY (org_id, user_id) REFERENCES users (org_id, id) ON DELETE CASCADE,
    FOREIGN KEY (org_id, project_id) REFERENCES projects (org_id, id) ON DELETE CASCADE
);
