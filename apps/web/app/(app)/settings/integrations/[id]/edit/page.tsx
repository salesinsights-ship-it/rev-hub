import { WebhookWizard } from '../../webhook-wizard';

export default async function EditIntegrationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <WebhookWizard id={id} />;
}
