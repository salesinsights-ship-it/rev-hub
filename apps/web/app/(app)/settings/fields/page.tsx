'use client';
import { useCallback, useEffect, useState } from 'react';
import { isAdminRole, resetFields, useMe } from '@/components/lookups';
import { Alert, Badge, Button, Card, Dialog, EmptyState, IconButton, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { CUSTOM_TYPES } from '@/lib/custom';
import { api, ApiError } from '@/lib/client';
import { OBJECTS } from '@/lib/objects';
import '@/components/custom-fields.css';

interface CustomField { id: string; key: string; name: string; label: string; type: string; typeLabel: string; options: string[] | null; required: boolean; helpText: string | null; position: number; archived: boolean }
const hasChoices = (t: string) => t === 'dropdown' || t === 'multi_select';

/** Admins add their own fields to contacts, school branches, school groups, leads and deals. */
export default function CustomFieldsSettings() {
  const me = useMe();
  const [slug, setSlug] = useState('contacts');
  const [list, setList] = useState<CustomField[] | null>(null);
  const [error, setError] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<CustomField | 'new' | null>(null);
  const { toast, confirm } = useFeedback();
  const o = OBJECTS.find((x) => x.slug === slug)!;

  const load = useCallback(async () => {
    setError('');
    try { setList(await api<CustomField[]>('GET', `/custom-fields?objectType=${slug}&archived=1`)); }
    catch (e) { setError((e as Error).message); }
  }, [slug]);
  useEffect(() => { setList(null); load(); }, [load]);
  const run = async (fn: () => Promise<unknown>, done: string) => {
    try { await fn(); resetFields(); await load(); toast(done); } catch (e) { toast((e as Error).message, 'danger'); }
  };

  if (me && !isAdminRole(me.role)) return <Card><EmptyState icon="table" title="Only CRM admins can change custom fields" /></Card>;
  const live = list?.filter((f) => !f.archived) ?? [];
  const archived = list?.filter((f) => f.archived) ?? [];
  const move = (i: number, j: number) => {
    const a = live[i], b = live[j];
    run(async () => { await api('PATCH', `/custom-fields/${a.id}`, { position: j + 1 }); await api('PATCH', `/custom-fields/${b.id}`, { position: i + 1 }); for (const [k, f] of live.entries()) if (k !== i && k !== j && f.position !== k + 1) await api('PATCH', `/custom-fields/${f.id}`, { position: k + 1 }); }, 'Order saved.');
  };

  return (
    <>
      <PageHeader title="Custom fields"
        description="Add the details your team needs to keep on each record. New fields appear on the record form and page, as table columns and filters, in saved views, in CSV import and export, and in reports."
        actions={<Button variant="primary" icon="plus" onClick={() => setEditing('new')}>Add a field</Button>} />
      <div className="segmented" role="group" aria-label="Record type">
        {OBJECTS.map((x) => <button key={x.slug} type="button" aria-pressed={x.slug === slug} onClick={() => setSlug(x.slug)}>{x.plural}</button>)}
      </div>
      {error && <Alert onRetry={load}>{error}</Alert>}
      <Card flush title={undefined} label={`${o.plural} custom fields`}>
        {!list && !error && <div className="pad stack-sm">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={36} />)}</div>}
        {list && live.length === 0 && (
          <EmptyState icon="table" title={`No custom fields on ${o.plural.toLowerCase()} yet`} action={<Button size="sm" icon="plus" onClick={() => setEditing('new')}>Add a field</Button>}>
            For example: student strength, fee range, or the board exams a school runs.
          </EmptyState>
        )}
        {live.length > 0 && (
          <ul className="cf-list">
            {live.map((f, i) => (
              <li key={f.id} className="cf-row">
                <div className="cf-row-main">
                  <span className="cf-row-title">{f.label} <Badge>{f.typeLabel}</Badge>{f.required && <Badge tone="warning">Required</Badge>}</span>
                  <span className="cf-row-meta">{f.options ? f.options.join(' · ') : f.helpText || 'No help text'}</span>
                </div>
                <div className="cf-row-actions">
                  <IconButton size="sm" icon="chevronDown" className="flip" disabled={i === 0} label={`Move ${f.label} up`} onClick={() => move(i, i - 1)} />
                  <IconButton size="sm" icon="chevronDown" disabled={i === live.length - 1} label={`Move ${f.label} down`} onClick={() => move(i, i + 1)} />
                  <Button size="sm" icon="edit" onClick={() => setEditing(f)}>Edit</Button>
                  <Button size="sm" variant="ghost" onClick={async () => {
                    if (await confirm({ title: `Hide the field “${f.label}”?`, body: 'It disappears from forms, tables, imports and reports. Values already saved are kept, and you can bring the field back at any time.', confirm: 'Hide field' })) run(() => api('POST', `/custom-fields/${f.id}/archive`), `“${f.label}” hidden.`);
                  }}>Hide</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {archived.length > 0 && (
        <div className="stack-sm">
          <button type="button" className="link-btn" onClick={() => setShowArchived((v) => !v)}>{showArchived ? 'Hide' : 'Show'} {archived.length} hidden field{archived.length === 1 ? '' : 's'}</button>
          {showArchived && (
            <Card flush label="Hidden fields">
              <ul className="cf-list">
                {archived.map((f) => (
                  <li key={f.id} className="cf-row archived">
                    <div className="cf-row-main"><span className="cf-row-title">{f.label} <Badge>{f.typeLabel}</Badge></span><span className="cf-row-meta">Hidden. Saved values are kept.</span></div>
                    <div className="cf-row-actions"><Button size="sm" onClick={() => run(() => api('POST', `/custom-fields/${f.id}/restore`), `“${f.label}” is back.`)}>Bring back</Button></div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {editing && <FieldDialog slug={slug} singular={o.singular} field={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async (m) => { setEditing(null); resetFields(); await load(); toast(m); }} />}
    </>
  );
}

function FieldDialog({ slug, singular, field, onClose, onSaved }: { slug: string; singular: string; field: CustomField | null; onClose: () => void; onSaved: (message: string) => void }) {
  const [label, setLabel] = useState(field?.label ?? '');
  const [type, setType] = useState(field?.type ?? 'text');
  const [options, setOptions] = useState((field?.options ?? []).join('\n'));
  const [helpText, setHelpText] = useState(field?.helpText ?? '');
  const [required, setRequired] = useState(field?.required ?? false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog wide title={field ? `Edit “${field.label}”` : `New field on ${singular.toLowerCase()}s`} onClose={onClose}
      description={field ? 'The type cannot change once a field exists, so saved values always stay valid.' : undefined}>
      <form className="form" onSubmit={async (e) => {
        e.preventDefault(); setError(''); setBusy(true);
        const body = { label, helpText: helpText || null, required, ...(hasChoices(type) ? { options: options.split('\n') } : {}) };
        try {
          if (field) await api('PATCH', `/custom-fields/${field.id}`, body);
          else await api('POST', '/custom-fields', { ...body, objectType: slug, type });
          onSaved(field ? 'Field saved.' : `“${label.trim()}” added. It now shows on every ${singular.toLowerCase()}.`);
        } catch (x) { setError(x instanceof ApiError ? x.message : 'Something went wrong'); setBusy(false); }
      }}>
        <label className="field"><span>Field name<span className="req">*</span></span><input className="input" required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example: Student strength" autoFocus /></label>
        <div className="field">
          <span>Type</span>
          <div className="cf-types" role="group" aria-label="Field type">
            {CUSTOM_TYPES.map((t) => (
              <button key={t.value} type="button" className="cf-type" aria-pressed={type === t.value} disabled={!!field && field.type !== t.value} onClick={() => setType(t.value)}>
                <strong>{t.label}</strong><small>{t.hint}</small>
              </button>
            ))}
          </div>
        </div>
        {hasChoices(type) && (
          <label className="field"><span>Choices, one per line<span className="req">*</span></span>
            <textarea className="input cf-textarea" rows={5} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={'Budget\nMid\nPremium'} required />
            {field && <small className="muted">Removing a choice keeps it on records that already have it.</small>}
          </label>
        )}
        <label className="field"><span>Help text</span><input className="input" maxLength={500} value={helpText} onChange={(e) => setHelpText(e.target.value)} placeholder="Shown under the field on the form" /></label>
        <label className="cf-check"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /><span>Required when creating a new {singular.toLowerCase()}</span></label>
        {error && <Alert>{error}</Alert>}
        <div className="form-actions"><Button variant="primary" loading={busy}>{field ? 'Save changes' : 'Add field'}</Button><Button type="button" onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}
