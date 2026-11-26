import { defineRailway, github, postgres, preserve, project, service, volume } from 'railway/iac';

export default defineRailway(() => {
  const Postgres = postgres('Postgres', { region: 'europe-west4-drams3a' });
  Postgres.networking = { privateNetworkEndpoint: 'postgres' };
  const tuliaData = volume('tulia-data', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'europe-west4-drams3a',
    sizeMB: 5000,
  });
  const postgresVolume = volume('postgres-volume', {
    alerts: { usage: { '100': {}, '80': {}, '95': {} } },
    allowOnlineResize: true,
    region: 'europe-west4-drams3a',
    sizeMB: 5000,
  });
  const tulia = service('tulia', {
    source: github('OlivierJM/tulia', { branch: 'main', checkSuites: false }),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'deploy/Dockerfile' },
    healthcheck: '/readyz',
    healthcheckTimeout: 120,
    replicas: { 'europe-west4-drams3a': 1 },
    deploy: {
      limitOverride: { containers: { cpu: 1, memoryBytes: 1000000000 } },
      restartPolicyMaxRetries: 5,
    },
    volumeMounts: { '/data': tuliaData },
    env: {
      DATABASE_URL: preserve(),
      RAILWAY_RUN_UID: preserve(),
      TULIA_ALLOW_REMOTE: preserve(),
      TULIA_MASTER_KEY: preserve(),
      TULIA_PUBLIC_URL: preserve(),
    },
  });

  return project('blissful-laughter', {
    resources: [Postgres, tulia, tuliaData, postgresVolume],
  });
});
