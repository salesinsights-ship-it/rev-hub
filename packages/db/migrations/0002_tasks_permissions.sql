-- Stage 7: who can see and change tasks. The PRD matrix has no task row, so tasks follow the record rules:
-- Sales Manager works on the team's tasks, a Sales Rep on their own, Manager and Read Only can look.
-- Super Admin and Org Admin already have every right through their '*' rows. Safe to re-run.
SET @org := '00000000-0000-7000-8000-000000000001';

INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, CONCAT('00000000-0000-7000-8000-000000000', r.role), 'task', r.action, r.scope
FROM (
  SELECT '403' role, 'view' action, 'team' scope UNION ALL
  SELECT '403', 'create', 'team' UNION ALL SELECT '403', 'edit', 'team' UNION ALL SELECT '403', 'delete', 'team' UNION ALL
  SELECT '404', 'view', 'all' UNION ALL
  SELECT '405', 'view', 'own' UNION ALL
  SELECT '405', 'create', 'own' UNION ALL SELECT '405', 'edit', 'own' UNION ALL SELECT '405', 'delete', 'own' UNION ALL
  SELECT '406', 'view', 'all'
) r;

-- Saved views (PRD: everyone can create them; Read Only keeps them private, shown here as scope 'own').
INSERT IGNORE INTO role_permissions (org_id, role_id, object_key, action, scope)
SELECT @org, CONCAT('00000000-0000-7000-8000-000000000', r.role), 'saved_view', 'create', r.scope
FROM (SELECT '403' role, 'all' scope UNION ALL SELECT '404', 'all' UNION ALL SELECT '405', 'all' UNION ALL SELECT '406', 'own') r;
