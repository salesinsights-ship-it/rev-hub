-- Stage 6/7: default role permissions (PRD section 5), PRD starter deal stages,
-- PRD lead statuses, and the built-in association labels (PRD section 3).
-- Safe to re-run.
SET @org := '00000000-0000-7000-8000-000000000001';

-- ---------------------------------------------------------------------
-- Role permissions (PRD section 5). Object keys: contact, school_branch,
-- school_group, lead, deal; "records" rows are written once per key.
-- Org Admin has the same rights as Super Admin.
-- ---------------------------------------------------------------------
INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, '00000000-0000-7000-8000-000000000402', '*', a.action, 'all'
FROM (SELECT 'view' AS action UNION ALL SELECT 'create' UNION ALL SELECT 'edit'
      UNION ALL SELECT 'delete' UNION ALL SELECT 'bulk_edit' UNION ALL SELECT 'import'
      UNION ALL SELECT 'export' UNION ALL SELECT 'manage') a;

-- role, object, action, scope for Sales Manager (403), Manager (404), Sales Rep (405), Read Only (406)
INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, CONCAT('00000000-0000-7000-8000-000000000', r.role), o.obj, r.action, r.scope
FROM (SELECT 'contact' obj UNION ALL SELECT 'school_branch' UNION ALL SELECT 'school_group' UNION ALL SELECT 'lead') o
JOIN (
  SELECT '403' role, 'view' action, 'all' scope UNION ALL
  SELECT '403', 'create', 'team' UNION ALL SELECT '403', 'edit', 'team' UNION ALL
  SELECT '403', 'delete', 'team' UNION ALL SELECT '403', 'bulk_edit', 'team' UNION ALL
  SELECT '403', 'export', 'team' UNION ALL SELECT '403', 'import', 'all' UNION ALL
  SELECT '404', 'view', 'all' UNION ALL
  SELECT '405', 'view', 'all' UNION ALL
  SELECT '405', 'create', 'own' UNION ALL SELECT '405', 'edit', 'own' UNION ALL
  SELECT '405', 'bulk_edit', 'own' UNION ALL
  SELECT '406', 'view', 'all'
) r;

INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, CONCAT('00000000-0000-7000-8000-000000000', r.role), 'deal', r.action, r.scope
FROM (
  SELECT '403' role, 'view' action, 'team' scope UNION ALL
  SELECT '403', 'create', 'team' UNION ALL SELECT '403', 'edit', 'team' UNION ALL
  SELECT '403', 'delete', 'team' UNION ALL SELECT '403', 'bulk_edit', 'team' UNION ALL
  SELECT '403', 'export', 'team' UNION ALL SELECT '403', 'import', 'all' UNION ALL
  SELECT '404', 'view', 'all' UNION ALL
  SELECT '405', 'view', 'team' UNION ALL
  SELECT '405', 'create', 'own' UNION ALL SELECT '405', 'edit', 'own' UNION ALL
  SELECT '405', 'bulk_edit', 'own' UNION ALL
  SELECT '406', 'view', 'all'
) r;

-- ---------------------------------------------------------------------
-- Starter deal stages from the PRD (section 3), replacing the earlier
-- examples. Only stages that no deal uses are replaced.
-- ---------------------------------------------------------------------
DELETE FROM pipeline_stages
WHERE org_id = @org
  AND pipeline_id IN ('00000000-0000-7000-8000-000000000301', '00000000-0000-7000-8000-000000000302',
                      '00000000-0000-7000-8000-000000000303', '00000000-0000-7000-8000-000000000304')
  AND name IN ('Demo done', 'Won', 'Lost')
  AND NOT EXISTS (SELECT 1 FROM deals d WHERE d.org_id = pipeline_stages.org_id AND d.stage_id = pipeline_stages.id);

UPDATE pipeline_stages SET probability = 20
WHERE org_id = @org AND name = 'Qualified' AND id LIKE '00000000-0000-7000-8000-0000000%02';

INSERT IGNORE INTO pipeline_stages (id, org_id, pipeline_id, name, position, probability, state)
SELECT CONCAT('00000000-0000-7000-8000-0000000', RIGHT(p.id, 3), LPAD(s.pos, 2, '0')), @org, p.id, s.name, s.pos, s.prob, s.state
FROM pipelines p
JOIN (SELECT 3 pos, 'Discovery call' name, 40 prob, 'open' state UNION ALL
      SELECT 4, 'Proposal sent', 60, 'open' UNION ALL
      SELECT 5, 'Negotiation', 80, 'open' UNION ALL
      SELECT 6, 'Closed won', 100, 'won' UNION ALL
      SELECT 7, 'Closed lost', 0, 'lost') s
WHERE p.org_id = @org
  AND NOT EXISTS (SELECT 1 FROM pipeline_stages x WHERE x.pipeline_id = p.id AND x.position = s.pos);

UPDATE pipeline_stages SET probability = 60
WHERE org_id = @org AND name = 'Proposal sent' AND id LIKE '00000000-0000-7000-8000-0000000%04';

-- ---------------------------------------------------------------------
-- Lead statuses from the PRD: New, Attempting, Connected, Qualified,
-- Disqualified. A converted lead stays Qualified and points to its deal.
-- ---------------------------------------------------------------------
UPDATE leads SET status = 'attempting' WHERE status = 'working';
UPDATE leads SET status = 'qualified' WHERE status = 'converted';
ALTER TABLE leads MODIFY COLUMN status
  ENUM('new','attempting','connected','qualified','disqualified') NOT NULL DEFAULT 'new';

-- ---------------------------------------------------------------------
-- Built-in association labels (PRD section 3). Admins add more in Stage 8.
-- ---------------------------------------------------------------------
INSERT IGNORE INTO association_types (id, org_id, from_type, to_type, label, inverse_label, max_per_from, is_system) VALUES
 ('00000000-0000-7000-8000-000000000601', @org, 'contact', 'school_branch', 'Also covers',     'Also covered by', NULL, TRUE),
 ('00000000-0000-7000-8000-000000000602', @org, 'contact', 'school_branch', 'Former',          'Former contact',  NULL, TRUE),
 ('00000000-0000-7000-8000-000000000611', @org, 'deal',    'school_branch', 'Primary',         'Primary deal',    1,    TRUE),
 ('00000000-0000-7000-8000-000000000612', @org, 'deal',    'school_branch', 'Also covers',     'Group deal',      NULL, TRUE),
 ('00000000-0000-7000-8000-000000000613', @org, 'deal',    'school_group',  'Group deal',      'Group deal',      NULL, TRUE),
 ('00000000-0000-7000-8000-000000000621', @org, 'deal',    'contact',       'Decision maker',  'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000622', @org, 'deal',    'contact',       'Influencer',      'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000623', @org, 'deal',    'contact',       'Champion',        'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000624', @org, 'deal',    'contact',       'Billing contact', 'Deal',            NULL, TRUE),
 ('00000000-0000-7000-8000-000000000625', @org, 'deal',    'contact',       'Involved',        'Deal',            NULL, TRUE);
