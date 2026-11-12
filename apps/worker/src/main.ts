/** Keelson worker entry point (bundled into the image as dist/worker.js). */
import { runWorker } from '@keelson/api/worker';

await runWorker();
