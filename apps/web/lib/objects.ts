// What each record screen shows. Field rules (types, allowed values) come from the API.
export type ObjectKey = 'school_group' | 'school_branch' | 'contact' | 'lead' | 'deal';
export type Row = Record<string, unknown> & { id: string };
export type Refs = Record<string, Record<string, string>>;

export interface Column { key: string; label: string; kind?: 'ref' | 'user' | 'date' | 'money' | 'status' | 'stage' | 'pipeline' | 'product' | 'datetime' | 'disposition'; ref?: string }
export interface ObjectUi { key: ObjectKey; slug: string; singular: string; plural: string; columns: Column[]; extraColumns?: Column[]; title: (r: Row) => string; filters: string[] }

export const OBJECTS: ObjectUi[] = [
  {
    key: 'contact', slug: 'contacts', singular: 'Contact', plural: 'Contacts',
    columns: [
      { key: 'name', label: 'Name' }, { key: 'email', label: 'Email' }, { key: 'mobile', label: 'Mobile' }, { key: 'designation', label: 'Designation' },
      { key: 'primaryBranchId', label: 'School branch', kind: 'ref', ref: 'school_branch' }, { key: 'lifecycleStage', label: 'Lifecycle stage' },
      { key: 'leadStatus', label: 'Disposition', kind: 'disposition' },
      { key: 'ownerId', label: 'Owner', kind: 'user' }, { key: 'updatedAt', label: 'Updated', kind: 'datetime' },
    ],
    extraColumns: [
      { key: 'firstName', label: 'First name' }, { key: 'lastName', label: 'Last name' }, { key: 'phone', label: 'Phone' },
      { key: 'emailDisposition', label: 'Email disposition' }, { key: 'whatsappConsent', label: 'WhatsApp consent' }, { key: 'lastActivityAt', label: 'Last activity', kind: 'datetime' },
      { key: 'originalSource', label: 'Original source' }, { key: 'latestSource', label: 'Latest source' }, { key: 'createdAt', label: 'Created', kind: 'datetime' },
      { key: 'linkedinUrl', label: 'LinkedIn profile' }, { key: 'lastChannel', label: 'Latest channel' }, { key: 'lastDisposition', label: 'Latest outreach status' },
      { key: 'verifiedAt', label: 'Verified on', kind: 'datetime' },
    ],
    title: (r) => [r.firstName, r.lastName].filter(Boolean).join(' ') || String(r.email ?? 'Unnamed contact'),
    filters: ['ownerId', 'designation', 'lifecycleStage', 'leadStatus'],
  },
  {
    key: 'school_branch', slug: 'school-branches', singular: 'School branch', plural: 'School branches',
    columns: [
      { key: 'name', label: 'School' }, { key: 'schoolGroupId', label: 'Group', kind: 'ref', ref: 'school_group' }, { key: 'city', label: 'City' },
      { key: 'state', label: 'State' }, { key: 'board', label: 'Board' }, { key: 'ownerId', label: 'Owner', kind: 'user' }, { key: 'updatedAt', label: 'Updated', kind: 'datetime' },
    ],
    extraColumns: [
      { key: 'schoolName', label: 'School name' }, { key: 'branchName', label: 'Branch name' }, { key: 'district', label: 'District' },
      { key: 'pinCode', label: 'PIN code' }, { key: 'phone', label: 'Phone' }, { key: 'websiteDomain', label: 'Website' },
      { key: 'originalSource', label: 'Original source' }, { key: 'createdAt', label: 'Created', kind: 'datetime' },
    ],
    title: (r) => [r.schoolName, r.branchName].filter(Boolean).join(', '),
    filters: ['ownerId', 'board', 'state', 'city'],
  },
  {
    key: 'school_group', slug: 'school-groups', singular: 'School group', plural: 'School groups',
    columns: [{ key: 'name', label: 'Group' }, { key: 'branchCount', label: 'Branches' }, { key: 'websiteDomain', label: 'Website' }, { key: 'ownerId', label: 'Owner', kind: 'user' }, { key: 'updatedAt', label: 'Updated', kind: 'datetime' }],
    extraColumns: [{ key: 'headOfficeAddress', label: 'Head office address' }, { key: 'originalSource', label: 'Original source' }, { key: 'createdAt', label: 'Created', kind: 'datetime' }],
    title: (r) => String(r.name ?? ''),
    filters: ['ownerId'],
  },
  {
    key: 'lead', slug: 'leads', singular: 'Lead', plural: 'Leads',
    columns: [
      { key: 'name', label: 'Lead' }, { key: 'status', label: 'Status', kind: 'status' }, { key: 'contactId', label: 'Contact', kind: 'ref', ref: 'contact' },
      { key: 'branchId', label: 'School branch', kind: 'ref', ref: 'school_branch' }, { key: 'productId', label: 'Product', kind: 'product' },
      { key: 'ownerId', label: 'Owner', kind: 'user' }, { key: 'createdAt', label: 'Created', kind: 'datetime' },
    ],
    extraColumns: [
      { key: 'disqualifyReason', label: 'Disqualification reason' }, { key: 'originalSource', label: 'Original source' },
      { key: 'latestSource', label: 'Latest source' }, { key: 'updatedAt', label: 'Updated', kind: 'datetime' },
    ],
    title: (r) => String(r.title ?? ''),
    filters: ['ownerId', 'status', 'productId'],
  },
  {
    key: 'deal', slug: 'deals', singular: 'Deal', plural: 'Deals',
    columns: [
      { key: 'name', label: 'Deal' }, { key: 'pipelineId', label: 'Pipeline', kind: 'pipeline' }, { key: 'stageId', label: 'Stage', kind: 'stage' },
      { key: 'amount', label: 'Amount', kind: 'money' }, { key: 'closeDate', label: 'Close date', kind: 'date' }, { key: 'ownerId', label: 'Owner', kind: 'user' },
    ],
    extraColumns: [
      { key: 'currency', label: 'Currency' }, { key: 'quantity', label: 'Quantity' }, { key: 'probability', label: 'Probability (%)' },
      { key: 'lostReason', label: 'Lost reason' }, { key: 'originalSource', label: 'Original source' },
      { key: 'createdAt', label: 'Created', kind: 'datetime' }, { key: 'updatedAt', label: 'Updated', kind: 'datetime' },
    ],
    title: (r) => String(r.name ?? ''),
    filters: ['ownerId', 'pipelineId'],
  },
];

export const bySlug = (slug: string) => OBJECTS.find((o) => o.slug === slug);
export const byKey = (key: string) => OBJECTS.find((o) => o.key === key);

export const LEAD_STATUS: Record<string, string> = { new: 'New', attempting: 'Attempting', connected: 'Connected', qualified: 'Qualified', disqualified: 'Disqualified' };
export const CONTACT_DISPOSITIONS = ['New', 'Verified', 'Open', 'In progress', 'Connected', 'Qualified', 'Disqualified', 'Do not contact', 'Attempting', 'Interested', 'Not interested', 'Call back later', 'Wrong contact'] as const;

export function money(amount: unknown, currency = 'INR') {
  if (amount === null || amount === undefined || amount === '') return '';
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: 0 }).format(Number(amount));
}

export function when(v: unknown, withTime = false) {
  if (!v) return '';
  const d = new Date(String(v));
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', ...(withTime ? { timeStyle: 'short' } : {}) });
}

/** A cell's text, using names from refs for ids. */
export function cell(o: ObjectUi, c: Column, r: Row, refs: Refs): string {
  if (c.key === 'name') return o.title(r);
  const v = r[c.key];
  if (v === null || v === undefined || v === '') return '';
  switch (c.kind) {
    case 'user': return refs.users?.[String(v)] ?? '';
    case 'ref': return refs[c.ref!]?.[String(v)] ?? '';
    case 'product': return refs.product?.[String(v)] ?? '';
    case 'pipeline': return refs.pipeline?.[String(v)] ?? '';
    case 'stage': return refs.stage?.[String(v)] ?? '';
    case 'money': return money(v, String(r.currency ?? 'INR'));
    case 'date': return when(v);
    case 'datetime': return when(v);
    case 'status': return LEAD_STATUS[String(v)] ?? String(v);
    case 'disposition': return String(v);
    default:
      if (c.key === 'whatsappConsent') return ({ unknown: 'Not asked', opted_in: 'Opted in', opted_out: 'Opted out' } as Record<string, string>)[String(v)] ?? String(v);
      if (c.key === 'probability') return `${v}%`;
      return String(v);
  }
}
