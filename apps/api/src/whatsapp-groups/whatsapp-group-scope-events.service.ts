import { Injectable } from '@nestjs/common';

export type WhatsAppGroupScopeChange = {
  connectionId: string;
  authorized: boolean;
  authorizationVersion?: number;
};

@Injectable()
export class WhatsAppGroupScopeEventsService {
  private readonly listeners = new Set<(event: WhatsAppGroupScopeChange) => void>();

  subscribe(listener: (event: WhatsAppGroupScopeChange) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: WhatsAppGroupScopeChange) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // The persisted scope remains authoritative; subscribers also revalidate on heartbeat.
      }
    }
  }
}
