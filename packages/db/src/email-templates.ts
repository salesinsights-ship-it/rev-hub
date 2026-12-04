// Message templates for bulk email (migration 0005) and WhatsApp (channel 'whatsapp', migration 0007) to contacts.
// A WhatsApp template has no subject; its body is what is typed into WhatsApp, up to 4,096 characters.
//
// A template has a name, a subject and a plain-text body. Merge fields such as {{first_name}} are filled in for each
// contact when an email goes out; {{first_name ?? "Sir/Madam"}} gives a fallback for contacts where it is empty.
// Plain text is deliberate: it looks like a personal email, renders the same in every inbox, and is less likely to be
// treated as a marketing blast. Links typed into the body become clickable in the HTML part.
//
// Who can do what (same rules as the activity log, so a small team needs no extra setup):
// - See and use: anyone whose role can see contacts.
// - Create and edit: anyone whose role can log activities (task create). Manager and Read Only cannot.
// - Delete: the person who made it, or an admin. Deleting keeps the row so past emails still name their template.
import { and, asc, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { forbidden, invalid, notFound, requireScope, scopeFor, type Actor } from './access';
import { newId } from './ids';
import { renderText, variablesIn } from './integrations/template';
import { loadVisible, objectDef } from './records';
import { emailTemplates, schoolBranches, users } from './schema';
import type { TenantDb } from './tenant';
import { writeAudit } from './users';

/** The merge fields a template can use, in the order the "Insert field" menu shows them. */
export const MERGE_FIELDS = [
  { key: 'first_name', label: 'First name', example: 'Asha' },
  { key: 'last_name', label: 'Last name', example: 'Rao' },
  { key: 'full_name', label: 'Full name', example: 'Asha Rao' },
  { key: 'designation', label: 'Designation', example: 'Principal' },
  { key: 'email', label: 'Email', example: 'asha.rao@greenwood.edu.in' },
  { key: 'school_name', label: 'School name', example: 'Greenwood High School' },
  { key: 'branch_name', label: 'Branch name', example: 'Whitefield' },
  { key: 'city', label: 'City', example: 'Bengaluru' },
  { key: 'state', label: 'State', example: 'Karnataka' },
  { key: 'sender_name', label: 'Your name (the sender)', example: 'Shrayansh Sood' },
] as const;
export type MergeKey = (typeof MERGE_FIELDS)[number]['key'];
export type MergeContext = Record<MergeKey, string>;
const KEYS = new Set<string>(MERGE_FIELDS.map((f) => f.key));

const MAX_NAME = 120;
const MAX_SUBJECT = 300;
const MAX_BODY = 50_000;
const MAX_WA_BODY = 4096;

export const TEMPLATE_CHANNELS = ['email', 'whatsapp'] as const;
export type TemplateChannel = (typeof TEMPLATE_CHANNELS)[number];
const channelOf = (v: unknown): TemplateChannel => (v === 'whatsapp' ? 'whatsapp' : 'email');

export interface EmailTemplateInput { name?: string; subject?: string; body?: string; channel?: string }
export interface EmailTemplate {
  id: string; name: string; subject: string; body: string; channel: TemplateChannel;
  createdBy: string; createdByName: string | null; updatedByName: string | null; createdAt: Date; updatedAt: Date;
  can: { edit: boolean; delete: boolean };
}

const isAdmin = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'activity', 'manage')) !== 'none';
const canWrite = async (t: TenantDb, actor: Actor) => (await scopeFor(t, actor, 'task', 'create')) !== 'none';

/** Merge fields used in a subject or body that do not exist, so a typo is caught when saving, not when sending. */
export function unknownMergeFields(...parts: string[]): string[] {
  return [...new Set(parts.flatMap((p) => variablesIn(p)).filter((k) => !KEYS.has(k)))];
}

function checkInput(input: EmailTemplateInput, creating: boolean, channel: TemplateChannel = 'email') {
  const set: Partial<Record<'name' | 'subject' | 'body', string>> = {};
  const wa = channel === 'whatsapp';
  const has = (k: keyof EmailTemplateInput) => (creating || input[k] !== undefined) && !(wa && k === 'subject');
  if (wa && creating) set.subject = '';
  if (has('name')) {
    const v = String(input.name ?? '').trim();
    if (!v) throw invalid('Give the template a name');
    if (v.length > MAX_NAME) throw invalid(`Keep the name under ${MAX_NAME} characters`);
    set.name = v;
  }
  if (has('subject')) {
    const v = String(input.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
    if (!v) throw invalid('Write a subject line');
    if (v.length > MAX_SUBJECT) throw invalid(`Keep the subject under ${MAX_SUBJECT} characters`);
    set.subject = v;
  }
  if (has('body')) {
    const v = String(input.body ?? '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
    if (!v.trim()) throw invalid(wa ? 'Write the message' : 'Write the email');
    const max = wa ? MAX_WA_BODY : MAX_BODY;
    if (v.length > max) throw invalid(`The ${wa ? 'WhatsApp message' : 'email'} can be up to ${max.toLocaleString('en-IN')} characters`);
    set.body = v;
  }
  const bad = unknownMergeFields(set.subject ?? '', set.body ?? '');
  if (bad.length) {
    throw invalid(`${bad.map((b) => `{{${b}}}`).join(', ')} ${bad.length === 1 ? 'is not a field' : 'are not fields'} Rev Hub can fill in. Use "Insert field" to pick one.`, { fields: bad });
  }
  return set;
}

async function nameTaken(t: TenantDb, name: string, exceptId?: string) {
  const where = and(sql`lower(${emailTemplates.name}) = lower(${name})`, isNull(emailTemplates.deletedAt), exceptId ? ne(emailTemplates.id, exceptId) : undefined) as SQL;
  return (await t.select(emailTemplates, where).limit(1)).length > 0;
}

async function namesOf(t: TenantDb, ids: (string | null)[]) {
  const list = [...new Set(ids.filter((v): v is string => !!v))];
  return new Map((list.length ? await t.select(users, inArray(users.id, list)) : []).map((u) => [u.id, u.name]));
}

function toTemplate(r: typeof emailTemplates.$inferSelect, names: Map<string, string>, actor: Actor, admin: boolean, writer: boolean): EmailTemplate {
  return {
    id: r.id, name: r.name, subject: r.subject, body: r.body, channel: channelOf(r.channel), createdBy: r.createdBy,
    createdByName: names.get(r.createdBy) ?? null, updatedByName: r.updatedBy ? names.get(r.updatedBy) ?? null : null,
    createdAt: r.createdAt, updatedAt: r.updatedAt,
    can: { edit: writer, delete: admin || (writer && r.createdBy === actor.userId) },
  };
}

/** Templates of one channel (email unless asked for WhatsApp), by name. */
export async function listEmailTemplates(t: TenantDb, actor: Actor, channel?: string): Promise<EmailTemplate[]> {
  await requireScope(t, actor, 'contact', 'view');
  const rows = await t.select(emailTemplates, and(isNull(emailTemplates.deletedAt), eq(emailTemplates.channel, channelOf(channel))) as SQL).orderBy(asc(sql`lower(${emailTemplates.name})`)).limit(500);
  const names = await namesOf(t, rows.flatMap((r) => [r.createdBy, r.updatedBy]));
  const admin = await isAdmin(t, actor);
  const writer = await canWrite(t, actor);
  return rows.map((r) => toTemplate(r, names, actor, admin, writer));
}

async function loadTemplate(t: TenantDb, actor: Actor, id: string) {
  await requireScope(t, actor, 'contact', 'view');
  const [r] = await t.select(emailTemplates, and(eq(emailTemplates.id, id), isNull(emailTemplates.deletedAt)) as SQL).limit(1);
  if (!r) throw notFound('Template not found');
  return r;
}

export async function getEmailTemplate(t: TenantDb, actor: Actor, id: string): Promise<EmailTemplate> {
  const r = await loadTemplate(t, actor, id);
  const names = await namesOf(t, [r.createdBy, r.updatedBy]);
  return toTemplate(r, names, actor, await isAdmin(t, actor), await canWrite(t, actor));
}

export async function createEmailTemplate(t: TenantDb, actor: Actor, input: EmailTemplateInput): Promise<string> {
  await requireScope(t, actor, 'contact', 'view');
  if (!(await canWrite(t, actor))) throw forbidden('Your role cannot make email templates');
  const channel = channelOf(input?.channel);
  const set = checkInput(input ?? {}, true, channel);
  if (await nameTaken(t, set.name!)) throw invalid(`There is already a template called “${set.name}”`);
  const id = newId();
  await t.insert(emailTemplates, { id, name: set.name!, subject: set.subject!, body: set.body!, channel, createdBy: actor.userId });
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_template.create', objectType: 'email_template', recordId: id, details: { name: set.name, channel } });
  return id;
}

export async function updateEmailTemplate(t: TenantDb, actor: Actor, id: string, input: EmailTemplateInput) {
  const cur = await loadTemplate(t, actor, id);
  if (!(await canWrite(t, actor))) throw forbidden('Your role cannot change email templates');
  if (input?.channel !== undefined && channelOf(input.channel) !== cur.channel) throw invalid('An email template cannot become a WhatsApp template, or the other way round. Make a new template instead.');
  const set = checkInput(input ?? {}, false, channelOf(cur.channel));
  if (!Object.keys(set).length) return;
  if (set.name && (await nameTaken(t, set.name, id))) throw invalid(`There is already a template called “${set.name}”`);
  await t.update(emailTemplates, { ...set, updatedBy: actor.userId, updatedAt: new Date() }, eq(emailTemplates.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_template.update', objectType: 'email_template', recordId: id, details: { fields: Object.keys(set) } });
}

export async function deleteEmailTemplate(t: TenantDb, actor: Actor, id: string) {
  const r = await loadTemplate(t, actor, id);
  if (!(await isAdmin(t, actor)) && !(r.createdBy === actor.userId && (await canWrite(t, actor)))) {
    throw forbidden('Only the person who made this template, or an admin, can delete it');
  }
  await t.update(emailTemplates, { deletedAt: new Date() }, eq(emailTemplates.id, id));
  await writeAudit(t, { actorType: 'user', actorId: actor.userId, action: 'email_template.delete', objectType: 'email_template', recordId: id, details: { name: r.name } });
}

// ---------------------------------------------------------------- filling in and formatting

const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

/** The merge values for one contact (and the person sending). */
export async function mergeContextFor(t: TenantDb, contact: Record<string, unknown>, senderName: string): Promise<MergeContext> {
  let branch: typeof schoolBranches.$inferSelect | undefined;
  if (contact.primaryBranchId) [branch] = await t.select(schoolBranches, eq(schoolBranches.id, String(contact.primaryBranchId))).limit(1);
  const first = clean(contact.firstName);
  const last = clean(contact.lastName);
  return {
    first_name: first, last_name: last, full_name: [first, last].filter(Boolean).join(' '), designation: clean(contact.designation),
    email: clean(contact.email), school_name: clean(branch?.schoolName), branch_name: clean(branch?.branchName),
    city: clean(branch?.city), state: clean(branch?.state), sender_name: clean(senderName),
  };
}

export const SAMPLE_CONTEXT = Object.fromEntries(MERGE_FIELDS.map((f) => [f.key, f.example])) as MergeContext;

/** Merge fields the template uses that are empty for this contact and have no fallback (shown as a warning). */
export function emptyMergeFields(ctx: MergeContext, ...parts: string[]): MergeKey[] {
  const out = new Set<MergeKey>();
  for (const p of parts) {
    for (const m of p.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)) {
      if (m[1].includes('??')) continue;
      const k = m[1].trim() as MergeKey;
      if (KEYS.has(k) && !ctx[k]) out.add(k);
    }
  }
  return [...out];
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The HTML version of a plain-text email: paragraphs, line breaks and clickable links, nothing else. */
export function plainTextToHtml(text: string): string {
  const linked = (s: string) => escapeHtml(s).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}">${u}</a>`);
  const paras = text.replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim() ? `<p style="margin:0 0 1em">${p.split('\n').map(linked).join('<br>')}</p>` : '');
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#0F172A">${paras.join('')}</div>`;
}

export interface RenderedEmail { subject: string; text: string; html: string; emptyFields: MergeKey[] }

export function renderEmail(tpl: { subject: string; body: string }, ctx: MergeContext): RenderedEmail {
  const subject = renderText(tpl.subject, ctx).replace(/\s+/g, ' ').trim();
  const text = renderText(tpl.body, ctx);
  return { subject, text, html: plainTextToHtml(text), emptyFields: emptyMergeFields(ctx, tpl.subject, tpl.body) };
}

/** Preview a template (saved or being edited) for one contact, or for a sample contact when none is given. */
export async function previewEmailTemplate(t: TenantDb, actor: Actor, input: { subject?: string; body?: string; contactId?: string | null; senderName?: string | null; toEmail?: string | null }): Promise<RenderedEmail & { contactName: string | null }> {
  await requireScope(t, actor, 'contact', 'view');
  const subject = String(input?.subject ?? '');
  const body = String(input?.body ?? '');
  const bad = unknownMergeFields(subject, body);
  if (bad.length) throw invalid(`${bad.map((b) => `{{${b}}}`).join(', ')} ${bad.length === 1 ? 'is not a field' : 'are not fields'} Rev Hub can fill in`, { fields: bad });
  const [me] = await t.select(users, eq(users.id, actor.userId)).limit(1);
  const sender = input?.senderName || me?.name || SAMPLE_CONTEXT.sender_name;
  let ctx = { ...SAMPLE_CONTEXT, sender_name: sender };
  let contactName: string | null = null;
  if (input?.contactId) {
    const c = await loadVisible(t, actor, objectDef('contact'), String(input.contactId));
    ctx = await mergeContextFor(t, c, sender);
    if (input.toEmail) ctx.email = input.toEmail;
    contactName = ctx.full_name || ctx.email || null;
  }
  return { ...renderEmail({ subject, body }, ctx), contactName };
}
