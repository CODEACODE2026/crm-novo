import { Injectable } from '@nestjs/common';

export type AuthSessionRevocationEvent =
  { scope: 'family'; familyId: string; userId: string } | { scope: 'user'; userId: string };

type RevocationListener = (event: AuthSessionRevocationEvent) => void;

@Injectable()
export class AuthSessionEventsService {
  private readonly listeners = new Set<RevocationListener>();

  subscribe(listener: RevocationListener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: AuthSessionRevocationEvent) {
    for (const listener of this.listeners) listener(event);
  }
}
