// Explicit meanings take priority over the stable palette for custom values.
const palette = ['violet', 'blue', 'teal', 'pink', 'indigo', 'orange'] as const;
export function hue(label: string) {
  const key = label.trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!key || /^(any |all |select |choose |other$|inactive|to do|no |none|unassigned|—)/.test(key)) return 'slate';
  if (/lost|disqualif|overdue|urgent|wrong|failed|bounce|do not|opted out|not interested|cancel|delete/.test(key)) return 'rose';
  if (/won|convert|verified|completed|done|whatsapp|referral|success|delivered|paid|^low$/.test(key)) return 'green';
  if (/^contacts$|^data quality$|^discovery/.test(key)) return 'teal';
  if (/^home$|^school groups$/.test(key)) return 'indigo';
  if (/^leads$|^school branches$/.test(key)) return 'blue';
  if (/^deals$|^forecast$/.test(key)) return 'green';
  if (/negotiat|call|^high$|attempt/.test(key)) return 'orange';
  if (/medium|normal|follow up|proposal|pending|waiting/.test(key)) return 'amber';
  if (/demo|discovery|meeting|scheduled/.test(key)) return 'teal';
  if (/qualif|contacted|connected|review|email|interested/.test(key)) return 'violet';
  if (/new|open|in progress|prospect|linkedin|sent/.test(key)) return 'blue';
  if (/event/.test(key)) return 'pink';
  if (/website/.test(key)) return 'indigo';
  let hash = 0;
  for (const c of key) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return palette[hash % palette.length];
}
