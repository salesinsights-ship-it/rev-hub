import { ButtonLink, Card, EmptyState } from '@/components/ui';

export default function NotFound() {
  return (
    <Card>
      <EmptyState icon="search" title="That page doesn't exist" action={<ButtonLink href="/" variant="primary">Go home</ButtonLink>}>
        Check the address, or press Ctrl K to search.
      </EmptyState>
    </Card>
  );
}
