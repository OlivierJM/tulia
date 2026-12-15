import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  PageHeader,
  SeverityBadge,
  Skeleton,
  StatusBadge,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@tulia/ui';
import { api } from '../lib/api';

interface PoliciesResponse {
  php: {
    updated: string;
    allowedBranches: { branch: string; floor: string; securitySupportUntil: string }[];
    endOfLife: { branch: string; on: string }[];
    advisories: { id: string; cvss: number; fixedIn: string[] }[];
    upcoming?: string;
    rules: { packageSource: string; sapi: string; rejectDotZero: boolean };
  };
  drift: {
    id: string;
    title: string;
    severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
    targets: string[];
    message: string;
    fix: string;
  }[];
  compliance: {
    serverId: string;
    name: string;
    phpVersion: string | null;
    discovered: boolean;
    compliant: boolean;
    status: string;
    reason: string;
  }[];
}

export default function PoliciesPage() {
  const q = useQuery({ queryKey: ['policies'], queryFn: () => api<PoliciesResponse>('/policies') });
  const d = q.data;
  return (
    <>
      <PageHeader
        title="Policies"
        description="Rules Tulia checks on every server, daily and after each scan. They are data files, so they can change without a Tulia release."
      />
      {!d ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="flex flex-col gap-6">
          <div className="grid gap-4 lg:grid-cols-[2fr_3fr]">
            <Card>
              <CardHeader>
                <CardTitle>PHP security policy</CardTitle>
                <CardDescription>
                  Updated {d.php.updated}. Packages from {d.php.rules.packageSource},{' '}
                  {d.php.rules.sapi}.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4 text-sm">
                <Table>
                  <caption className="sr-only">Allowed PHP branches</caption>
                  <THead>
                    <tr>
                      <TH>Branch</TH>
                      <TH>Minimum patch</TH>
                      <TH>Security support until</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {d.php.allowedBranches.map((b) => (
                      <TR key={b.branch}>
                        <TD className="font-mono">{b.branch}</TD>
                        <TD className="font-mono">{b.floor}</TD>
                        <TD>{b.securitySupportUntil}</TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
                <p>
                  Not allowed:{' '}
                  {d.php.endOfLife.map((e) => `${e.branch} (end of life ${e.on})`).join(', ')},
                  {d.php.rules.rejectDotZero ? ' any .0 release,' : ''} pre-releases, and a branch
                  the app's Laravel version does not support. A version Tulia cannot compare counts
                  as below the floor.
                </p>
                <ul className="flex flex-col gap-1">
                  {d.php.advisories.map((a) => (
                    <li key={a.id}>
                      <span className="font-mono">{a.id}</span> (CVSS {a.cvss}) fixed in{' '}
                      {a.fixedIn.join(', ')}
                    </li>
                  ))}
                </ul>
                {d.php.upcoming ? <p className="text-muted-foreground">{d.php.upcoming}</p> : null}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Compliance</CardTitle>
                <CardDescription>
                  {d.compliance.filter((c) => c.compliant).length} of {d.compliance.length} servers
                  meet the PHP policy.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <caption className="sr-only">PHP policy compliance by server</caption>
                  <THead>
                    <tr>
                      <TH>Server</TH>
                      <TH>PHP</TH>
                      <TH>Status</TH>
                    </tr>
                  </THead>
                  <TBody>
                    {d.compliance.map((c) => (
                      <TR key={c.serverId}>
                        <TD>
                          <Link
                            to="/servers/$serverId"
                            params={{ serverId: c.serverId }}
                            search={{ tab: undefined }}
                            className="hover:underline"
                          >
                            {c.name}
                          </Link>
                        </TD>
                        <TD className="font-mono text-xs">{c.phpVersion ?? '—'}</TD>
                        <TD title={c.reason}>
                          <StatusBadge
                            status={!c.discovered ? 'unknown' : c.compliant ? 'healthy' : 'blocked'}
                            label={
                              !c.discovered
                                ? 'Not checked'
                                : c.compliant
                                  ? 'Compliant'
                                  : 'Below policy'
                            }
                          />
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Setup checks</CardTitle>
              <CardDescription>
                What a scan flags in deploy scripts, cron, workflows, .env (key names only) and the
                database.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-3 md:grid-cols-2">
                {d.drift.map((r) => (
                  <li key={r.id} className="rounded-md border border-border p-3 text-sm">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {r.title} <SeverityBadge severity={r.severity} />
                    </span>
                    <p className="mt-1 text-muted-foreground">{r.message}</p>
                    <p className="mt-1">{r.fix}</p>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
