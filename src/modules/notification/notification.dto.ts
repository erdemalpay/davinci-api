export class CreateNotificationDto {
  message: {
    key: string;
    params: Record<string, any>;
  };
  type: string;
  createdBy?: string;
  selectedUsers?: string[];
  selectedRoles?: number[];
  selectedLocations?: number[];
  seenBy?: string[];
  mutedBy?: string[];
  event?: string;
  isAssigned?: boolean;
  isActive?: boolean;
  // Kişiye özel bildirim: alıcılar olay şablonundan alınmaz, kaydedilmez
  isPersonal?: boolean;
}

export const personalRecipients = (userId: string) => ({
  selectedUsers: [userId],
  selectedRoles: [],
  selectedLocations: [],
  isPersonal: true,
});

export enum NotificationType {
  INFORMATION = 'INFORMATION',
  WARNING = 'WARNING',
  ERROR = 'ERROR',
  SUCCESS = 'SUCCESS',
  ORDER = 'ORDER',
}

export class NotificationQueryDto {
  after?: string;
  before?: string;
  type?: string;
  event?: string;
  sort?: string;
  search?: string;
  asc?: number;
  page?: number;
  limit?: number;
}

export enum NotificationEventType {
  COMPLETECOUNT = 'COMPLETECOUNT',
  NEGATIVESTOCK = 'NEGATIVESTOCK',
  ZEROSTOCK = 'ZEROSTOCK',
  STOCKRESTORED = 'STOCKRESTORED',
  LOSSPRODUCT = 'LOSSPRODUCT',
  IKASTAKEAWAY = 'IKASTAKEAWAY',
  SHOPIFYTAKEAWAY = 'SHOPIFYTAKEAWAY',
  SHOPIFYORDER = 'SHOPIFYORDER',
  TRENDYOLORDER = 'TRENDYOLORDER',
  LATESHIFTSTART = 'LATESHIFTSTART',
  KITCHENACTIVATED = 'KITCHENACTIVATED',
  KITCHENDEACTIVATED = 'KITCHENDEACTIVATED',
  KITCHENNOTCONFIRMED = 'KITCHENNOTCONFIRMED',
  NIGHTOPENTABLE = 'NIGHTOPENTABLE',
  EARLYSHIFTEND = 'EARLYSHIFTEND',
  UNCOMPLETEDCHECKLIST = 'UNCOMPLETEDCHECKLIST',
  UNFINISHEDVISIT = 'UNFINISHEDVISIT',
  SHIFTCHANGEREQUESTED = 'SHIFTCHANGEREQUESTED',
  SHIFTCHANGEAPPROVED = 'SHIFTCHANGEAPPROVED',
  SHIFTCHANGEREJECTED = 'SHIFTCHANGEREJECTED',
  CONCURRENTBREAK = 'CONCURRENTBREAK',
  GAMEASSIGNMENTREMINDER = 'GAMEASSIGNMENTREMINDER',
  GAMEASSIGNMENTOVERDUE = 'GAMEASSIGNMENTOVERDUE',
  GAMEASSIGNMENTVERIFYREQUEST = 'GAMEASSIGNMENTVERIFYREQUEST',
  GROUPEVENTREQUEST = 'GROUPEVENTREQUEST',
  ONLINEORDERREQUEST = 'ONLINEORDERREQUEST',
}
