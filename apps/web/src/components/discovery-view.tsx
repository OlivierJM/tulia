import type { DiscoveryData } from '@keelson/shared';
import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@keelson/ui';
import { type ReactNode, useState } from 'react';
import { CodeBlock, Fact } from './common';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-4 md:grid-cols-3">{children}</dl>;
}

function List({ items, empty = 'None' }: { items: string[]; empty?: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-1 font-mono text-xs">
      {items.map((i) => (
        <li key={i} className="break-all">
          {i}
        </li>
      ))}
    </ul>
  );
}

const groups = [
  'system',
  'php',
  'web',
  'database',
  'app',
  'layout',
  'schedule',
  'security',
] as const;
const groupLabels: Record<(typeof groups)[number], string> = {
  system: 'System',
  php: 'PHP',
  web: 'Web server',
  database: 'Database',
  app: 'App',
  layout: 'Release layout',
  schedule: 'Scheduled jobs',
  security: 'Security',
};

/** Discovery grouped as the plan asks (D.3 Server detail → Discovery). */
export function DiscoveryView({ data }: { data: DiscoveryData }) {
  const [raw, setRaw] = useState(false);
  const d = data;
  return (
    <div className="flex flex-col gap-4">
      <Tabs defaultValue="system">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Discovery sections">
            {groups.map((g) => (
              <TabsTrigger key={g} value={g}>
                {groupLabels[g]}
              </TabsTrigger>
            ))}
          </TabsList>
          <button
            type="button"
            className="text-sm text-accent underline-offset-4 hover:underline"
            onClick={() => setRaw((r) => !r)}
          >
            {raw ? 'Hide raw JSON' : 'Show raw JSON'}
          </button>
        </div>
        <TabsContent value="system">
          <Section title="System">
            <Facts>
              <Fact label="Operating system">{d.system.osPrettyName}</Fact>
              <Fact label="CPU">{d.system.cpuCount ? `${d.system.cpuCount} vCPU` : null}</Fact>
              <Fact label="Memory">{d.system.memoryTotal}</Fact>
              <Fact label="Time zone">{d.system.timezone}</Fact>
              <Fact label="Bitnami stack">{d.system.isBitnami ? 'Yes' : 'No'}</Fact>
              <Fact label="Kernel">
                {d.system.kernel?.split(' ').slice(2, 3).join(' ') || null}
              </Fact>
            </Facts>
            {d.system.disks.length ? (
              <div className="mt-4">
                <h3 className="mb-2 text-xs text-muted-foreground">Disks</h3>
                <List
                  items={d.system.disks.map(
                    (x) => `${x.mount}  ${x.available} free of ${x.size} (${x.usePercent} used)`,
                  )}
                />
              </div>
            ) : null}
          </Section>
        </TabsContent>
        <TabsContent value="php">
          <Section title="PHP">
            <Facts>
              <Fact label="Version">{d.php.version}</Fact>
              <Fact label="Binary">{d.php.binary}</Fact>
              <Fact label="FPM user">{d.php.fpm.user}</Fact>
              <Fact label="FPM socket">{d.php.fpm.socket}</Fact>
              <Fact label="memory_limit">{d.php.ini.memory_limit}</Fact>
              <Fact label="upload_max_filesize">{d.php.ini.upload_max_filesize}</Fact>
            </Facts>
            <div className="mt-4">
              <h3 className="mb-2 text-xs text-muted-foreground">
                Extensions ({d.php.modules.length})
              </h3>
              <p className="flex flex-wrap gap-1">
                {d.php.modules.map((m) => (
                  <Badge key={m}>{m}</Badge>
                ))}
              </p>
            </div>
          </Section>
        </TabsContent>
        <TabsContent value="web">
          <Section title="Web server">
            <Facts>
              <Fact label="Server">
                {d.web.server ? `${d.web.server} ${d.web.version ?? ''}` : null}
              </Fact>
              <Fact label="Server names">{d.web.serverNames.join(', ') || null}</Fact>
              <Fact label="Upload limit">{d.web.clientMaxBodySize}</Fact>
              <Fact label="FastCGI timeout">{d.web.fastcgiReadTimeout}</Fact>
              <Fact label="Uses $realpath_root">{d.web.usesRealpathRoot ? 'Yes' : 'No'}</Fact>
              <Fact label="Document roots">{d.web.roots.join(', ') || null}</Fact>
            </Facts>
            {d.web.certificates.length ? (
              <div className="mt-4">
                <h3 className="mb-2 text-xs text-muted-foreground">TLS certificates</h3>
                <List
                  items={d.web.certificates.map(
                    (c) => `${c.path} — expires ${c.notAfter ?? 'unknown'}`,
                  )}
                />
              </div>
            ) : null}
          </Section>
        </TabsContent>
        <TabsContent value="database">
          <Section title="Database">
            <Facts>
              <Fact label="Engine">
                {d.database.engine ? `${d.database.engine} ${d.database.version ?? ''}` : null}
              </Fact>
              <Fact label="Database">{d.database.database}</Fact>
              <Fact label="Size">
                {d.database.appSchemaMb !== null ? `${d.database.appSchemaMb} MB` : null}
              </Fact>
              <Fact label="Tables">{d.database.appTableCount}</Fact>
              <Fact label="Collations">
                {Object.keys(d.database.tableCollations).join(', ') || null}
              </Fact>
              <Fact label="App connects as">{d.database.grantsFor}</Fact>
              <Fact label="Routines, triggers, events, views">
                {d.database.routines === null
                  ? null
                  : `${d.database.routines}, ${d.database.triggers}, ${d.database.events}, ${d.database.views}`}
              </Fact>
            </Facts>
          </Section>
        </TabsContent>
        <TabsContent value="app">
          <Section title="App">
            <Facts>
              <Fact label="Laravel">{d.app.laravelVersion}</Fact>
              <Fact label="Environment">
                {d.app.config['app.env'] ?? d.app.env.find((e) => e.key === 'APP_ENV')?.value}
              </Fact>
              <Fact label="Composer platform PHP">{d.app.composer.platformPhp}</Fact>
              <Fact label="Queue">{d.app.config['queue.default']}</Fact>
              <Fact label="Sessions">{d.app.config['session.driver']}</Fact>
              <Fact label="Cache">{d.app.config['cache.default']}</Fact>
            </Facts>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">
                  .env keys (values hidden unless harmless)
                </h3>
                <List
                  items={d.app.env.map(
                    (e) =>
                      `${e.key}${e.value !== undefined ? `=${e.value}` : e.empty ? ' (empty)' : ' (hidden)'}`,
                  )}
                />
              </div>
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">
                  PHP constraints from installed packages
                </h3>
                <List
                  items={d.app.composer.phpRequirements.map((r) => `${r.package}: ${r.constraint}`)}
                />
              </div>
            </div>
          </Section>
        </TabsContent>
        <TabsContent value="layout">
          <Section title="Release layout">
            <Facts>
              <Fact label="Base directory">{d.app.baseDirectory}</Fact>
              <Fact label="Current release">{d.app.currentRelease}</Fact>
              <Fact label="Releases kept">{d.app.releases.length || null}</Fact>
              <Fact label="Naming">{d.app.releaseNaming}</Fact>
              <Fact label=".env and storage">
                {d.app.hasSharedDir
                  ? 'In shared/'
                  : d.app.envInBase
                    ? 'In the base directory'
                    : null}
              </Fact>
              <Fact label="Owner / web user">
                {d.app.owner ? `${d.app.owner} / ${d.app.webUser ?? '?'}` : null}
              </Fact>
              <Fact label="Uploads">{d.app.sizes.uploads}</Fact>
              <Fact label="Deploy lock">{d.app.lockPresent ? 'Present' : 'Not present'}</Fact>
            </Facts>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Deploy hooks</h3>
                <List items={d.pipeline.hooks.map((h) => `${h.name}  sha256 ${h.sha256Prefix}`)} />
              </div>
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Not migrated</h3>
                <List items={d.app.strayFiles} />
              </div>
            </div>
          </Section>
        </TabsContent>
        <TabsContent value="schedule">
          <Section title="Scheduled jobs">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Laravel schedule</h3>
                <List items={d.app.schedule} />
              </div>
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Crontabs</h3>
                <List
                  items={Object.entries(d.pipeline.crontabs).flatMap(([u, l]) =>
                    l.map((x) => `${u}: ${x}`),
                  )}
                />
              </div>
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Supervisor programs</h3>
                <List items={d.pipeline.supervisorPrograms} />
              </div>
            </div>
          </Section>
        </TabsContent>
        <TabsContent value="security">
          <Section title="Security">
            <Facts>
              <Fact label="Root login">{d.security.sshd.permitrootlogin}</Fact>
              <Fact label="Password login">{d.security.sshd.passwordauthentication}</Fact>
              <Fact label="Firewall">{d.security.ufw}</Fact>
              <Fact label="fail2ban">{d.security.fail2ban}</Fact>
              <Fact label="Pending upgrades">{d.security.pendingUpgrades}</Fact>
            </Facts>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Listening ports</h3>
                <List items={d.security.listening.map((l) => `${l.address} ${l.process}`)} />
              </div>
              <div>
                <h3 className="mb-2 text-xs text-muted-foreground">Authorized keys</h3>
                <List
                  items={d.security.authorizedKeys.flatMap((a) =>
                    a.fingerprints.map((f) => `${a.file}: ${f}`),
                  )}
                />
              </div>
            </div>
          </Section>
        </TabsContent>
      </Tabs>
      {raw ? <CodeBlock>{JSON.stringify(d, null, 2)}</CodeBlock> : null}
    </div>
  );
}
