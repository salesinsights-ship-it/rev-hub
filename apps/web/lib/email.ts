// Shapes the email screens share with the API.
export interface EmailTemplate {
  id: string; name: string; subject: string; body: string; createdBy: string; createdByName: string | null; updatedByName: string | null;
  createdAt: string; updatedAt: string; can: { edit: boolean; delete: boolean };
}
export interface MergeField { key: string; label: string; example: string }
export interface RenderedEmail { subject: string; text: string; html: string; emptyFields: string[]; contactName: string | null }

/** Manager and Read Only roles can use templates but not write them (same rule as logging activities). */
export const canWriteTemplates = (role: string | null | undefined) => !!role && !['Read Only', 'Manager'].includes(role);
