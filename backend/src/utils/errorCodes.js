'use strict';

/**
 * Catalogue of machine-readable error codes returned in `errorCode`.
 * Mobile apps and the dashboard switch on these codes, so an existing code's
 * meaning must never change. Later phases append domain codes here.
 */
const ErrorCodes = Object.freeze({
  // Generic
  INTERNAL_ERROR: { status: 500, message: 'Something went wrong. Please try again later.' },
  ROUTE_NOT_FOUND: { status: 404, message: 'The requested endpoint does not exist.' },
  NOT_FOUND: { status: 404, message: 'The requested resource was not found.' },
  SUPPORT_LIMIT: { status: 409, message: 'You have too many open support conversations.' },
  VALIDATION_ERROR: { status: 422, message: 'The request contains invalid data.' },
  INVALID_JSON: { status: 400, message: 'The request body is not valid JSON.' },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'The request body is too large.' },
  CONFLICT: { status: 409, message: 'A record with these details already exists.' },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Please slow down and try again.' },

  // Registration
  EMAIL_TAKEN: { status: 409, message: 'An account with this email already exists.' },
  PHONE_TAKEN: { status: 409, message: 'An account with this phone number already exists.' },
  // Sign in with Google (customers)
  GOOGLE_SIGNIN_DISABLED: {
    status: 503,
    message: 'Sign in with Google is not available right now. Use your email and password.',
  },
  GOOGLE_TOKEN_INVALID: { status: 401, message: 'Google sign-in could not be confirmed. Please try again.' },
  GOOGLE_NOT_ALLOWED: {
    status: 403,
    message: 'This email belongs to a seller, rider or staff account. Sign in with your email and password.',
  },
  TERMS_REQUIRED: { status: 422, message: 'Please accept the Terms and Privacy Policy to create your account.' },
  PHONE_REQUIRED: {
    status: 422,
    message: 'Add your phone number before placing an order: the rider and M-Pesa need it.',
  },
  PHONE_ALREADY_SET: { status: 409, message: 'Your account already has a phone number.' },
  INVALID_LOCATION: { status: 422, message: 'The selected county or sub-county is not valid.' },

  // Sign-in and sessions
  UNAUTHENTICATED: { status: 401, message: 'Authentication is required.' },
  INVALID_CREDENTIALS: { status: 401, message: 'Incorrect email/phone or password.' },
  TOKEN_EXPIRED: { status: 401, message: 'Your session has expired. Please refresh your token.' },
  TOKEN_INVALID: { status: 401, message: 'Your session is not valid. Please sign in again.' },
  SESSION_REVOKED: { status: 401, message: 'You have been signed out. Please sign in again.' },
  REFRESH_TOKEN_INVALID: { status: 401, message: 'Your session has ended. Please sign in again.' },
  REFRESH_TOKEN_REUSED: {
    status: 401,
    message: 'For your security you have been signed out on all devices. Please sign in again.',
  },
  REAUTH_REQUIRED: { status: 403, message: 'Please confirm your password to continue.' },
  STALE_ADJUSTMENT: {
    status: 409,
    message: 'The recorded values changed since this correction was requested. Reject it and request a new one.',
  },
  EXPORT_TOO_LARGE: { status: 422, message: 'Too many rows to export. Narrow the dates or filters.' },
  APPROVAL_REQUIRED: { status: 409, message: 'This needs approval by another Super Admin.' },
  ACCOUNT_LOCKED: { status: 423, message: 'Too many failed sign-in attempts. Please try again later.' },
  ACCOUNT_SUSPENDED: { status: 403, message: 'This account has been suspended. Please contact support.' },
  ROLE_SUSPENDED: { status: 403, message: 'This account is suspended from this action. Please contact support.' },
  APP_ACCESS_DENIED: { status: 403, message: 'This account cannot sign in to this app.' },
  FORBIDDEN: { status: 403, message: 'You do not have permission to perform this action.' },

  // Verification codes
  EMAIL_NOT_VERIFIED: { status: 403, message: 'Please verify your email address first.' },
  PHONE_NOT_VERIFIED: { status: 403, message: 'Please verify your phone number first.' },
  ALREADY_VERIFIED: { status: 409, message: 'This is already verified.' },
  CODE_INVALID: { status: 400, message: 'The code is incorrect.' },
  CODE_EXPIRED: { status: 400, message: 'The code has expired. Please request a new one.' },
  CODE_ATTEMPTS_EXCEEDED: { status: 429, message: 'Too many wrong attempts. Please request a new code.' },
  TOO_MANY_CODES: { status: 429, message: 'Please wait before requesting another code.' },
  PASSWORD_REUSED: { status: 422, message: 'The new password must be different from the current one.' },

  // Location and customers (Phase 4)
  OUTSIDE_SERVICE_AREA: {
    status: 422,
    message: 'AfriCart only operates in Kenya. This location is outside our service area.',
  },
  ADDRESS_LIMIT_REACHED: { status: 422, message: 'You have saved the maximum number of addresses. Delete one first.' },
  VENDOR_OUTSIDE_RADIUS: { status: 422, message: 'This shop is outside your delivery area.' },
  ACCOUNT_DELETION_BLOCKED: { status: 409, message: 'This account cannot be deleted right now.' },

  // Uploads (Phase 5)
  FILE_REQUIRED: { status: 422, message: 'A required file is missing.' },
  FILE_TOO_LARGE: { status: 413, message: 'The file is too large.' },
  UNSUPPORTED_FILE_TYPE: { status: 415, message: 'This type of file is not accepted.' },

  // Vendors (Phase 5)
  SHOP_NAME_TAKEN: { status: 409, message: 'A shop with this name already exists. Please choose another name.' },
  NATIONAL_ID_TAKEN: { status: 409, message: 'This National ID number is already registered.' },
  INVALID_CATEGORY: { status: 422, message: 'The selected category is not available.' },
  VENDOR_NOT_ACTIVE: { status: 403, message: 'Your shop must be approved before you can do this.' },
  SHOP_LOCATION_LOCKED: {
    status: 409,
    message: 'Your shop location is locked after approval. Submit a location change request instead.',
  },
  INVALID_STATE: { status: 409, message: 'This action is not possible in the current state.' },
  THEME_CONTRAST_TOO_LOW: { status: 422, message: 'Some colours are hard to read together. See the suggestions.' },
  THEME_NOT_ALLOWED: { status: 403, message: 'This theme option is not allowed by the platform.' },

  // Riders (Phase 6)
  PLATE_TAKEN: { status: 409, message: 'This number plate is already registered to another rider.' },
  RIDER_NOT_ACTIVE: { status: 403, message: 'Your rider account must be verified before you can go online.' },
  RIDER_OFFLINE: { status: 409, message: 'Go online before sharing your location.' },
  RIDER_ON_DELIVERY: { status: 409, message: 'Finish or hand over your current delivery first.' },

  // Products, categories and cart (Phase 7)
  CATEGORY_IN_USE: { status: 409, message: 'This category is in use. Disable it instead of deleting it.' },
  PRODUCT_UNAVAILABLE: { status: 409, message: 'This product is not available right now.' },
  INSUFFICIENT_STOCK: { status: 409, message: 'Not enough stock for the quantity requested.' },
  CONTACT_CLOSED: {
    status: 409,
    message: 'Messages and calls are only open during the delivery and for an hour after.',
  },
  CALLS_UNAVAILABLE: { status: 409, message: 'Calls are not available right now. Send a message instead.' },
  CALL_FAILED: { status: 502, message: 'The call could not be placed. Please try again, or send a message.' },
  TOO_MANY_CALLS: { status: 429, message: 'Too many calls in a short time. Wait a few minutes, or send a message.' },
  SLOT_UNAVAILABLE: { status: 422, message: 'That delivery time is not available. Choose another.' },
  PROMO_INVALID: { status: 422, message: 'That promo code cannot be used on this order.' },
  OPTION_REQUIRED: { status: 422, message: 'Choose an option (for example a size) first.' },
  USE_OPTIONS: {
    status: 409,
    message: 'This product has options: change the price and stock of each option instead.',
  },
  STOCK_BELOW_RESERVED: { status: 422, message: 'Stock cannot be lower than the quantity held for unpaid orders.' },
  IMAGE_LIMIT_REACHED: { status: 422, message: 'This product already has the maximum number of photos.' },
  TOO_MANY_VENDORS: {
    status: 422,
    message: 'Your cart already has items from the maximum number of shops for one order.',
  },
  CART_LIMIT_REACHED: { status: 422, message: 'Your cart is full. Remove something first.' },

  // Checkout and orders (Phase 8)
  CART_EMPTY: { status: 422, message: 'Your cart is empty.' },
  CART_NOT_READY: { status: 409, message: 'Some items in your cart need attention before checkout.' },
  ROUTE_TOO_LONG: {
    status: 422,
    message: 'These shops are too far apart to deliver in one trip. Remove a shop and try again.',
  },
  IDEMPOTENCY_KEY_REQUIRED: { status: 400, message: 'An Idempotency-Key header is required for this request.' },
  IDEMPOTENCY_KEY_REUSED: { status: 422, message: 'This Idempotency-Key was already used for a different request.' },
  REQUEST_IN_PROGRESS: { status: 409, message: 'This request is already being processed. Please wait.' },
  ORDER_NOT_CANCELLABLE: { status: 409, message: 'This order can no longer be cancelled.' },
  INVALID_TRANSITION: { status: 409, message: 'This status change is not allowed.' },

  // Deliveries (Phase 9)
  OFFER_EXPIRED: { status: 409, message: 'This delivery offer has expired or was taken by another rider.' },
  VENDOR_NOT_READY: { status: 409, message: 'The shop has not marked this order ready yet.' },
  WRONG_CODE: { status: 422, message: 'That code is not correct.' },
  CODE_LOCKED: { status: 423, message: 'Too many wrong codes. AfriCart support has been alerted and will help.' },
  RIDER_NOT_AVAILABLE: { status: 409, message: 'This rider is not available for a new delivery.' },

  // Payments, wallets and finance (Phase 10)
  PAYMENT_NOT_ALLOWED: { status: 409, message: 'This order cannot be paid for now.' },
  PAYMENT_IN_PROGRESS: {
    status: 409,
    message: 'A payment request is already waiting on your phone. Complete it or wait.',
  },
  PAYMENT_PROVIDER_ERROR: { status: 502, message: 'M-Pesa could not start the payment. Please try again.' },
  PAYMENT_METHOD_UNAVAILABLE: { status: 409, message: 'This way of paying is not available right now.' },
  EMAIL_REQUIRED: { status: 422, message: 'Add an email address to your account to pay by card.' },
  INVALID_AMOUNT: { status: 422, message: 'The amount is not valid.' },
  INSUFFICIENT_BALANCE: { status: 409, message: 'Your available balance is not enough for this withdrawal.' },
  WITHDRAWAL_IN_PROGRESS: { status: 409, message: 'You already have a withdrawal being processed.' },
  REFUND_TOO_LARGE: { status: 422, message: 'This refund is more than what is left to refund on the payment.' },

  // Ratings and reviews (Phase 11)
  RATING_NOT_ALLOWED: { status: 409, message: 'This order cannot be rated.' },
  ALREADY_RATED: { status: 409, message: 'You have already rated this order.' },

  // Security Center (Phase 16)
  IP_BLOCKED: {
    status: 403,
    message:
      'Access from your network has been temporarily restricted. Please try again later or contact AfriCart support.',
  },

  // Attack shield
  REQUEST_REJECTED: { status: 400, message: 'This request was refused.' },
  SERVER_BUSY: { status: 503, message: 'AfriCart is very busy right now. Please try again in a few seconds.' },
  SIGNUPS_PAUSED: {
    status: 503,
    message: 'New registrations are paused for a short while. Please try again later; existing accounts work as usual.',
  },

  // Infrastructure
  DATABASE_UNAVAILABLE: { status: 503, message: 'The service is temporarily unavailable.' },
  SERVICE_UNAVAILABLE: { status: 503, message: 'The service is temporarily unavailable.' },
});

module.exports = ErrorCodes;
