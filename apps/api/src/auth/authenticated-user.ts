export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN';
  sessionId: string;
  sessionFamilyId: string;
  authVersion: number;
}
