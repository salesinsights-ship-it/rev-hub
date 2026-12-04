import { TemplateEditor } from '../../../email/templates/[id]/editor';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <TemplateEditor id={id === 'new' ? null : id} channel="whatsapp" />;
}
