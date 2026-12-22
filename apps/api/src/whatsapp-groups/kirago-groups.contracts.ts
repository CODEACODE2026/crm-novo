export type KiragoGroupParticipant = {
  JID: string;
  IsAdmin?: boolean;
  IsSuperAdmin?: boolean;
};

export type KiragoGroup = {
  JID: string;
  Name?: string;
  OwnerJID?: string;
  GroupCreated?: number | string;
  Participants?: KiragoGroupParticipant[];
  IsAnnounce?: boolean;
  IsEphemeral?: boolean;
  IsLocked?: boolean;
  DisappearingTimer?: number;
  Topic?: string;
  NameSetAt?: number | string;
  ParticipantVersionID?: string;
  AnnounceVersionID?: string;
};

export type KiragoGroupsEnvelope<T> = {
  code?: number;
  success?: boolean;
  data?: T;
};

export type KiragoGroupListData = { Groups?: KiragoGroup[] };

export type KiragoGroupMutationData = {
  Details?: unknown;
  PictureID?: string;
};

export type KiragoGroupIdentityData = {
  jid?: string;
  JID?: string;
  lid?: string;
  LID?: string;
  phone?: string;
  Phone?: string;
};

// The operator has only proved that base64=true returns a Data URL in a
// `base64` field. The surrounding success envelope is deliberately unknown.
export type KiragoGroupAvatarUnverifiedResponse = unknown;
