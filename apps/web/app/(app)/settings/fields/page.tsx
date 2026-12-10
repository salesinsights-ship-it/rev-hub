'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isAdminRole, resetFields, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, Dialog, EmptyState, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { CUSTOM_TYPES } from '@/lib/custom';
import { api, ApiError } from '@/lib/client';
import { OBJECTS } from '@/lib/objects';
import '@/components/custom-fields.css';

interface UnifiedProperty {
  id: string;
  key: string;
  name: string;
  label: string;
  defaultLabel: string;
  type: string;
  typeLabel: string;
  options: string[] | null;
  defaultOptions: string[] | null;
  required: boolean;
  systemRequired: boolean;
  helpText: string | null;
  position: number;
  archived: boolean;
  storage: 'column' | 'props';
  customized: boolean;
  choicesEditable: boolean;
  canHide: boolean;
  ref: string | null;
}

const hasChoices = (t: string) => t === 'dropdown' || t === 'multi_select';

/** Admins view, customize, add, hide, restore, and delete properties across Contacts, School branches, School groups, Leads, and Deals. */
export default function CustomFieldsSettings() {
  const me = useMe();
  const [slug, setSlug] = useState('contacts');
  const [list, setList] = useState<UnifiedProperty[] | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'custom' | 'standard'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<UnifiedProperty | 'new' | null>(null);
  const { toast, confirm } = useFeedback();
  const o = OBJECTS.find((x) => x.slug === slug)!;

  const load = useCallback(async () => {
    setError('');
    try { setList(await api<UnifiedProperty[]>('GET', `/custom-fields/all?objectType=${slug}`)); }
    catch (e) { setError((e as Error).message); }
  }, [slug]);

  useEffect(() => { setList(null); setSearch(''); load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); resetFields(); await load(); toast(done); } catch (e) { toast((e as Error).message, 'danger'); }
  };

  const liveCustom = useMemo(() => (list ?? []).filter((f) => f.storage === 'props' && !f.archived), [list]);
  const liveAll = useMemo(() => (list ?? []).filter((f) => !f.archived), [list]);
  const archivedAll = useMemo(() => (list ?? []).filter((f) => f.archived), [list]);

  const filteredLive = useMemo(() => {
    const q = search.trim().toLowerCase();
    return liveAll.filter((f) => {
      if (kindFilter === 'custom' && f.storage !== 'props') return false;
      if (kindFilter === 'standard' && f.storage !== 'column') return false;
      if (!q) return true;
      return f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q) || (f.options ?? []).some((opt) => opt.toLowerCase().includes(q));
    });
  }, [liveAll, kindFilter, search]);

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="table" title="Only CRM admins can change properties and custom fields" /></Card>;

  const moveCustom = (customIdx: number, targetIdx: number) => {
    const a = liveCustom[customIdx], b = liveCustom[targetIdx];
    if (!a || !b) return;
    run(async () => {
      await api('PATCH', `/custom-fields/${a.id}`, { position: targetIdx + 1 });
      await api('PATCH', `/custom-fields/${b.id}`, { position: customIdx + 1 });
      for (const [k, f] of liveCustom.entries()) {
        if (k !== customIdx && k !== targetIdx && f.position !== 1000 + k + 1) {
          await api('PATCH', `/custom-fields/${f.id}`, { position: k + 1 });
        }
      }
    }, 'Order saved.');
  };

  return (
    <>
      <PageHeader
        title="Custom fields & properties"
        description="View and edit all properties across Contacts, School branches, School groups, Leads, and Deals. Add custom fields or customize, hide, and remove fields anytime."
        actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add property</Button>}
      />

      <div className="segmented" role="group" aria-label="Record type">
        {OBJECTS.map((x) => (
          <button key={x.slug} type="button" aria-pressed={x.slug === slug} onClick={() => setSlug(x.slug)}>
            {x.plural}
          </button>
        ))}
      </div>

      {error && <Alert onRetry={load}>{error}</Alert>}

      <Card flush title={undefined} label={`${o.plural} properties`}>
        <div className="filter-bar">
          <input
            className="input input-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${o.plural.toLowerCase()} properties…`}
            aria-label={`Search ${o.plural.toLowerCase()} properties`}
          />
          <div className="segmented" role="group" aria-label="Property source">
            <button type="button" aria-pressed={kindFilter === 'all'} onClick={() => setKindFilter('all')}>
              All ({liveAll.length})
            </button>
            <button type="button" aria-pressed={kindFilter === 'standard'} onClick={() => setKindFilter('standard')}>
              Standard ({liveAll.filter((f) => f.storage === 'column').length})
            </button>
            <button type="button" aria-pressed={kindFilter === 'custom'} onClick={() => setKindFilter('custom')}>
              Custom ({liveCustom.length})
            </button>
          </div>
          {archivedAll.length > 0 && (
            <button type="button" className="link-btn small" style={{ marginLeft: 'auto' }} onClick={() => setShowArchived((v) => !v)}>
              {showArchived ? 'Hide hidden properties' : `Show ${archivedAll.length} hidden`}
            </button>
          )}
        </div>

        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} height={36} />)}</div>}

        {list && filteredLive.length === 0 && (
          <EmptyState
            icon="table"
            title={search || kindFilter !== 'all' ? 'No matching properties' : `No properties on ${o.plural.toLowerCase()}`}
            action={
              search || kindFilter !== 'all'
                ? <Button size="sm" onClick={() => { setSearch(''); setKindFilter('all'); }}>Reset filter</Button>
                : <Button size="sm" icon="plus" onClick={() => setEditing('new')}>Add property</Button>
            }
          >
            {kindFilter === 'custom' && !search
              ? `No custom properties on ${o.plural.toLowerCase()} yet. Click Add property to create one.`
              : undefined}
          </EmptyState>
        )}

        {filteredLive.length > 0 && (
          <ul className="cf-list">
            {filteredLive.map((f) => {
              const isCustom = f.storage === 'props';
              const customIndex = isCustom ? liveCustom.findIndex((c) => c.id === f.id) : -1;
              return (
                <li key={f.id} className="cf-row">
                  <div className="cf-row-main">
                    <span className="cf-row-title">
                      {f.label}
                      <Badge tone={isCustom ? 'brand' : 'neutral'}>{isCustom ? 'Custom' : 'Standard'}</Badge>
                      <Badge>{f.typeLabel}</Badge>
                      {f.required && <Badge tone="warning">Required</Badge>}
                      {!isCustom && f.customized && <Badge tone="info">Customized</Badge>}
                    </span>
                    <span className="cf-row-meta">
                      <code>{f.key}</code>
                      {' · '}
                      {f.options ? f.options.join(' · ') : f.helpText || (isCustom ? 'No help text' : 'Built-in CRM field')}
                    </span>
                  </div>
                  <div className="cf-row-actions">
                    {isCustom && customIndex >= 0 && (
                      <>
                        <IconButton size="sm" icon="chevronDown" className="flip" disabled={customIndex === 0} label={`Move ${f.label} up`} onClick={() => moveCustom(customIndex, customIndex - 1)} />
                        <IconButton size="sm" icon="chevronDown" disabled={customIndex === liveCustom.length - 1} label={`Move ${f.label} down`} onClick={() => moveCustom(customIndex, customIndex + 1)} />
                      </>
                    )}
                    <Button size="sm" icon="edit" onClick={() => setEditing(f)}>Edit</Button>
                    {!isCustom && f.customized && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (await confirm({ title: `Reset “${f.label}” to default?`, body: 'Restores the default label, choices, and visibility for this standard property.', confirm: 'Reset' })) {
                            await run(() => api('DELETE', `/custom-fields/standard/${slug}/${f.key}`), `“${f.defaultLabel}” reset to default.`);
                          }
                        }}
                      >
                        Reset
                      </Button>
                    )}
                    {f.canHide && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (await confirm({
                            title: `Hide “${f.label}”?`,
                            body: 'It disappears from create/edit forms and record views. Existing saved values are preserved and you can bring it back anytime.',
                            confirm: 'Hide field',
                          })) {
                            if (isCustom) {
                              await run(() => api('POST', `/custom-fields/${f.id}/archive`), `“${f.label}” hidden.`);
                            } else {
                              await run(() => api('PUT', '/custom-fields/standard', { objectType: slug, key: f.key, archived: true }), `“${f.label}” hidden.`);
                            }
                          }
                        }}
                      >
                        Hide
                      </Button>
                    )}
                    {isCustom && (
                      <Button
                        size="sm"
                        variant="danger"
                        icon="trash"
                        onClick={async () => {
                          if (await confirm({
                            title: `Remove “${f.label}” permanently?`,
                            body: 'This removes the custom property definition from forms, tables, and filters. Existing CRM records themselves will not be deleted.',
                            confirm: 'Remove property',
                            danger: true,
                          })) {
                            await run(() => api('DELETE', `/custom-fields/${f.id}`), `“${f.label}” removed.`);
                          }
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {showArchived && archivedAll.length > 0 && (
        <Card flush label="Hidden properties" title={`Hidden properties (${archivedAll.length})`}>
          <ul className="cf-list">
            {archivedAll.map((f) => {
              const isCustom = f.storage === 'props';
              return (
                <li key={f.id} className="cf-row archived">
                  <div className="cf-row-main">
                    <span className="cf-row-title">
                      {f.label}
                      <Badge tone={isCustom ? 'brand' : 'neutral'}>{isCustom ? 'Custom' : 'Standard'}</Badge>
                      <Badge>{f.typeLabel}</Badge>
                    </span>
                    <span className="cf-row-meta">Hidden from forms and detail views. Existing saved values remain intact.</span>
                  </div>
                  <div className="cf-row-actions">
                    <Button
                      size="sm"
                      onClick={() =>
                        isCustom
                          ? run(() => api('POST', `/custom-fields/${f.id}/restore`), `“${f.label}” restored.`)
                          : run(() => api('PUT', '/custom-fields/standard', { objectType: slug, key: f.key, archived: false }), `“${f.label}” restored.`)
                      }
                    >
                      Bring back
                    </Button>
                    {isCustom && (
                      <Button
                        size="sm"
                        variant="danger"
                        icon="trash"
                        onClick={async () => {
                          if (await confirm({
                            title: `Remove “${f.label}” permanently?`,
                            body: 'Deletes the custom property definition cleanly.',
                            confirm: 'Remove property',
                            danger: true,
                          })) {
                            await run(() => api('DELETE', `/custom-fields/${f.id}`), `“${f.label}” removed.`);
                          }
                        }}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {editing && (
        <PropertyDialog
          slug={slug}
          singular={o.singular}
          prop={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async (m) => { setEditing(null); resetFields(); await load(); toast(m); }}
        />
      )}
    </>
  );
}

function PropertyDialog({
  slug, singular, prop, onClose, onSaved,
}: {
  slug: string; singular: string; prop: UnifiedProperty | null; onClose: () => void; onSaved: (message: string) => void;
}) {
  const isNew = !prop;
  const isStandard = prop?.storage === 'column';
  const [label, setLabel] = useState(prop?.label ?? '');
  const [type, setType] = useState(prop?.type ?? 'text');
  const [options, setOptions] = useState((prop?.options ?? []).join('\n'));
  const [helpText, setHelpText] = useState(prop?.helpText ?? '');
  const [required, setRequired] = useState(prop?.required ?? false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const showChoiceEditor = isNew ? hasChoices(type) : Boolean(prop?.choicesEditable);

  return (
    <Dialog
      wide
      title={isNew ? `New property on ${singular.toLowerCase()}s` : `Edit “${prop.label}”`}
      onClose={onClose}
      description={
        isStandard
          ? `Standard CRM field (${prop.key}). Customize its display label, choices, help text, or required rule without changing stored database values.`
          : prop
            ? 'Field type stays fixed once created so existing values always stay valid.'
            : 'Appears immediately on forms, detail pages, table columns, advanced filters, saved views, and CSV imports/exports.'
      }
    >
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setError('');
          setBusy(true);
          try {
            if (isStandard && prop) {
              await api('PUT', '/custom-fields/standard', {
                objectType: slug,
                key: prop.key,
                label,
                helpText: helpText || null,
                ...(!prop.systemRequired ? { required } : {}),
                ...(prop.choicesEditable ? { options: options.split('\n') } : {}),
              });
              onSaved('Standard property updated.');
            } else if (prop) {
              await api('PATCH', `/custom-fields/${prop.id}`, {
                label,
                helpText: helpText || null,
                required,
                ...(hasChoices(type) ? { options: options.split('\n') } : {}),
              });
              onSaved('Custom property saved.');
            } else {
              await api('POST', '/custom-fields', {
                objectType: slug,
                label,
                type,
                helpText: helpText || null,
                required,
                ...(hasChoices(type) ? { options: options.split('\n') } : {}),
              });
              onSaved(`“${label.trim()}” added to ${singular.toLowerCase()}s.`);
            }
          } catch (x) {
            setError(x instanceof ApiError ? x.message : 'Something went wrong');
            setBusy(false);
          }
        }}
      >
        <label className="field">
          <span>Property label<span className="req">*</span></span>
          <input className="input" required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Student strength" autoFocus />
        </label>

        {isNew && (
          <div className="field">
            <span>Type</span>
            <div className="cf-types" role="group" aria-label="Property type">
              {CUSTOM_TYPES.map((t) => (
                <button key={t.value} type="button" className="cf-type" aria-pressed={type === t.value} onClick={() => setType(t.value)}>
                  <strong>{t.label}</strong><small>{t.hint}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        {showChoiceEditor && (
          <label className="field">
            <span>Choices, one per line<span className="req">*</span></span>
            <textarea className="input cf-textarea" rows={5} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={'Choice 1\nChoice 2\nChoice 3'} required />
            {prop && <small className="muted">Removing a choice preserves it on existing records that already have that value.</small>}
          </label>
        )}

        <label className="field">
          <span>Help text</span>
          <input className="input" maxLength={500} value={helpText} onChange={(e) => setHelpText(e.target.value)} placeholder="Shown under this field on record forms" />
        </label>

        <label className="cf-check">
          <input
            type="checkbox"
            checked={required}
            disabled={Boolean(prop?.systemRequired)}
            onChange={(e) => setRequired(e.target.checked)}
          />
          <span>
            Required when creating a new {singular.toLowerCase()}
            {prop?.systemRequired ? ' (always required by CRM)' : ''}
          </span>
        </label>

        {error && <Alert>{error}</Alert>}
        <div className="form-actions">
          <Button variant="primary" loading={busy}>{isNew ? 'Add property' : 'Save changes'}</Button>
          <Button type="button" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </Dialog>
  );
}
