// Where the engine's context plays, and when to switch it (phase-4 §4.3, ADR-243, ADR-594).
// Kept apart from main.ts, so a test can fake the device list.

export class Sinks {
  /** Output device ids as last listed; null before the first listing. */
  private ids: readonly string[] | null = null;
  /** The device the context was made on wasn't in the first listing. */
  private missingAtStart = false;
  /** `setSinkId` calls made. */
  switches = 0;

  /** `start`: the device the context was made on (`?sink=`); '' for the system default. */
  constructor(private readonly start: string) {}

  listed(ids: readonly string[]): void {
    if (this.ids === null) this.missingAtStart = this.start !== '' && !ids.includes(this.start);
    this.ids = ids;
  }

  /**
   * Where the context really plays, given `ctx.sinkId`. One made on a device that wasn't
   * connected falls back to the system default by itself, though `ctx.sinkId` names that device
   * (ADR-243). One whose device goes away later has no fallback of its own: it is still on that
   * device, so main's '' switches it (ADR-594).
   */
  actual(sinkId: string): string {
    const fellBack =
      this.switches === 0 &&
      this.missingAtStart &&
      sinkId === this.start &&
      this.ids?.includes(sinkId) === false;
    return fellBack ? '' : sinkId;
  }

  /**
   * The id to switch to for main's choice, or null: nothing listed yet, a device that isn't
   * listed, or the one the context already has (never a no-op `setSinkId`, ADR-011).
   */
  target(want: string, sinkId: string): string | null {
    if (this.ids === null || (want !== '' && !this.ids.includes(want))) return null;
    return this.actual(sinkId) === want ? null : want;
  }
}
