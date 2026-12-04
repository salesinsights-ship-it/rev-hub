import { SendPage } from './send';

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SendPage id={id} />;
}
