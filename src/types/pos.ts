export interface Product {
  moneySchemaVersion?: 2;
  id: string;
  name: string;
  categoryId: string;
  categoryName: string;
  pricePaisa: number;
  originalPricePaisa?: number | null;
  costPricePaisa: number;
  stockQuantity: number;
  minStockThreshold: number;
  image: string;
  description: string;
  isAvailable: boolean;
  isDeal: boolean;
  variations: VariationGroup[];
  bundledProducts: BundledProduct[];
  createdAt: string;
  updatedAt: string;
}

export interface VariationGroup {
  id: string;
  name: string;
  required: boolean;
  multiSelect: boolean;
  options: VariationOption[];
}

export interface VariationOption {
  id: string;
  name: string;
  priceDeltaPaisa: number;
  costDeltaPaisa: number;
}

export interface BundledProduct {
  productId?: string;
  productName: string;
  quantity: number;
  unitPricePaisa?: number;
  rawCostPaisa?: number;
}

export type DealBundleItem = BundledProduct;

export interface Category {
  id: string;
  name: string;
  icon: string;
  itemCount: number;
  order: number;
}

export interface CartItem {
  cartItemId: string;
  product: Product;
  quantity: number;
  selectedVariations: SelectedVariationItem[];
  unitPricePaisa: number;
  unitCostPaisa: number;
  totalPricePaisa: number;
  totalCostPaisa: number;
  notes?: string;
}

export interface SelectedVariationItem {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  priceDeltaPaisa: number;
  costDeltaPaisa: number;
}

export type UserRole = 'admin' | 'cashier' | 'manager';

export interface Order {
  databaseGeneration?: string;
  moneySchemaVersion?: 2;
  pricingFingerprint?: string | null;
  netRevenuePaisa?: number;
  marginBp?: number;
  taxBp?: number;
  taxInclusive?: boolean;
  profitIncomplete?: boolean;
  legacyDerived?: boolean;
  id: string;
  idempotencyKey?: string;
  persistenceState?: 'saved' | 'pending' | 'rejected' | 'draft';
  rejectionReason?: string;
  recoveryBlockedReason?: string;
  cashTenderedPaisa?: number;
  changeDuePaisa?: number;
  orderNumber: string;
  businessDate?: string | null;
  tokenNumber: number;
  customerName?: string;
  tableName?: string;
  status: 'pending' | 'completed' | 'in_kitchen' | 'ready' | 'served' | 'cancelled' | 'partially_refunded' | 'refunded';
  orderType: 'take_away' | 'dine_in';
  items: OrderItem[];
  subtotalPaisa: number;
  taxPaisa: number;
  discountPaisa: number;
  totalPaisa: number;
  totalCostPaisa: number;
  profitPaisa: number;
  profitMarginPercent: number;
  refundedPaisa?: number;
  refundCount?: number;
  refunds?: OrderRefund[];
  paymentMethod: PaymentMethod;
  cashierId: string;
  cashierName: string;
  cashierRole: UserRole;
  recordedById?: string | null;
  recordedByName?: string | null;
  recordedByRole?: UserRole | null;
  createdAt: string;
  synced: boolean;
  offlineQueueId?: string;
  tableId?: string;
  guestCount?: number;
}

export type RefundReasonCode =
  | 'wrong_item'
  | 'food_quality'
  | 'customer_changed_mind'
  | 'kitchen_delay'
  | 'cashier_mistake'
  | 'other'
  /** Same-day fix of a wrongly punched order. Only the correction endpoint records it. */
  | 'order_correction';

export type StockDisposition = 'restock' | 'waste';

export type RefundPayoutMethod = 'cash' | 'card' | 'scan' | 'online';

export interface OrderRefundItem {
  id: string;
  refundId: string;
  orderItemId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPricePaisa: number;
  unitCostPaisa?: number;
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
  netRevenuePaisa: number;
  costPaisa?: number;
  stockDisposition: StockDisposition;
}

export interface OrderRefund {
  id: string;
  orderId: string;
  refundNumber: string;
  idempotencyKey: string;
  type: 'full' | 'partial';
  reasonCode: RefundReasonCode;
  reasonNote?: string | null;
  payoutMethod: RefundPayoutMethod;
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
  netRevenuePaisa: number;
  restockedCostPaisa?: number;
  wastedCostPaisa?: number;
  requestedById: string;
  requestedByName: string;
  approvedById: string;
  approvedByName: string;
  approvedByRole: UserRole;
  createdAt: string;
  businessDate?: string | null;
  items: OrderRefundItem[];
}

export interface OrderItem {
  netRevenuePaisa?: number;
  lineDiscountPaisa?: number;
  categoryId?: string;
  id: string;
  productId: string;
  productName: string;
  categoryName: string;
  unitPricePaisa: number;
  unitCostPaisa: number;
  quantity: number;
  totalPricePaisa: number;
  totalCostPaisa: number;
  refundedQuantity?: number;
  refundedPaisa?: number;
  selectedVariations: SelectedVariationItem[];
  notes?: string;
  bundledProducts?: BundledProduct[];
}

/** One entry in the staff account change history (admin only). */
export type StaffAction =
  | 'created' | 'renamed' | 'role_changed' | 'suspended' | 'reactivated'
  | 'password_changed' | 'pin_changed' | 'reset_by_cli';

export interface StaffEvent {
  id: string;
  createdAt: string;
  actorId: string | null;
  actorUsername: string;
  targetId: string;
  targetUsername: string;
  action: StaffAction;
  detail: string;
}

/** The only account fields exposed before authentication. */
export type LoginStaff = Pick<User, 'id' | 'name' | 'username' | 'avatar'>;

export interface User {
  id: string;
  name: string;
  username: string;
  email: string;
  password?: string;
  pin?: string;
  /** The role this session acts as. A PIN (till) session is always 'cashier'. */
  role: UserRole;
  /** The account's assigned role, present on signed-in session users. */
  accountRole?: UserRole;
  /** How the current session signed in. 'pin' sessions are limited to the till. */
  authMethod?: 'pin' | 'password';
  avatar: string;
  active: boolean;
  branch: string;
  securityQuestion?: string;
  securityAnswer?: string;
}

export type PaymentMethod = 'cash' | 'card' | 'online' | 'mixed' | 'scan';

export interface PrinterSettings {
  timeZone?: string;
  dayCutoffHour?: number;
  moneySchemaVersion?: 2;
  taxInclusive?: boolean;
  storeName: string;
  tagline: string;
  address: string;
  whatsApp: string;
  /** Customer-slip lines. Unset uses the default text; an empty string hides the line. */
  receiptHeading?: string;
  receiptThankYou?: string;
  receiptContact?: string;
  taxBp: number;
  paperWidth: '80mm' | '58mm';
  autoPrintDualSlips: boolean;
  customerDisplayGreeting: string;
  // Professional Additions
  voidOrderPermission?: 'admin' | 'manager' | 'cashier';
  enableShiftTracking?: boolean;
  globalLowStockThreshold?: number;
  kitchenPrinterEnabled?: boolean;
  printerName?: string;
  printCustomerSlip?: boolean;
  printKitchenSlip?: boolean;
  restaurantName?: string;
  subtitle?: string;
  branchName?: string;
  phone?: string;
  taxId?: string;
  taxRegistrationNumber?: string;
  headerMessage?: string;
  footerMessage?: string;
  enableCustomerDisplay?: boolean;
  dualScreenCustomerDisplay?: boolean;
  customerWelcomeText?: string;
  autoPrintReceipt?: boolean;
  autoPrintKitchenOrder?: boolean;
  cashierUsername?: string;
  cashierPin?: string;
}

export interface InventoryLog {
  id: string;
  productId: string;
  productName: string;
  previousStock: number;
  changeAmount: number;
  newStock: number;
  type: 'sale' | 'restock' | 'adjustment' | 'waste';
  reason: string;
  userId: string;
  userName: string;
  timestamp: string;
}

export interface TableItem {
  id: string;
  tableNumber?: string;
  number?: number | string;
  capacity: number;
  status: 'available' | 'occupied' | 'cleaning' | 'reserved';
  currentOrderId?: string;
  currentOrderNumber?: string;
  guestCount?: number;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  totalOrders: number;
  totalSpentPaisa: number;
  lastVisit: string;
}
