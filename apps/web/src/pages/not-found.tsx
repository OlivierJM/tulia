import { Button, EmptyState } from '@keelson/ui';
import { Link } from '@tanstack/react-router';
import { Compass } from 'lucide-react';

export function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-16">
      <EmptyState
        icon={Compass}
        title="This page does not exist"
        description="The link may be old, or the item was removed. Nothing was changed."
        action={
          <Button asChild variant="secondary">
            <Link to="/">Go to the overview</Link>
          </Button>
        }
      />
    </div>
  );
}
