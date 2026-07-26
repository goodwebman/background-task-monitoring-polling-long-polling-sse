export class JobNotFoundError extends Error {
  constructor(readonly jobId: string) {
    super(`Job ${jobId} not found`);
    this.name = 'JobNotFoundError';
  }
}

export class JobAlreadyFinishedError extends Error {
  constructor(readonly jobId: string) {
    super(`Job ${jobId} is already finished`);
    this.name = 'JobAlreadyFinishedError';
  }
}
