'use client';
import { EmailFiles, encodeFiles, storedFiles } from '@/components/email-files';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useMe } from '@/components/lookups';
import { RefPicker } from '@/components/ref-picker';
import { Alert, Button, Card, PageHeader, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/client';
import { canWriteTemplates, type EmailTemplate, type MergeField, type RenderedEmail } from '@/lib/email';
import '@/components/email.css';
import '@/components/custom-fields.css';

const STARTER = 'Dear {{first_name ?? "Sir/Madam"}},\n\n\n\nRegards,\n{{sender_name}}\nSuraasa';

/** Write or change a template, with the fields to insert and a live preview for a sample or a real contact. */
export function TemplateEditor({ id }: { id: string | null }) {
  const router = useRouter();
  const me = useMe();
  const { toast } = useFeedback();
  const [loaded, setLoaded] = useState<EmailTemplate | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState('');
  const [filesChanged, setFilesChanged] = useState(false);
  const [name, setName] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState(id ? '' : STARTER);
  const [fields, setFields] = useState<MergeField[]>([]);
  const [previewFor, setPreviewFor] = useState<{ id: string; label: string } | null>(null);
  const [preview, setPreview] = useState<RenderedEmail | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const lastFocus = useRef<'subject' | 'body'>('body');

  useEffect(() => { api<MergeField[]>('GET', '/email-templates/fields').then(setFields).catch(() => {}); }, []);
  useEffect(() => {
    if (!id) return;
    api<EmailTemplate>('GET', `/email-templates/${id}`).then((t) => { setLoaded(t); setFiles(storedFiles(t)); setFilesChanged(false); setName(t.name); setSubject(t.subject); setBody(t.body); })
      .catch((e) => setLoadError((e as Error).message));
  }, [id]);
  // Live preview, a moment after typing stops.
  useEffect(() => {
    if (id && !loaded) return;
    const h = setTimeout(() => {
      api<RenderedEmail>('POST', '/email-templates/preview', { subject, body, contactId: previewFor?.id ?? null })
        .then((p) => { setPreview(p); setPreviewError(''); }).catch((e) => setPreviewError((e as Error).message));
    }, 350);
    return () => clearTimeout(h);
  }, [subject, body, previewFor, id, loaded]);
  // Warn before leaving with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const readOnly = id ? loaded !== null && !loaded.can.edit : me !== null && !canWriteTemplates(me.role);
  const insert = (key: string) => {
    const tag = `{{${key}}}`;
    const el = lastFocus.current === 'subject' ? subjectRef.current : bodyRef.current;
    const value = lastFocus.current === 'subject' ? subject : body;
    const set = lastFocus.current === 'subject' ? setSubject : setBody;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    set(value.slice(0, start) + tag + value.slice(end));
    setDirty(true);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(start + tag.length, start + tag.length); });
  };
  const label = (k: string) => fields.find((f) => f.key === k)?.label ?? k;

  if (loadError) return <Alert>{loadError}</Alert>;
  if (id && !loaded) return <div className="stack-sm"><Skeleton width="40%" height={28} /><Skeleton height={320} /></div>;

  return (
    <>
      <PageHeader back={{ href: '/email/templates', label: 'Email templates' }} title={id ? (readOnly ? loaded!.name : `Edit “${loaded!.name}”`) : 'New email template'}
        description={readOnly ? 'Your role can use this template but not change it.' : 'Write the email once. Fields in double curly brackets, like {{first_name}}, are filled in for each contact when it is sent.'} />
      <div className="em-editor">
        <form className="form" onSubmit={async (e) => {
          e.preventDefault(); if (fileError || busy || readOnly) return; setError(''); setBusy(true);
          try {
            const payload = { name, subject, body, ...(filesChanged ? { attachments: await encodeFiles(files) } : {}) };
            if (id) { await api('PATCH', `/email-templates/${id}`, payload); setFilesChanged(false); toast('Template saved.'); setDirty(false); setBusy(false); }
            else { await api('POST', '/email-templates', payload); setDirty(false); toast(`“${name.trim()}” saved.`); router.push('/email/templates'); }
          } catch (x) { setError(x instanceof ApiError ? x.message : 'Something went wrong'); setBusy(false); }
        }}>
          <Card>
            <div className="form">
              <label className="field"><span>Template name<span className="req">*</span></span>
                <input className="input" required maxLength={120} value={name} disabled={readOnly} autoFocus={!id} placeholder="For example: TDC introduction"
                  onChange={(e) => { setName(e.target.value); setDirty(true); }} />
                <span className="hint">Only your team sees this.</span>
              </label>
              <label className="field"><span>Subject<span className="req">*</span></span>
                <input ref={subjectRef} className="input" required maxLength={300} value={subject} disabled={readOnly} placeholder="For example: Teacher training for {{school_name}}"
                  onFocus={() => { lastFocus.current = 'subject'; }} onChange={(e) => { setSubject(e.target.value); setDirty(true); }} />
              </label>
              {!readOnly && (
                <div className="field">
                  <span>Insert a field <span className="hint">(goes where your cursor is)</span></span>
                  <div className="em-fields" role="group" aria-label="Insert a field">
                    {fields.map((f) => <button key={f.key} type="button" className="em-field-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(f.key)}>{f.label}</button>)}
                  </div>
                </div>
              )}
              <label className="field"><span>Email<span className="req">*</span></span>
                <textarea ref={bodyRef} className="input em-body" required value={body} disabled={readOnly} rows={14}
                  onFocus={() => { lastFocus.current = 'body'; }} onChange={(e) => { setBody(e.target.value); setDirty(true); }} />
                <span className="em-tip">
                  Plain text, like an email you would type yourself. Links become clickable. If a contact has no first name, <code>{'{{first_name ?? "Sir/Madam"}}'}</code> writes “Sir/Madam” instead.
                  An unsubscribe line is added at the bottom of every bulk email automatically.
                </span>
              </label>
              {error && <Alert>{error}</Alert>}
              <section aria-label="Template attachments">
                <strong>Attachments</strong>
                <p className="muted small">Saved with this template. Your team can remove files for an individual send.</p>
                <EmailFiles files={files} setFiles={next => { setFiles(next); setFilesChanged(true); setDirty(true); }}
                  busy={busy} readOnly={readOnly} fileError={fileError} setFileError={setFileError} />
              </section>
              {!readOnly && <div className="form-actions"><Button variant="primary" disabled={!!fileError} loading={busy}>{id ? 'Save changes' : 'Save template'}</Button><Button type="button" onClick={() => router.push('/email/templates')}>Cancel</Button></div>}
            </div>
          </Card>
        </form>

        <aside className="em-preview" aria-label="Preview">
          <div className="field">
            <span>Preview for</span>
            <RefPicker objectKey="contact" value={previewFor?.id ?? null} label={previewFor?.label ?? ''} onChange={(cid, t) => setPreviewFor(cid ? { id: cid, label: t ?? '' } : null)} />
            <span className="hint">{previewFor ? 'Showing this contact’s real details.' : 'Showing a sample contact. Pick a real one to check their details fill in.'}</span>
          </div>
          {previewError && <Alert tone="warning">{previewError}</Alert>}
          {preview && preview.emptyFields.length > 0 && (
            <Alert tone="warning">{previewFor ? 'This contact has' : 'The sample has'} no {preview.emptyFields.map(label).join(', ').toLowerCase()}, so {preview.emptyFields.length === 1 ? 'that part is' : 'those parts are'} left blank. Add a fallback, for example <code>{`{{${preview.emptyFields[0]} ?? "..."}}`}</code>.</Alert>
          )}
          <div className="em-mail">
            <div className="em-mail-head">
              <span>Subject</span>
              <strong>{preview?.subject || <span className="muted">No subject yet</span>}</strong>
            </div>
            <div className="em-mail-body" dangerouslySetInnerHTML={{ __html: preview ? preview.html : '' }} />
          </div>
        </aside>
      </div>
    </>
  );
}
