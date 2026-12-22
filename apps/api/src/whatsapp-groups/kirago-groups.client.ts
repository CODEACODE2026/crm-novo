import { Inject, Injectable } from '@nestjs/common';
import { KiragoHttpClient } from '../whatsapp/kirago/kirago-http.client';
import type {
  KiragoGroup,
  KiragoGroupAvatarUnverifiedResponse,
  KiragoGroupIdentityData,
  KiragoGroupListData,
  KiragoGroupMutationData,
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

  create(instanceToken: string, name: string, participants: string[]) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroup>>('/group/create', {
      method: 'POST',
      headers: { token: instanceToken },
      body: { Name: name, Participants: participants },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  updateParticipants(
    instanceToken: string,
    groupJid: string,
    phones: string[],
    action: 'add' | 'remove' | 'promote' | 'demote',
  ) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupMutationData>>(
      '/group/updateparticipants',
      {
        method: 'POST',
        headers: { token: instanceToken },
        body: { GroupJID: groupJid, Phone: phones, Action: action },
        authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
      },
    );
  }

  updateName(instanceToken: string, groupJid: string, name: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupMutationData>>('/group/name', {
      method: 'POST',
      headers: { token: instanceToken },
      body: { GroupJID: groupJid, Name: name },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  updatePhoto(instanceToken: string, groupJid: string, image: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupMutationData>>('/group/photo', {
      method: 'POST',
      headers: { token: instanceToken },
      body: { GroupJID: groupJid, Image: image },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  updateDescription(instanceToken: string, groupJid: string, description: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupMutationData>>('/group/description', {
      method: 'POST',
      headers: { token: instanceToken },
      body: { groupjid: groupJid, description },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }

  leave(instanceToken: string, groupJid: string) {
    return this.http.request<KiragoGroupsEnvelope<KiragoGroupMutationData>>('/group/leave', {
      method: 'POST',
      headers: { token: instanceToken },
      body: { GroupJID: groupJid },
      authFailureCode: 'KIRAGO_INSTANCE_AUTH_FAILED',
    });
  }
}
