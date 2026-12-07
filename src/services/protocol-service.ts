export interface QuickJournalProtocolDependencies {
  isSetupComplete(): boolean;
  openSetup(): void;
  openToday(): Promise<void>;
  unknownAction(): void;
}

export class QuickJournalProtocolService {
  private inFlight: Promise<void> | undefined;

  constructor(private readonly dependencies: QuickJournalProtocolDependencies) {}

  async handle(params: Record<string, string>): Promise<void> {
    if (params.action !== "write-today") {
      this.dependencies.unknownAction();
      return;
    }
    await this.writeToday();
  }

  async writeToday(): Promise<void> {
    if (!this.dependencies.isSetupComplete()) {
      this.dependencies.openSetup();
      return;
    }
    if (this.inFlight) return this.inFlight;
    const operation = this.dependencies.openToday();
    this.inFlight = operation;
    try { await operation; }
    finally { if (this.inFlight === operation) this.inFlight = undefined; }
  }
}
