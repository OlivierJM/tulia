/** Tulia worker entry point (bundled into the image as dist/worker.js). */
import { runWorker } from '@tulia/api/worker';

await runWorker();
