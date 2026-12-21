import { WorkerEntrypoint } from 'cloudflare:workers';

export default class UnavailableAi extends WorkerEntrypoint {
  run() {
    throw new Error('Workers AI is unavailable in the local predeploy probe.');
  }
}
