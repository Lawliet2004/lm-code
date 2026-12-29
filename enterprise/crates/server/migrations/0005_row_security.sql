-- Second tenant barrier. The server sets app.org_id for each transaction. A
-- query that forgets its organization filter still sees one tenant only, and
-- a transaction that sets nothing sees no rows at all.
--
-- app.system is set for sign-in lookups and background jobs, which have to
-- find the tenant first. FORCE applies the policies to the table owner too.

CREATE FUNCTION app_org() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('app.org_id', true), '')::uuid $$;
CREATE FUNCTION app_system() RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT coalesce(current_setting('app.system', true), '') = 'on' $$;

DO $$
DECLARE t text;
BEGIN
    FOR t IN
        SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables b USING (table_schema, table_name)
        WHERE c.table_schema = current_schema() AND c.column_name = 'org_id' AND b.table_type = 'BASE TABLE'
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format(
            'CREATE POLICY tenant ON %I USING (org_id = app_org() OR app_system()) WITH CHECK (org_id = app_org() OR app_system())', t);
    END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON organizations USING (id = app_org() OR app_system()) WITH CHECK (id = app_org() OR app_system());
