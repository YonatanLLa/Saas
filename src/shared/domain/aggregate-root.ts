import type { DomainEvent } from "./domain-event.js";
import { Entity } from "./entity.js";

export abstract class AggregateRoot<TId extends string = string> extends Entity<TId> {
  private _version: number;
  private readonly _domainEvents: DomainEvent[] = [];

  protected constructor(id: TId, version = 0) {
    super(id);
    this._version = version;
  }

  get version(): number {
    return this._version;
  }

  protected incrementVersion(): void {
    this._version += 1;
  }

  protected recordEvent(event: DomainEvent): void {
    this._domainEvents.push(event);
  }

  peekDomainEvents(): readonly DomainEvent[] {
    return [...this._domainEvents];
  }

  pullDomainEvents(): readonly DomainEvent[] {
    const events = [...this._domainEvents];
    this._domainEvents.length = 0;
    return events;
  }
}
