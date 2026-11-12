import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  RelativeTime,
} from '@keelson/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Bell } from 'lucide-react';
import { api } from '../lib/api';

interface NotificationItem {
  id: string;
  event: string;
  title: string;
  body: string;
  link: string | null;
  read: boolean;
  createdAt: string;
}

/** The bell (Part D.3): pending approvals and recent notifications (failed runs, cutover events). */
export function NotificationsMenu({ pendingApprovals }: { pendingApprovals: number }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const feed = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ unread: number; items: NotificationItem[] }>('/notifications?limit=8'),
    refetchInterval: 30_000,
  });
  const markRead = useMutation({
    mutationFn: () => api('/notifications/read', { body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const unread = feed.data?.unread ?? 0;
  const total = pendingApprovals + unread;
  const go = (to: string) => {
    if (to.startsWith('/')) navigate({ to });
  };
  return (
    <DropdownMenu modal={false} onOpenChange={(open) => !open && unread > 0 && markRead.mutate()}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Notifications: ${pendingApprovals} pending approvals, ${unread} unread`}
        >
          <span className="relative">
            <Bell aria-hidden="true" />
            {total > 0 ? (
              <span className="absolute -right-1.5 -top-1.5 flex size-4 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-accent-foreground">
                {total > 99 ? '99' : total}
              </span>
            ) : null}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuItem onSelect={() => go('/approvals')}>
          <span className="flex w-full items-center justify-between gap-2">
            <span>Pending approvals</span>
            <span className="tabular-nums text-muted-foreground">{pendingApprovals}</span>
          </span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="px-2 py-1.5 text-xs text-muted-foreground">
          {unread ? `${unread} new` : 'Recent'}
        </DropdownMenuLabel>
        {(feed.data?.items ?? []).length === 0 ? (
          <p className="px-2 py-2 text-sm text-muted-foreground">Nothing yet.</p>
        ) : (
          feed.data?.items.map((n) => (
            <DropdownMenuItem key={n.id} onSelect={() => n.link && go(n.link)}>
              <span className="flex w-full flex-col gap-0.5">
                <span className="flex items-start justify-between gap-2">
                  <span className={n.read ? 'text-sm' : 'text-sm font-medium'}>{n.title}</span>
                  {n.read ? null : (
                    <span className="mt-1.5 size-2 shrink-0 rounded-full bg-accent">
                      <span className="sr-only">New</span>
                    </span>
                  )}
                </span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{n.body}</span>
                <span className="text-xs text-muted-foreground">
                  <RelativeTime value={n.createdAt} />
                </span>
              </span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
