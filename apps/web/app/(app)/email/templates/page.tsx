import { TemplatesList } from '@/components/templates-list';

/** Email templates: shared by the whole team, used when emailing contacts. */
export default function EmailTemplatesPage() { return <TemplatesList channel="email" />; }
