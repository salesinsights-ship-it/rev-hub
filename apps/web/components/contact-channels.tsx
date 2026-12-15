'use client';
import { useState } from 'react';
import { api, ApiError } from '@/lib/client';
import type { Row } from '@/lib/objects';
import { Icon } from './icons';
import { Button, useFeedback } from './ui';

/** The two outreach channels shown with their site icon on a contact, each editable in place. */
export const CHANNEL_FIELDS = ['linkedinUrl', 'whatsapp'] as const;
type ChannelField = (typeof CHANNEL_FIELDS)[number];

const CHANNEL: Record<ChannelField, { label: string; domain: string; fallback: 'network' | 'chat'; placeholder: string; input: 'text' | 'tel' }> = {
  linkedinUrl: { label: 'LinkedIn', domain: 'linkedin.com', fallback: 'network', placeholder: 'linkedin.com/in/name', input: 'text' },
  whatsapp: { label: 'WhatsApp', domain: 'whatsapp.com', fallback: 'chat', placeholder: '+91 98765 43210', input: 'tel' },
};

/** The site's own icon (from Google's free favicon service, which only sees the domain); a plain icon if it can't load. */
function SiteIcon({ field }: { field: ChannelField }) {
  const c = CHANNEL[field];
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="channel-icon" aria-hidden><Icon name={c.fallback} size={14} /></span>;
  return (
    <img className="channel-icon" src={`https://www.google.com/s2/favicons?domain=${c.domain}&sz=32`} alt="" width={16} height={16}
      loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  );
}

const digits = (v: unknown) => String(v ?? '').replace(/[^\d]/g, '');

/** One row of the contact's About list: icon, link that opens the channel, and a pencil to change it. */
export function ChannelRow({ field, contactId, record, canEdit, onSaved }: {
  field: ChannelField; contactId: string; record: Row; canEdit: boolean; onSaved: () => Promise<void> | void;
}) {
  const c = CHANNEL[field];
  const { toast } = useFeedback();
  const value = record[field] ? String(record[field]) : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');

  const usesMobile = field === 'whatsapp' && !value && (record.mobile || record.phone);
  const href = !value ? '' : field === 'whatsapp' ? `https://wa.me/${digits(value)}` : value;

  const save = async () => {
    const next = draft.trim();
    if (next === value) { setEditing(false); return; }
    setSaving(true); setErr('');
    try {
      await api('PATCH', `/records/contacts/${contactId}`, { [field]: next || null }, record.updatedAt ? { 'if-match': String(record.updatedAt) } : undefined);
      toast(`${c.label} ${next ? 'saved' : 'removed'}.`);
      setEditing(false);
      await onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) { toast('Someone changed this contact a moment ago. Showing the latest version.', 'danger'); setEditing(false); await onSaved(); }
      else setErr((e as Error).message);
    } finally { setSaving(false); }
  };

  return (
    <div className="channel-row">
      <dt><SiteIcon field={field} />{c.label}</dt>
      <dd>
        {editing ? (
          <form className="channel-edit" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <input className="input" type={c.input} inputMode={field === 'linkedinUrl' ? 'url' : 'tel'} autoComplete="off" value={draft} placeholder={c.placeholder} autoFocus aria-label={`${c.label} ${field === 'whatsapp' ? 'number' : 'profile'}`}
              onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setEditing(false); setDraft(value); setErr(''); } }} />
            <div className="channel-actions">
              <Button size="sm" variant="primary" type="submit" loading={saving}>Save</Button>
              <Button size="sm" variant="ghost" type="button" onClick={() => { setEditing(false); setDraft(value); setErr(''); }}>Cancel</Button>
            </div>
            {err && <p className="error small">{err}</p>}
          </form>
        ) : (
          <span className="channel-value">
            {href
              ? <a href={href} target="_blank" rel="noreferrer noopener" className={field === 'whatsapp' ? 'channel-number' : undefined}>{field === 'whatsapp' ? value : value.replace(/^https?:\/\/(www\.)?/, '')}</a>
              : <span className="empty-value">{usesMobile ? `— (uses mobile ${String(record.mobile || record.phone)})` : '—'}</span>}
            {canEdit && (
              <button type="button" className="channel-pencil" aria-label={`Edit ${c.label}`} title={`Edit ${c.label}`}
                onClick={() => { setDraft(value); setErr(''); setEditing(true); }}>
                <Icon name="edit" size={13} />
              </button>
            )}
          </span>
        )}
      </dd>
    </div>
  );
}
