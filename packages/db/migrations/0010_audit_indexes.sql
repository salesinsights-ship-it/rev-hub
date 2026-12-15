-- System audit 2026-12-12. Additive only: the one foreign key without an index (deleting a custom field looks up
-- its role permissions by property). No data is changed.
CREATE INDEX IF NOT EXISTS ix_property_permissions_property ON property_permissions (property_id);
-- Foreign keys with no index on the record column (all small tables; makes deletes of the parent row cheap and the
-- Database health page's index check accurate).
CREATE INDEX IF NOT EXISTS ix_teams_manager ON teams (org_id, manager_user_id);
CREATE INDEX IF NOT EXISTS ix_user_roles_user ON user_roles (org_id, user_id);
CREATE INDEX IF NOT EXISTS ix_auth_accounts_user ON auth_accounts (org_id, user_id);
CREATE INDEX IF NOT EXISTS ix_policy_acceptances_user ON policy_acceptances (org_id, user_id);
CREATE INDEX IF NOT EXISTS ix_reports_owner ON reports (org_id, owner_id);
CREATE INDEX IF NOT EXISTS ix_custom_integrations_created_by ON custom_integrations (org_id, created_by);
CREATE INDEX IF NOT EXISTS ix_email_templates_created_by ON email_templates (org_id, created_by);
CREATE INDEX IF NOT EXISTS ix_leads_branch ON leads (org_id, branch_id);
CREATE INDEX IF NOT EXISTS ix_activity_links_activity ON activity_links (org_id, activity_id);
CREATE INDEX IF NOT EXISTS ix_segment_members_segment ON segment_members (org_id, segment_id);
CREATE INDEX IF NOT EXISTS ix_segment_size_daily_segment ON segment_size_daily (org_id, segment_id);
CREATE INDEX IF NOT EXISTS ix_webhook_deliveries_integration ON webhook_deliveries (org_id, integration_id);
-- The other foreign keys without an index on the record column (configuration tables).
CREATE INDEX IF NOT EXISTS ix_team_members_team_id ON team_members (org_id, team_id);
CREATE INDEX IF NOT EXISTS ix_role_permissions_role_id ON role_permissions (org_id, role_id);
CREATE INDEX IF NOT EXISTS ix_user_roles_role_id ON user_roles (org_id, role_id);
CREATE INDEX IF NOT EXISTS ix_property_definitions_group_id ON property_definitions (org_id, group_id);
CREATE INDEX IF NOT EXISTS ix_property_permissions_role_id ON property_permissions (org_id, role_id);
CREATE INDEX IF NOT EXISTS ix_pipelines_product_id ON pipelines (org_id, product_id);
CREATE INDEX IF NOT EXISTS ix_leads_product_id ON leads (org_id, product_id);
CREATE INDEX IF NOT EXISTS ix_associations_association_type_id ON associations (org_id, association_type_id);
CREATE INDEX IF NOT EXISTS ix_workflows_object_type_id ON workflows (org_id, object_type_id);
CREATE INDEX IF NOT EXISTS ix_segments_object_type_id ON segments (org_id, object_type_id);
CREATE INDEX IF NOT EXISTS ix_workflow_versions_workflow_id ON workflow_versions (org_id, workflow_id);
CREATE INDEX IF NOT EXISTS ix_workflow_runs_workflow_version_id ON workflow_runs (org_id, workflow_version_id);
CREATE INDEX IF NOT EXISTS ix_imports_object_type_id ON imports (org_id, object_type_id);
CREATE INDEX IF NOT EXISTS ix_exports_object_type_id ON exports (org_id, object_type_id);
CREATE INDEX IF NOT EXISTS ix_enrichment_suggestions_api_key_id ON enrichment_suggestions (org_id, api_key_id);
CREATE INDEX IF NOT EXISTS ix_email_batches_template_id ON email_batches (org_id, template_id);
CREATE INDEX IF NOT EXISTS ix_email_batches_account_id ON email_batches (org_id, account_id);
CREATE INDEX IF NOT EXISTS ix_deal_line_items_product_id ON deal_line_items (org_id, product_id);
