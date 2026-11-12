#!/usr/bin/env node
/**
 * `keelson` CLI: init, migrate, doctor, create-admin, seed-demo, profile-import, setup-link (Part E.2).
 * In the container: `docker compose exec keelson keelson doctor`.
 */
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import {
  type AppContext,
  announceSetup,
  bootstrap,
  hashPassword,
  importProfile,
  issueSetupToken,
  loadConfig,
  runDoctor,
} from '@keelson/api/cli-support';
import { brand } from '@keelson/brand';
import { memberships, users, workspaces } from '@keelson/db';
import { seedDemoWorkspace } from '@keelson/db/seed';
import { Command } from 'commander';
import { eq } from 'drizzle-orm';

const log = (m: string) => console.log(m);

async function withContext<T>(fn: (ctx: AppContext) => Promise<T>): Promise<T> {
  const ctx = await bootstrap(loadConfig(), () => {});
  try {
    return await fn(ctx);
  } finally {
    await ctx.pool.end();
  }
}

const program = new Command()
  .name(brand.cliName)
  .description(`${brand.name}: ${brand.tagline}`)
  .version(process.env.KEELSON_VERSION ?? '0.0.0-dev');

program
  .command('init')
  .description('Generate instance keys, apply migrations and print the first-run setup link')
  .action(async () => {
    await withContext(async (ctx) => {
      log(`Data directory: ${ctx.config.KEELSON_DATA_DIR}`);
      log('Migrations applied.');
      await announceSetup(ctx, log);
    });
  });

program
  .command('migrate')
  .description('Apply pending database migrations (safe to run while Keelson is running)')
  .action(async () => {
    await withContext(async () => log('Migrations applied.'));
  });

program
  .command('doctor')
  .description(
    'Check database, migrations, master key, connections, clock and disk, and print fixes',
  )
  .option('-w, --workspace <slug>', 'also check the connections of this workspace')
  .action(async (opts: { workspace?: string }) => {
    const failed = await withContext(async (ctx) => {
      let workspaceId: string | undefined;
      if (opts.workspace) {
        const [ws] = await ctx.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.slug, opts.workspace));
        workspaceId = ws?.id;
      }
      const checks = await runDoctor(ctx, workspaceId);
      const icon = { ok: '✓', warn: '!', fail: '✗' } as const;
      for (const c of checks) {
        log(`${icon[c.status]} ${c.name.padEnd(20)} ${c.message}`);
        if (c.fix && c.status !== 'ok') log(`  ↳ ${c.fix}`);
      }
      return checks.some((c) => c.status === 'fail');
    });
    process.exitCode = failed ? 1 : 0;
  });

program
  .command('create-admin')
  .description('Create an owner account (or reset its password) in a workspace')
  .requiredOption('-e, --email <email>', 'email address')
  .option('-n, --name <name>', 'display name', 'Administrator')
  .option('-w, --workspace <name>', 'workspace name (created if missing)', 'Default')
  .option('--password-stdin', 'read the password from standard input instead of prompting')
  .action(
    async (opts: { email: string; name: string; workspace: string; passwordStdin?: boolean }) => {
      let password: string;
      if (opts.passwordStdin) {
        const chunks: Buffer[] = [];
        for await (const c of stdin) chunks.push(c as Buffer);
        password = Buffer.concat(chunks).toString('utf8').trim();
      } else {
        const rl = createInterface({ input: stdin, output: stdout });
        password = (await rl.question('Password (12+ characters): ')).trim();
        rl.close();
      }
      if (password.length < 12) {
        console.error('The password must be at least 12 characters.');
        process.exitCode = 1;
        return;
      }
      await withContext(async (ctx) => {
        const email = opts.email.toLowerCase();
        const passwordHash = await hashPassword(password);
        let [ws] = await ctx.db
          .select()
          .from(workspaces)
          .where(eq(workspaces.name, opts.workspace));
        if (!ws) {
          [ws] = await ctx.db
            .insert(workspaces)
            .values({
              name: opts.workspace,
              slug: opts.workspace.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
            })
            .returning();
        }
        let [user] = await ctx.db.select().from(users).where(eq(users.email, email));
        if (user) {
          await ctx.db.update(users).set({ passwordHash }).where(eq(users.id, user.id));
          log(`Password reset for ${email}.`);
        } else {
          [user] = await ctx.db
            .insert(users)
            .values({ email, name: opts.name, passwordHash })
            .returning();
          log(`Created ${email}.`);
        }
        const [m] = await ctx.db.select().from(memberships).where(eq(memberships.userId, user!.id));
        if (!m)
          await ctx.db
            .insert(memberships)
            .values({ workspaceId: ws!.id, userId: user!.id, role: 'owner' });
        log(`${email} is an owner of "${ws!.name}".`);
      });
    },
  );

program
  .command('seed-demo')
  .description(
    'Create the demo workspace (fake fleet, findings, a migration mid-run, pending approvals)',
  )
  .option('--email <email>', 'demo owner email', 'demo@keelson.local')
  .option('--password <password>', 'demo owner password', 'keelson-demo-password')
  .action(async (opts: { email: string; password: string }) => {
    await withContext(async (ctx) => {
      const [existing] = await ctx.db.select().from(users).where(eq(users.email, opts.email));
      if (existing) {
        log(`${opts.email} already exists; demo workspace not created again.`);
        return;
      }
      const demo = await seedDemoWorkspace(ctx.db, ctx.vault, {
        owner: {
          email: opts.email,
          name: 'Demo Owner',
          passwordHash: await hashPassword(opts.password),
        },
      });
      log(
        `Demo workspace created (${Object.keys(demo.serverIds).length} servers). Sign in as ${opts.email}.`,
      );
    });
  });

program
  .command('profile-import')
  .description('Add a server profile, or a new version of one, from a YAML file (use - for stdin)')
  .requiredOption('-w, --workspace <slug>', 'workspace slug (see Settings → Workspace)')
  .argument('<file>', 'profile YAML, e.g. policies/profiles/sekela-staging.yaml')
  .action(async (file: string, opts: { workspace: string }) => {
    const { readFileSync } = await import('node:fs');
    let text: string;
    if (file === '-') {
      const chunks: Buffer[] = [];
      for await (const c of stdin) chunks.push(c as Buffer);
      text = Buffer.concat(chunks).toString('utf8');
    } else {
      text = readFileSync(file, 'utf8');
    }
    await withContext(async (ctx) => {
      const r = await importProfile(ctx, opts.workspace, text);
      if (r.issues) {
        console.error('The profile is not valid:');
        for (const i of r.issues) console.error(`  ${i.path || '(root)'}: ${i.message}`);
        process.exitCode = 1;
        return;
      }
      log(`Saved profile ${r.name} version ${r.version}.`);
    });
  });

program
  .command('setup-link')
  .description('Print a new first-run setup link (only while no owner exists)')
  .action(async () => {
    await withContext(async (ctx) => {
      const [u] = await ctx.db.select().from(users).limit(1);
      if (u) {
        log('Setup is complete. Use `keelson create-admin` to add or reset an owner.');
        return;
      }
      const token = await issueSetupToken(ctx.config.KEELSON_DATA_DIR);
      log(
        `${(ctx.config.KEELSON_PUBLIC_URL ?? `http://localhost:${ctx.config.PORT}`).replace(/\/$/, '')}/setup?token=${token}`,
      );
    });
  });

await program.parseAsync(process.argv);
