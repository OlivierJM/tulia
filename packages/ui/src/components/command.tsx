import { Command } from 'cmdk';
import type { LucideIcon } from 'lucide-react';
import { Dialog, DialogContent } from './dialog';

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  icon?: LucideIcon;
  keywords?: string[];
  onSelect: () => void;
}

/** ⌘K / Ctrl K command palette. */
export function CommandPalette({
  open,
  onOpenChange,
  items,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: CommandItem[];
}) {
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Search and jump"
        className="top-[20%] translate-y-0 gap-2 p-0 [&>div:first-child]:sr-only"
      >
        <Command label="Command palette" className="flex flex-col">
          <Command.Input
            autoFocus
            placeholder="Search pages, servers and actions…"
            className="h-12 border-b border-border bg-transparent px-4 text-sm outline-none"
          />
          <Command.List className="max-h-80 overflow-y-auto p-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted-foreground">
              Nothing matches. Try a server name or a page.
            </Command.Empty>
            {groups.map((group) => (
              <Command.Group
                key={group}
                heading={group}
                className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground"
              >
                {items
                  .filter((i) => i.group === group)
                  .map((item) => (
                    <Command.Item
                      key={item.id}
                      value={`${item.label} ${(item.keywords ?? []).join(' ')}`}
                      onSelect={() => {
                        item.onSelect();
                        onOpenChange(false);
                      }}
                      className="flex cursor-default items-center gap-2 rounded-sm px-2 py-2 text-sm data-[selected=true]:bg-muted"
                    >
                      {item.icon ? (
                        <item.icon className="size-4 text-muted-foreground" aria-hidden="true" />
                      ) : null}
                      {item.label}
                    </Command.Item>
                  ))}
              </Command.Group>
            ))}
          </Command.List>
        </Command>
      </DialogContent>
    </Dialog>
  );
}
