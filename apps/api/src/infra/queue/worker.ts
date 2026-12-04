// Production worker entrypoint referenced by apps/api/fly.toml [processes.worker]
import { bootWorker } from '../../worker/index.js';

bootWorker();
