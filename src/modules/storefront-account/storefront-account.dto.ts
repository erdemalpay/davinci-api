// Bodies sent by the kutuoyunual.com "Profilim" page through the app proxy.
// Everything is re-checked in StorefrontAccountService; nothing here is trusted.

export class UpdateProfileDto {
  firstName?: string;
  lastName?: string;
  // Empty string clears the phone number.
  phone?: string;
}

export class AddressDto {
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  zip?: string;
  phone?: string;
}

export class SaveAddressDto {
  address: AddressDto;
  setAsDefault?: boolean;
}

// "Siparişlerim" cancel / return requests (StorefrontOrdersService).
export class OrderCancelRequestDto {
  note?: string;
}

export class OrderReturnItemDto {
  // Numeric FulfillmentLineItem id from the order state.
  id: string;
  quantity: number;
}

export class OrderReturnRequestDto {
  items: OrderReturnItemDto[];
  // Key of RETURN_REASONS (damaged, wrong_item, missing_parts, changed_mind, other).
  reason: string;
  note?: string;
}
