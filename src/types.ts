export type AppPage = 'home' | 'take' | 'complete' | 'gallery' | 'space';

export interface PartnerSummary {
  id: string;
  name: string;
  avatarUrl: string;
  city: string;
}

export interface PartnerUser extends PartnerSummary {
  email: string;
  spaceId: string;
}

export interface PolaroidContribution {
  imageUrl: string;
  imageUrls?: string[];
  authorId: string;
  authorName: string;
  city: string;
  message: string;
  createdAt: string;
}

export interface SharedMemory {
  id: string;
  spaceId: string;
  starter: PolaroidContribution;
  responder: PolaroidContribution | null;
  createdAt: string;
  completedAt: string | null;
}

export interface PrivateMessage {
  id: string;
  spaceId: string;
  senderId: string;
  senderName: string;
  text: string;
  createdAt: string;
}

export interface LoveLetter {
  id: string;
  spaceId: string;
  authorId: string;
  authorName: string;
  title: string;
  body: string;
  createdAt: string;
}

export interface PrivateNotification {
  id: string;
  spaceId: string;
  recipientId: string;
  type: 'new_photo' | 'memory_completed' | 'message' | 'love_letter';
  text: string;
  targetMemoryId?: string;
  targetPage: AppPage;
  read: boolean;
  createdAt: string;
}

export interface CoupleSpace {
  id: string;
  title: string;
  inviteCode: string;
  anniversaryDate: string;
  nextMeetingDate: string;
  nextMeetingPlace: string;
  partnerIds: string[];
  partners: PartnerSummary[];
}

export interface SpaceSnapshot {
  user: PartnerUser;
  space: CoupleSpace;
  memories: SharedMemory[];
  messages: PrivateMessage[];
  letters: LoveLetter[];
  notifications: PrivateNotification[];
}
