import { EditIntegration } from './edit';

export default async function EditIntegrationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <EditIntegration id={id} />;
}
