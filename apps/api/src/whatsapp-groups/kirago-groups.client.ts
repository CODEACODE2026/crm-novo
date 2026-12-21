import { Inject, Injectable } from '@nestjs/common';
import { KiragoHttpClient } from '../whatsapp/kirago/kirago-http.client';
import type {
  KiragoGroup,
  KiragoGroupAvatarUnverifiedResponse,
  KiragoGroupIdentityData,
  KiragoGroupListData,
  KiragoGroupsEnvelope,
} from './kirago-groups.contracts';

@Injectable()
export class KiragoGroupsClient {
  constructor(@Inject(KiragoHttpClient) private readonly http: KiragoHttpClient) {}

  list(instanceToken: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupListData>>('/group/list', {
      headers: { token: instanceToken },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  info(instanceToken: string, groupJid: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroup>>(
      `/group/info?groupJID=${encodeURIComponent(groupJid)}`,
      {
        headers: { token: instanceToken },
        authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
      },
    );
  }

  identity(instanceToken: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupIdentityData>>('/session/status', {
      headers: { token: instanceToken },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  // Kept typed as unknown and unused until the success envelope is proved.
  avatar(instanceToken: string, groupJid: string, preview = true, base64 = true) {
    const query = new URLSearchParams({
      groupJID: groupJid,
      preview: String(preview),
      base64: String(base64),
    });
    return this.http.request<KiragoGroupAvatarUnverifiedResponse>(`/group/avatar?${query}`, {
      headers: { token: instanceToken },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }
}
