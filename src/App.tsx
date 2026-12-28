import { computeTotals } from './shared/money';
import { formatPKR } from './utils/formatCurrency';
import { useState, useEffect, useRef, useCallback } from 'react';
import { Sidebar, NavTab } from './components/Sidebar';
import { Header } from './components/Header';
import { OrderLineView } from './components/OrderLineView';
import { ReceiptsView } from './components/ReceiptsView';
import { Check } from 'lucide-react';
import { ConfirmDialog } from './components/ui/Dialog';
import { Button } from './components/ui/Button';
import { CartDrawer } from './components/CartDrawer';
import { ManageDishesView } from './components/ManageDishesView';
import { DashboardView } from './components/DashboardView';
import { ProfitLossView } from './components/ProfitLossView';
import { SettingsView } from './components/SettingsView';
import { StaffManagementView } from './components/StaffManagementView';
import { VariationModal } from './components/VariationModal';
import { ThermalReceiptModal } from './components/ThermalReceiptModal';
import { CorrectOrderModal } from './components/CorrectOrderModal';
import { RefundModal } from './components/RefundModal';
import { LoginScreen } from './components/LoginScreen';
import { CustomerDisplayWindow } from './components/CustomerDisplayWindow';
import { PosApi, SaleResult, mergeRecoveryState } from './services/api';
import { PendingOutbox } from './services/pendingOutbox';
import { ReceiptsApi, ReceiptOfflineError } from './services/receiptsApi';
import { PosStorage } from './services/storage';
import { checkoutCart, checkoutData } from './services/clientPrivacy';
import { captureSession, SESSION_ENDED, endSession, flushSessionRevocations } from './services/session';
import { DEFAULT_UNCATEGORIZED_CATEGORY, normalizeProduct } from './utils/normalizeProduct';
import type { ReceiptCopy } from './utils/receiptText';
import {
  Product,
  Category,
  Order,
  User,
  LoginStaff,
  CartItem,
  PrinterSettings,
  PaymentMethod,
  SelectedVariationItem,
} from './types/pos';
import { alertClasses, noticeClasses } from './components/ui/Alert';

export default function App() {
  // Check if this window was opened as Customer Display for Dual-Screen POS hardware
  const isCustomerDisplay =
    typeof window !== 'undefined' &&
    (window.location.pathname.includes('customer-display') ||
      window.location.search.includes('customer-display'));

  if (isCustomerDisplay) {
    return <CustomerDisplayWindow />;
  }

  // Authentication & Role Session Gateway
  // App opens directly to Login Screen unless already actively logged in
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [sessionChecking, setSessionChecking] = useState(() => Boolean(PosStorage.getToken()));
  const [sessionNotice, setSessionNotice] = useState('');
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(null);
  const sessionGeneration = useRef(0);
  const verifiedToken = useRef<string | null>(null);
  const verifySession = useRef<() => Promise<void>>(async () => { });

  const [allUsers, setAllUsers] = useState<User[]>(() => PosStorage.getUsers());
  const [loginStaff, setLoginStaff] = useState<LoginStaff[]>([]);

  // Navigation State
  const [activeTab, setActiveTab] = useState<NavTab>('order_line');
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [reportRetry, setReportRetry] = useState(0);
  const [reportReadyKey, setReportReadyKey] = useState('');
  const catalogRefreshPending = useRef(false);
  const catalogReadyRef = useRef(false);
  const [catalogReady, setCatalogReady] = useState(false);
  const catalogRefreshRequest = useRef(0);
  const syncOwner = useRef<symbol | null>(null);

  // Core Data Store
  const [categories, setCategories] = useState<Category[]>(() => PosStorage.getCategories());
  const [products, setProducts] = useState<Product[]>(() => PosStorage.getProducts().map(normalizeProduct));
  const [orders, setOrders] = useState<Order[]>(() => PosStorage.getOrders());
  const [printerSettings, setPrinterSettings] = useState<PrinterSettings>(() => PosStorage.getPrinterSettings());

  // Connectivity & Sync
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [pendingOfflineCount, setPendingOfflineCount] = useState(0);
  const [recoveryError, setRecoveryError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Takeaway Cart & Active Checkout
  const [initialDraft] = useState(() => PosStorage.getDraft());
  const [cart, setCart] = useState<CartItem[]>(initialDraft?.cart || []);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(initialDraft?.paymentMethod || 'cash');
  const checkoutAttempt = useRef<Order | undefined>(initialDraft?.attempt);
  const [initialBasket] = useState(() => JSON.stringify(initialDraft?.cart || []));
  const attemptCart = useRef(initialBasket);
  const checkoutRecoveryPending = useRef(Boolean(initialDraft?.attempt));
  const orderInFlight = useRef(checkoutRecoveryPending.current);
  const [saleFeedback, setSaleFeedback] = useState<SaleResult | null>(() => {
    const attempt = initialDraft?.attempt;
    return attempt?.persistenceState === 'rejected' ? { success: false, state: 'rejected', order: attempt, error: attempt.rejectionReason } : null;
  });
  // The confirmation is a passing notice; pending and rejected sales stay until they are dealt with.
  useEffect(() => {
    if (saleFeedback?.state !== 'saved') return;
    const timer = setTimeout(() => setSaleFeedback(previous => previous === saleFeedback ? null : previous), 6000);
    return () => clearTimeout(timer);
  }, [saleFeedback]);
  const [isProcessingOrder, setIsProcessingOrder] = useState<boolean>(checkoutRecoveryPending.current);

  // Modals & Drawers
  const [cartError, setCartError] = useState('');
  const [removedLine, setRemovedLine] = useState<{ item: CartItem; index: number } | null>(null);
  useEffect(() => {
    if (!removedLine) return;
    const timer = setTimeout(() => setRemovedLine(null), 8000);
    return () => clearTimeout(timer);
  }, [removedLine]);
  const [editingCartItem, setEditingCartItem] = useState<CartItem | undefined>();
  const [variationModalProduct, setVariationModalProduct] = useState<Product | null>(null);
  const [customerConfirmation, setCustomerConfirmation] = useState<Order | null>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('pos_customer_confirmation') || 'null');
      return stored?.id && ['saved', 'pending', 'rejected'].includes(stored.persistenceState) ? stored : null;
    } catch { return null; }
  });
  const [receiptPreview, setReceiptPreview] = useState<{ order: Order; refundId?: string; copy?: ReceiptCopy } | null>(null);
  const lastReceiptRequest = useRef<AbortController | null>(null);
  const [openingLastReceipt, setOpeningLastReceipt] = useState(false);
  const [refundTargetOrder, setRefundTargetOrder] = useState<Order | null>(null);
  const [correctionTargetOrder, setCorrectionTargetOrder] = useState<Order | null>(null);
  const openReceipt = (order: Order, options?: { refundId?: string; copy?: ReceiptCopy }) => {
    lastReceiptRequest.current?.abort();
    setReceiptPreview({ order, ...options });
  };
  const closeReceipt = useCallback(() => setReceiptPreview(null), []);
  const updateSavedReceipt = (order: Order) => {
    setOrders(previous => previous.some(entry => entry.id === order.id)
      ? previous.map(entry => entry.id === order.id ? order : entry)
      : [...previous, order]);
  };
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);
  const [isMobileCartOpen, setIsMobileCartOpen] = useState<boolean>(false);
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const customerDisplayChannel = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    return () => lastReceiptRequest.current?.abort();
  }, [activeTab, cart.length, variationModalProduct, isLogoutConfirmOpen]);

  const openLastReceipt = async (cached: Order) => {
    if (lastReceiptRequest.current) return;
    const request = new AbortController();
    const owner = captureSession();
    lastReceiptRequest.current = request;
    setOpeningLastReceipt(true);
    setCartError('');
    try {
      const order = await ReceiptsApi.get(cached.id, request.signal);
      if (!request.signal.aborted && owner.isCurrent()) {
        updateSavedReceipt(order);
        openReceipt(order, { copy: 'reprint' });
      }
    } catch (error) {
      if (request.signal.aborted || !owner.isCurrent() || (error as Error).name === 'AbortError') return;
      if (error instanceof ReceiptOfflineError) openReceipt(cached, { copy: 'offline' });
      else setCartError((error as Error).message || 'Could not open the last receipt. Try again.');
    } finally {
      if (lastReceiptRequest.current === request) {
        lastReceiptRequest.current = null;
        setOpeningLastReceipt(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    let checkNumber = 0;
    const lock = (message: string) => {
      sessionGeneration.current++;
      verifiedToken.current = null;
      setCurrentUser(null);
      setSessionExpiresAt(null);
      setSessionChecking(false);
      setSessionNotice(message);
      setActiveTab('order_line');
      setAllUsers([]);
      setCatalogReady(false); catalogReadyRef.current = false;
      setProducts(previous => checkoutData(previous).map(normalizeProduct));
      setOrders([]);
      setSaleFeedback(null);
      setRemovedLine(null);
      if (checkoutAttempt.current) checkoutAttempt.current = checkoutData(checkoutAttempt.current);
      setCart(previous => {
        const safe = checkoutCart({ cart: previous }).cart;
        attemptCart.current = JSON.stringify(safe);
        return safe;
      });
      lastReceiptRequest.current?.abort();
      lastReceiptRequest.current = null;
      setOpeningLastReceipt(false);
      setReceiptPreview(null);
      setRefundTargetOrder(null);
      setCorrectionTargetOrder(null);
      setVariationModalProduct(null);
      setEditingCartItem(undefined);
      setCustomerConfirmation(null);
      setIsLogoutConfirmOpen(false);
      setIsMobileSidebarOpen(false);
      setIsMobileCartOpen(false);
      // The basket and its recovery identity survive an expired/switched session.
      checkoutRecoveryPending.current = Boolean(checkoutAttempt.current);
    };
    const validate = async () => {
      const number = ++checkNumber;
      void flushSessionRevocations();
      const token = PosStorage.getToken();
      if (!token) { if (active) setSessionChecking(false); return; }
      try {
        const session = await PosApi.getSession();
        if (!active || number !== checkNumber || PosStorage.getToken() !== token) return;
        verifiedToken.current = token;
        setCurrentUser(session.user);
        setSessionExpiresAt(session.expiresAt);
        setSessionNotice('');
      } catch {
        if (active && number === checkNumber && PosStorage.getToken() === token) {
          setSessionNotice('Cannot check your session. Start the POS server and retry.');
        }
      } finally { if (active && number === checkNumber) setSessionChecking(false); }
    };
    verifySession.current = validate;
    const ended = (event: Event) => { checkNumber++; lock((event as CustomEvent<string>).detail || 'Please sign in again.'); };
    const changed = (event: StorageEvent) => {
      if (event.key !== null && event.key !== 'tasty_pos_auth_token') return;
      checkNumber++;
      lock('The session changed in another window. Draft and pending sales are retained.');
      if (PosStorage.getToken()) { setSessionChecking(true); void validate(); }
    };
    const visible = () => { if (document.visibilityState === 'visible') void validate(); };
    window.addEventListener(SESSION_ENDED, ended);
    window.addEventListener('storage', changed);
    window.addEventListener('online', validate);
    window.addEventListener('focus', validate);
    document.addEventListener('visibilitychange', visible);
    void validate();
    const timer = window.setInterval(validate, 30000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener(SESSION_ENDED, ended);
      window.removeEventListener('storage', changed);
      window.removeEventListener('online', validate);
      window.removeEventListener('focus', validate);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  useEffect(() => {
    if (!sessionExpiresAt) return;
    const token = PosStorage.getToken();
    const timer = window.setTimeout(() => endSession(token, 'Your session expired. Please sign in again. Draft and pending sales are retained.'),
      Math.max(0, sessionExpiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [sessionExpiresAt]);

  useEffect(() => {
    if (activeTab === 'staff' && currentUser?.role === 'admin') void refreshStaff();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, currentUser?.id]);

  const reconcileCheckoutDraft = (recoveredOrders: Order[]) => {
    if (!checkoutRecoveryPending.current) return;
    const attempt = checkoutAttempt.current;
    const recovered = attempt && recoveredOrders.find(order =>
      (order.idempotencyKey || order.id) === (attempt.idempotencyKey || attempt.id));
    if (recovered?.persistenceState === 'saved' || recovered?.persistenceState === 'pending') {
      // This basket already belongs to a submitted sale. Do not restore it as a new editable cart.
      checkoutAttempt.current = undefined;
      attemptCart.current = '[]';
      PosStorage.clearDraft();
      setCart([]);
      setPaymentMethod('cash');
      setCustomerConfirmation(recovered);
      setSaleFeedback({ success: recovered.persistenceState === 'saved', state: recovered.persistenceState, order: recovered });
    } else if (recovered?.persistenceState === 'rejected') {
      checkoutAttempt.current = recovered;
      setSaleFeedback({ success: false, state: 'rejected', order: recovered, error: recovered.rejectionReason });
    }
    checkoutRecoveryPending.current = false;
    orderInFlight.current = false;
    setIsProcessingOrder(false);
  };

  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    customerDisplayChannel.current = new BroadcastChannel('pos_customer_display');
    return () => {
      customerDisplayChannel.current?.close();
      customerDisplayChannel.current = null;
    };
  }, []);

  // Sync state with Customer Display on Secondary Screen
  useEffect(() => {
    const visibleCart = currentUser ? cart : [];
    const totals = computeTotals(visibleCart, printerSettings);
    const { subtotalPaisa, taxPaisa, totalPaisa } = totals;

    const displayPayload = {
      settings: printerSettings,
      cart: checkoutData(visibleCart),
      orderNumber: 'New order',
      tokenNumber: 0,
      subtotalPaisa,
      taxPaisa,
      totalPaisa,
      lastPlacedOrder: currentUser && customerConfirmation
        ? {
          orderNumber: customerConfirmation.orderNumber,
          tokenNumber: customerConfirmation.tokenNumber,
          totalPaisa: customerConfirmation.totalPaisa,
          persistenceState: customerConfirmation.persistenceState,
        }
        : null,
    };

    try {
      const serializedPayload = JSON.stringify(displayPayload);
      localStorage.setItem('pos_customer_display_state', serializedPayload);
    } catch { /* Broadcast remains available when browser storage is blocked. */ }
    try { customerDisplayChannel.current?.postMessage(displayPayload); } catch { /* Storage is the fallback channel. */ }
  }, [cart, customerConfirmation, printerSettings, currentUser?.id]);

  useEffect(() => { if (cart.length > 0) setCustomerConfirmation(null); }, [cart]);

  useEffect(() => {
    try {
      if (customerConfirmation) localStorage.setItem('pos_customer_confirmation', JSON.stringify(checkoutData(customerConfirmation)));
      else localStorage.removeItem('pos_customer_confirmation');
    } catch { /* Confirmation remains available in this window. */ }
  }, [customerConfirmation]);

  // Draft recovery is separate from the durable sale outbox.
  useEffect(() => {
    if (attemptCart.current !== JSON.stringify(cart)) {
      checkoutAttempt.current = undefined;
      setSaleFeedback(previous => previous?.state === 'rejected' ? null : previous);
    }
    try { PosStorage.setDraft({ cart, paymentMethod, attempt: checkoutAttempt.current }); }
    catch { setRecoveryError('Draft could not be stored. Keep this window open and review storage.'); }
  }, [cart, paymentMethod]);

  useEffect(() => {
    let active = true;
    let countRequest = 0;
    const generation = sessionGeneration.current;
    const owner = captureSession();
    const ownsRequest = () => active && generation === sessionGeneration.current && owner.isCurrent();
    const updateCount = async () => {
      const request = ++countRequest;
      try {
        const count = (await PendingOutbox.list()).length;
        if (active && request === countRequest) setPendingOfflineCount(count);
      } catch { if (active && request === countRequest) setRecoveryError('Recovery storage is unavailable. Existing pending sales are retained.'); }
    };
    const sync = () => { if (!orderInFlight.current) void handleManualSync(); };
    const onStorage = (event: StorageEvent) => { if (event.key === 'pos-outbox-update') void updateCount(); };
    window.addEventListener('online', sync);
    window.addEventListener('pos-outbox-changed', updateCount);
    window.addEventListener('storage', onStorage);
    void updateCount();
    if (!currentUser) {
      PosApi.fetchLoginStaff().then(staff => { if (active) setLoginStaff(staff); })
        .catch(() => { if (active) setIsOnline(false); });
    } else PosApi.fetchInitialData(ownsRequest).then(data => {
      if (!ownsRequest()) return;
      reconcileCheckoutDraft(data.orders);
      setCategories(data.categories);
      setProducts(data.products.map(normalizeProduct));
      setOrders(data.orders);
      setAllUsers(data.users);
      setPrinterSettings(previous => JSON.stringify(previous) === JSON.stringify(data.printerSettings) ? previous : data.printerSettings);
      setIsOnline(data.isOnline);
      if (data.isOnline) { catalogReadyRef.current = true; setCatalogReady(true); }
      sync();
    }).catch(() => { if (ownsRequest()) setRecoveryError('Could not load recovery data. Keep this window open and retry sync.'); });
    // Local server recovery does not depend on browser internet connectivity events.
    const timer = window.setInterval(sync, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('online', sync);
      window.removeEventListener('pos-outbox-changed', updateCount);
      window.removeEventListener('storage', onStorage);
    };
  }, [currentUser?.id]);

  useEffect(() => {
    if (!currentUser || !['dashboard', 'profit_loss'].includes(activeTab)) return;
    let active = true;
    const generation = sessionGeneration.current;
    const key = `${currentUser.id}:${activeTab}:${generation}`;
    const owner = captureSession();
    setReportLoading(true); setReportError('');
    PosApi.fetchInitialData(() => active && generation === sessionGeneration.current && owner.isCurrent()).then(data => {
      if (!active || generation !== sessionGeneration.current || !owner.isCurrent()) return;
      if (!data.isOnline) throw new Error('Reports need the local POS server to confirm complete sales. Reconnect and retry.');
      setOrders(data.orders);
      setPrinterSettings(previous => JSON.stringify(previous) === JSON.stringify(data.printerSettings) ? previous : data.printerSettings);
      setReportReadyKey(key);
    }).catch(error => { if (active && generation === sessionGeneration.current && owner.isCurrent()) setReportError((error as Error).message || 'Could not load complete report data. Retry.'); })
      .finally(() => { if (active && generation === sessionGeneration.current && owner.isCurrent()) setReportLoading(false); });
    return () => { active = false; };
  }, [activeTab, currentUser?.id, reportRetry]);

  const refreshCatalog = async (generation: number) => {
    const request = ++catalogRefreshRequest.current;
    const owner = captureSession();
    const ownsRequest = () => owner.isCurrent() && generation === sessionGeneration.current && request === catalogRefreshRequest.current && !orderInFlight.current;
    const data = await PosApi.fetchCatalog(ownsRequest);
    if (!ownsRequest()) return;
    setProducts(data.products.map(normalizeProduct)); setCategories(data.categories); setPrinterSettings(previous => JSON.stringify(previous) === JSON.stringify(data.printerSettings) ? previous : data.printerSettings);
    catalogRefreshPending.current = false;
  };

  const handleManualSync = async () => {
    if (!currentUser || !verifiedToken.current || PosStorage.getToken() !== verifiedToken.current) { void flushSessionRevocations(); return; }
    if (syncOwner.current || orderInFlight.current && !checkoutRecoveryPending.current) return;
    const sync = Symbol(); syncOwner.current = sync;
    const generation = sessionGeneration.current;
    const owner = captureSession();
    try {
      if (checkoutRecoveryPending.current || !catalogReadyRef.current) {
        const data = await PosApi.fetchInitialData(() => generation === sessionGeneration.current && owner.isCurrent());
        if (generation !== sessionGeneration.current || !owner.isCurrent()) return;
        reconcileCheckoutDraft(data.orders);
        if (data.isOnline) {
          setProducts(data.products.map(normalizeProduct)); setCategories(data.categories);
          setAllUsers(data.users); setPrinterSettings(previous => JSON.stringify(previous) === JSON.stringify(data.printerSettings) ? previous : data.printerSettings); catalogReadyRef.current = true; setCatalogReady(true);
        }
      }
      const res = await PosApi.syncOfflineQueue();
      if (generation !== sessionGeneration.current || !owner.isCurrent()) return;
      const recoveredOrders = await PosApi.loadRecoveryOrders();
      if (generation !== sessionGeneration.current || !owner.isCurrent()) return;
      // This sync may have started before checkout became uncertain. Reconcile a
      // known result before clearing its warning, even if the flag changed mid-sync.
      const attempt = checkoutAttempt.current;
      if (checkoutRecoveryPending.current && attempt && recoveredOrders.some(order =>
        (order.idempotencyKey || order.id) === (attempt.idempotencyKey || attempt.id))) {
        reconcileCheckoutDraft(recoveredOrders);
      }
      setPendingOfflineCount(recoveredOrders.filter(order => order.persistenceState === 'pending' || !order.persistenceState).length);
      setIsOnline(res.reachable);
      setOrders(previous => mergeRecoveryState(previous, recoveredOrders));
      if (res.syncedCount > 0 || res.rejectedCount > 0) {
        catalogRefreshPending.current = true;
        setCustomerConfirmation(previous => previous ? recoveredOrders.find(order => order.id === previous.id) || previous : null);
        setReceiptPreview(previous => {
          if (previous?.order.persistenceState !== 'pending') return previous;
          const recovered = recoveredOrders.find(order => order.id === previous.order.id);
          if (recovered?.persistenceState === 'rejected') return null;
          return recovered ? { ...previous, order: recovered } : previous;
        });
        setSaleFeedback(previous => {
          if (previous?.state !== 'pending') return previous;
          const recovered = recoveredOrders.find(order => order.id === previous.order.id);
          if (recovered?.persistenceState === 'saved') return { success: true, state: 'saved', order: recovered };
          if (recovered?.persistenceState === 'rejected') return { success: false, state: 'rejected', order: recovered, error: recovered.rejectionReason };
          return previous;
        });
      }
      if (res.reachable && !orderInFlight.current) await refreshCatalog(generation);
      if (generation !== sessionGeneration.current || !owner.isCurrent()) return;
      if (!checkoutRecoveryPending.current) setRecoveryError('');
    } catch (error) { if (generation === sessionGeneration.current && owner.isCurrent() && (error as Error)?.name !== 'SupersededRequestError') setRecoveryError('Sync could not finish. Pending sales are retained; retry sync.'); }
    finally { if (syncOwner.current === sync) syncOwner.current = null; }
  };

  // Login handler
  const handleLoginSuccess = (user: User, expiresAt?: number) => {
    sessionGeneration.current++;
    verifiedToken.current = PosStorage.getToken();
    setOrders(PosStorage.getOrders());
    setCurrentUser(user);
    setSessionExpiresAt(expiresAt ?? null);
    setSessionNotice('');
    PosStorage.setSession(user);
    void verifySession.current();
    if (user.role === 'cashier') {
      setActiveTab('order_line'); // Cashiers always start on the Order Line
    }
  };

  // Logout / Lock Terminal handlers
  const handleLogout = () => {
    setIsLogoutConfirmOpen(true);
    setIsMobileSidebarOpen(false);
  };

  const confirmLogout = () => {
    setIsLogoutConfirmOpen(false);
    void PosApi.logout();
    setSaleFeedback(null);
    setIsMobileSidebarOpen(false);
    setIsMobileCartOpen(false);
  };

  const canAddQuantity = (product: Product, quantity: number, exceptLine?: string) => {
    const current = products.find(p => p.id === product.id) || product;
    const alreadyOrdered = cart.filter(item => item.product.id === product.id && item.cartItemId !== exceptLine).reduce((sum, item) => sum + item.quantity, 0);
    if (!current.isAvailable || alreadyOrdered + quantity > current.stockQuantity) {
      setCartError(!current.isAvailable ? `${current.name} is unavailable.` : `Insufficient stock for ${current.name}. Available: ${current.stockQuantity}.`);
      return false;
    }
    setCartError('');
    return true;
  };

  // Cart operations
  const handleQuickAddToCart = (product: Product) => {
    if (orderInFlight.current || !canAddQuantity(product, 1)) return;
    const unitPricePaisa = product.pricePaisa;
    const unitCostPaisa = product.costPricePaisa || 0;
    setCart(prev => {
      const existingIdx = prev.findIndex(
        item => item.product.id === product.id && item.selectedVariations.length === 0 && !item.notes?.trim()
      );

      if (existingIdx !== -1) {
        const updated = [...prev];
        const existing = updated[existingIdx];
        const quantity = existing.quantity + 1;
        updated[existingIdx] = {
          ...existing,
          quantity,
          totalPricePaisa: quantity * unitPricePaisa,
          totalCostPaisa: quantity * unitCostPaisa,
        };
        return updated;
      }

      const newItem: CartItem = {
        cartItemId: `cart-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        product: normalizeProduct(product),
        quantity: 1,
        selectedVariations: [],
        unitPricePaisa,
        unitCostPaisa,
        totalPricePaisa: unitPricePaisa,
        totalCostPaisa: unitCostPaisa,
      };
      return [...prev, newItem];
    });
  };

  const handleQuickDecrementFromCart = (product: Product) => {
    if (orderInFlight.current) return;
    setCart(prev => {
      const existingIdx = prev.findIndex(
        item => item.product.id === product.id && item.selectedVariations.length === 0 && !item.notes?.trim()
      );
      if (existingIdx === -1) return prev;

      const updated = [...prev];
      const existing = updated[existingIdx];
      if (existing.quantity > 1) {
        const quantity = existing.quantity - 1;
        updated[existingIdx] = {
          ...existing,
          quantity,
          totalPricePaisa: quantity * existing.unitPricePaisa,
          totalCostPaisa: quantity * (existing.unitCostPaisa || 0),
        };
      } else {
        updated.splice(existingIdx, 1);
      }
      return updated;
    });
  };

  const handleAddVariationToCart = (
    product: Product,
    selectedVariations: SelectedVariationItem[],
    quantity: number,
    notes: string
  ) => {
    if (orderInFlight.current) return;
    if (!canAddQuantity(product, quantity, editingCartItem?.cartItemId)) return false;
    const deltaPrice = selectedVariations.reduce((sum, v) => sum + v.priceDeltaPaisa, 0);
    const deltaCost = selectedVariations.reduce((sum, v) => sum + (v.costDeltaPaisa || 0), 0);

    const unitPricePaisa = product.pricePaisa + deltaPrice;
    const unitCostPaisa = (product.costPricePaisa || 0) + deltaCost;

    const newItem: CartItem = {
      cartItemId: editingCartItem?.cartItemId || `cart-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      product,
      quantity,
      selectedVariations,
      notes: notes.trim(),
      unitPricePaisa,
      unitCostPaisa,
      totalPricePaisa: unitPricePaisa * quantity,
      totalCostPaisa: unitCostPaisa * quantity,
    };

    setCart(prev => editingCartItem ? prev.map(item => item.cartItemId === editingCartItem.cartItemId ? newItem : item) : [...prev, newItem]);
    setEditingCartItem(undefined);
    setVariationModalProduct(null);
  };

  const handleUpdateCartQuantity = (cartItemId: string, delta: number) => {
    if (orderInFlight.current) return;
    const line = cart.find(item => item.cartItemId === cartItemId);
    if (delta > 0 && line && !canAddQuantity(line.product, line.quantity + delta, cartItemId)) return;
    if (line && line.quantity + delta <= 0) { handleRemoveCartItem(cartItemId); return; }
    setCart(prev =>
      prev.map(item => {
        if (item.cartItemId !== cartItemId) return item;
        const quantity = item.quantity + delta;
        return {
          ...item,
          quantity,
          totalPricePaisa: quantity * item.unitPricePaisa,
          totalCostPaisa: quantity * (item.unitCostPaisa || 0),
        };
      })
    );
  };

  const handleRemoveCartItem = (cartItemId: string) => {
    if (orderInFlight.current) return;
    const index = cart.findIndex(item => item.cartItemId === cartItemId);
    if (index === -1) return;
    setRemovedLine({ item: cart[index], index });
    setCart(prev => prev.filter(item => item.cartItemId !== cartItemId));
  };

  const handleUndoRemove = () => {
    if (orderInFlight.current || !removedLine) return;
    const { item, index } = removedLine;
    // Stock may have changed, or the dish may have been added again, since the line was removed.
    if (!canAddQuantity(item.product, item.quantity)) return;
    setRemovedLine(null);
    const isPlain = (line: CartItem) => line.selectedVariations.length === 0 && !line.notes?.trim();
    setCart(prev => {
      const same = isPlain(item) ? prev.find(line => line.product.id === item.product.id && isPlain(line)) : undefined;
      if (!same) return [...prev.slice(0, index), item, ...prev.slice(index)];
      const quantity = same.quantity + item.quantity;
      return prev.map(line => line !== same ? line : {
        ...line,
        quantity,
        totalPricePaisa: quantity * line.unitPricePaisa,
        totalCostPaisa: quantity * (line.unitCostPaisa || 0),
      });
    });
  };

  const handleClearCart = () => {
    if (orderInFlight.current) return;
    checkoutAttempt.current = undefined;
    setSaleFeedback(null);
    setRemovedLine(null);
    setCart([]);
  };

  // Place Takeaway Order & Generate 2 Slips
  const handlePlaceOrder = async (cashTenderedPaisa: number, selectedPaymentMethod: PaymentMethod) => {
    if (cart.length === 0 || orderInFlight.current || !currentUser) return;
    if (PosStorage.getToken() !== verifiedToken.current) return;
    if (cart.some(item => !canAddQuantity(item.product, 0))) return;
    const generation = sessionGeneration.current;
    const checkoutToken = PosStorage.getToken();
    const sessionChanged = () => generation !== sessionGeneration.current || PosStorage.getToken() !== checkoutToken;

    const totals = computeTotals(cart, printerSettings);
    const { subtotalPaisa, taxPaisa, totalPaisa } = totals;
    if (selectedPaymentMethod === 'cash' && cashTenderedPaisa < totalPaisa) return;

    orderInFlight.current = true;
    setIsProcessingOrder(true);
    setRemovedLine(null);

    const { totalCostPaisa, profitPaisa } = totals;
    const profitMarginPercent = totals.marginBp / 100;

    const attemptId = checkoutAttempt.current?.id || crypto.randomUUID();

    let newOrder: Order = checkoutAttempt.current || {
      databaseGeneration: PosStorage.getDatabaseGeneration() || undefined,
      moneySchemaVersion: 2,
      netRevenuePaisa: totals.netRevenuePaisa,
      taxBp: printerSettings.taxBp, taxInclusive: printerSettings.taxInclusive,
      id: attemptId,
      idempotencyKey: crypto.randomUUID(),
      cashTenderedPaisa: selectedPaymentMethod === 'cash' ? cashTenderedPaisa : undefined,
      changeDuePaisa: selectedPaymentMethod === 'cash' ? cashTenderedPaisa - totalPaisa : 0,
      orderNumber: `PENDING-${attemptId}`,
      tokenNumber: 0,
      customerName: 'Takeaway Customer',
      status: 'completed',
      orderType: 'take_away',
      items: cart.map(it => ({
        id: `item-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
        productId: it.product.id,
        productName: it.product.name,
        categoryName: it.product.categoryName,
        unitPricePaisa: it.unitPricePaisa,
        unitCostPaisa: it.unitCostPaisa,
        quantity: it.quantity,
        totalPricePaisa: it.totalPricePaisa,
        totalCostPaisa: it.totalCostPaisa,
        selectedVariations: it.selectedVariations,
        notes: it.notes,
        bundledProducts: it.product.bundledProducts,
      })),
      subtotalPaisa,
      taxPaisa,
      discountPaisa: 0,
      totalPaisa,
      totalCostPaisa,
      profitPaisa,
      profitMarginPercent,
      paymentMethod: selectedPaymentMethod,
      cashierId: currentUser.id,
      cashierName: currentUser.name,
      cashierRole: currentUser.role,
      createdAt: new Date().toISOString(),
      synced: false,
    };

    newOrder = {
      ...newOrder, paymentMethod: selectedPaymentMethod,
      cashTenderedPaisa: selectedPaymentMethod === 'cash' ? cashTenderedPaisa : undefined,
      changeDuePaisa: selectedPaymentMethod === 'cash' ? cashTenderedPaisa - newOrder.totalPaisa : 0
    };
    checkoutAttempt.current = newOrder;
    attemptCart.current = JSON.stringify(cart);
    try {
      PosStorage.setDraft({ cart, paymentMethod: selectedPaymentMethod, attempt: newOrder });
      const pricing = await PosApi.quoteOrder(newOrder);
      if (sessionChanged()) return;
      if (pricing.error) {
        if (pricing.code === 'RECOVERY_OWNER_REQUIRED' || pricing.code === 'DATABASE_CHANGED') {
          const blocked = await PendingOutbox.block(newOrder, pricing.error);
          if (sessionChanged()) return;
          checkoutAttempt.current = blocked;
          checkoutRecoveryPending.current = true;
          setIsMobileCartOpen(false);
          PosStorage.setDraft({ cart, paymentMethod: selectedPaymentMethod, attempt: blocked });
          setSaleFeedback({ success: false, state: 'pending', order: blocked, error: pricing.error });
          setOrders(PosStorage.getOrders());
          setPendingOfflineCount((await PendingOutbox.list()).length);
          return;
        }
        const rejected = await PendingOutbox.reject(newOrder, pricing.error);
        if (sessionChanged()) return;
        checkoutAttempt.current = rejected;
        PosStorage.setDraft({ cart, paymentMethod: selectedPaymentMethod, attempt: rejected });
        setSaleFeedback({ success: false, state: 'rejected', order: rejected, error: pricing.error });
        return;
      }
      if (pricing.quote) {
        const quote = pricing.quote;
        const changed = quote.totalPaisa !== newOrder.totalPaisa ||
          quote.taxPaisa !== newOrder.taxPaisa || Boolean(quote.taxInclusive) !== Boolean(newOrder.taxInclusive) ||
          quote.items.some((item: any, index: number) => item.unitPricePaisa !== newOrder.items[index]?.unitPricePaisa) ||
          (newOrder.pricingFingerprint && quote.pricingFingerprint !== newOrder.pricingFingerprint);
        newOrder = { ...newOrder, ...quote };
        checkoutAttempt.current = newOrder;
        if (changed) {
          const reviewedCart = cart.map((entry, index) => ({
            ...entry,
            ...quote.items[index], cartItemId: entry.cartItemId,
            product: {
              ...entry.product, name: quote.items[index].productName,
              categoryName: quote.items[index].categoryName
            }
          }));
          attemptCart.current = JSON.stringify(reviewedCart);
          setCart(reviewedCart);
          setPrinterSettings(previous => ({ ...previous, taxBp: quote.taxBp, taxInclusive: quote.taxInclusive }));
          const reason = `Prices changed. Current total: ${formatPKR(quote.totalPaisa)}. Review the basket and cash tender, then complete the order.`;
          const rejected = await PendingOutbox.reject(newOrder, reason);
          if (sessionChanged()) return;
          checkoutAttempt.current = rejected;
          PosStorage.setDraft({ cart: reviewedCart, paymentMethod: selectedPaymentMethod, attempt: rejected });
          setSaleFeedback({ success: false, state: 'rejected', order: rejected, error: reason });
          return;
        }
      }
      PosStorage.setDraft({ cart, paymentMethod: selectedPaymentMethod, attempt: newOrder });
      const result = await PosApi.placeOrder(newOrder, isOnline);
      if (sessionChanged()) return;
      if (result.state === 'rejected') {
        setSaleFeedback(result);
        checkoutAttempt.current = result.order;
        PosStorage.setDraft({ cart, paymentMethod: selectedPaymentMethod, attempt: result.order });
        return;
      }
      const pendingCount = (await PendingOutbox.list()).length;
      if (sessionChanged()) return;
      setOrders(previous => mergeRecoveryState(previous, [...PosStorage.getOrders(), result.order]));
      setPendingOfflineCount(pendingCount);
      setSaleFeedback(result);
      checkoutAttempt.current = undefined;
      PosStorage.clearDraft();
      setCart([]);
      setPaymentMethod('cash');
      setIsMobileCartOpen(false);
      openReceipt(result.order);
      setCustomerConfirmation(result.order);
      if (result.state === 'saved') {
        catalogRefreshPending.current = true;
        void refreshCatalog(generation).catch(() => {
          if (!sessionChanged() && catalogRefreshPending.current) setRecoveryError('Sale saved. Menu and stock could not refresh; retry sync.');
        });
      }
    } catch {
      // A transport or storage exception may happen after submission. Resolve the same key before cart edits.
      checkoutRecoveryPending.current = true;
      setRecoveryError('Checkout could not finish. Keep this cart and retry sync before submitting another sale.');
    } finally {
      orderInFlight.current = checkoutRecoveryPending.current;
      setIsProcessingOrder(checkoutRecoveryPending.current);
    }
  };

  const discardRejectedOrders = async (targets: Order[]) => {
    if (!targets.length || orderInFlight.current) return;
    const keys = new Set(targets.map(o => o.idempotencyKey || o.id));
    const ids = new Set(targets.map(o => o.id));
    await Promise.all(Array.from(keys).map(key => PendingOutbox.remove(key)));
    setOrders(prev => prev.filter(o => !ids.has(o.id)));
    if (checkoutAttempt.current && ids.has(checkoutAttempt.current.id)) {
      checkoutAttempt.current = undefined;
      attemptCart.current = '';
      if (cart.length === 0) PosStorage.clearDraft();
      else PosStorage.setDraft({ cart, paymentMethod, attempt: undefined });
    }
    setSaleFeedback(prev => prev?.state === 'rejected' && ids.has(prev.order.id) ? null : prev);
  };

  const handleReviewRejected = (order: Order) => {
    if (cart.length || orderInFlight.current) return;
    const restored = order.items.map(item => ({
      cartItemId: item.id,
      product: normalizeProduct({
        ...(products.find(product => product.id === item.productId) || {}),
        id: item.productId, name: item.productName, categoryName: item.categoryName,
        pricePaisa: item.unitPricePaisa, costPricePaisa: item.unitCostPaisa, bundledProducts: item.bundledProducts
      }),
      quantity: item.quantity, selectedVariations: item.selectedVariations, notes: item.notes,
      unitPricePaisa: item.unitPricePaisa, unitCostPaisa: item.unitCostPaisa ?? products.find(p => p.id === item.productId)?.costPricePaisa ?? 0,
      totalPricePaisa: item.totalPricePaisa, totalCostPaisa: item.totalCostPaisa ?? 0,
    }));
    attemptCart.current = JSON.stringify(restored);
    checkoutAttempt.current = order;
    setRemovedLine(null);
    setCart(restored);
    setPaymentMethod(order.paymentMethod);
    setActiveTab('order_line');
    setSaleFeedback({ success: false, state: 'rejected', order, error: order.rejectionReason });
  };

  // Open Preview Modal for existing or current cart
  const handleOpenPrintCurrentCart = (sample = false) => {
    if ((!sample && cart.length === 0) || !currentUser) return;
    const sampleProduct = products[0];
    const printCart: CartItem[] = sample && sampleProduct ? [{ cartItemId: 'test-slip-item', product: { ...sampleProduct, name: 'Sample item - TEST ONLY', isDeal: false, bundledProducts: [] }, quantity: 1, selectedVariations: [], notes: 'Test slip. Do not prepare.', unitPricePaisa: 10000, unitCostPaisa: 0, totalPricePaisa: 10000, totalCostPaisa: 0 }] : sample ? [] : cart;
    const totals = computeTotals(printCart, printerSettings);
    const { subtotalPaisa, taxPaisa, totalPaisa } = totals;
    const { totalCostPaisa, profitPaisa } = totals;

    const tempOrder: Order = {
      moneySchemaVersion: 2, netRevenuePaisa: totals.netRevenuePaisa,
      id: sample ? 'test-slip' : 'preview-cart',
      persistenceState: 'draft',
      orderNumber: sample ? 'TEST SLIP - NOT A SALE' : 'DRAFT - NOT A SALE',
      tokenNumber: 0,
      customerName: currentUser?.name || 'Walk-in Customer',
      status: 'pending',
      orderType: 'take_away',
      items: printCart.map(it => ({
        id: it.cartItemId,
        productId: it.product.id,
        productName: it.product.name,
        categoryName: it.product.categoryName,
        unitPricePaisa: it.unitPricePaisa,
        unitCostPaisa: it.unitCostPaisa,
        quantity: it.quantity,
        totalPricePaisa: it.totalPricePaisa,
        totalCostPaisa: it.totalCostPaisa,
        selectedVariations: it.selectedVariations,
        notes: it.notes,
        bundledProducts: it.product.bundledProducts,
      })),
      subtotalPaisa,
      taxPaisa,
      discountPaisa: 0,
      totalPaisa,
      totalCostPaisa,
      profitPaisa,
      profitMarginPercent: totals.marginBp / 100,
      paymentMethod: 'cash',
      cashierId: currentUser.id,
      cashierName: currentUser.name,
      cashierRole: currentUser.role,
      createdAt: new Date().toISOString(),
      synced: true,
    };

    openReceipt(tempOrder);
  };

  // Admin CRUD Handlers
  const handleSaveProduct = async (productData: Partial<Product>) => {
    const owner = captureSession();
    if (productData.id) {
      const existing = products.find(p => p.id === productData.id);
      const merged = normalizeProduct({ ...(existing || {}), ...productData });
      const updated = await PosApi.updateProduct(merged, isOnline);
      owner.assertCurrent();
      const normalizedUpdated = normalizeProduct(updated);
      setProducts(prev => prev.map(product => product.id === normalizedUpdated.id ? normalizedUpdated : product));
    } else {
      const created = normalizeProduct(productData);
      const savedProduct = await PosApi.createProduct(created, isOnline);
      owner.assertCurrent();
      const normalizedSaved = normalizeProduct(savedProduct);
      setProducts(prev => [normalizedSaved, ...prev.filter(product => product.id !== created.id && product.id !== normalizedSaved.id)]);
    }
  };

  const handleDeleteProduct = async (productId: string) => {
    const owner = captureSession();
    await PosApi.deleteProduct(productId, isOnline);
    owner.assertCurrent();
    setProducts(prev => prev.filter(p => p.id !== productId));
  };

  const handleSaveCategory = async (name: string, icon: string) => {
    const owner = captureSession();
    const created = await PosApi.createCategory(name, icon, isOnline);
    owner.assertCurrent();
    setCategories(prev => [...prev, created]);
  };

  const handleUpdateCategory = async (category: Category) => {
    const owner = captureSession();
    const updated = await PosApi.updateCategory(category, isOnline);
    owner.assertCurrent();
    setCategories(prev => prev.map(c => (c.id === updated.id ? updated : c)));
    owner.assertCurrent();
    setProducts(prev => prev.map(product =>
      product.categoryId === updated.id ? { ...product, categoryName: updated.name } : product
    ));
  };

  const handleDeleteCategory = async (categoryId: string) => {
    const owner = captureSession();
    if (categoryId === DEFAULT_UNCATEGORIZED_CATEGORY.id) return;
    await PosApi.deleteCategory(categoryId, isOnline);
    owner.assertCurrent();
    setCategories(prev => prev.filter(category => category.id !== categoryId));
    owner.assertCurrent();
    setProducts(prev => prev.filter(product => product.categoryId !== categoryId));
  };

  const handleAdjustStock = async (
    productId: string,
    changeAmount: number,
    reason: string,
    type: 'restock' | 'adjustment' | 'waste'
  ) => {
    const owner = captureSession();
    if (!currentUser) return;
    const res = await PosApi.adjustStock(productId, changeAmount, reason, type, currentUser, isOnline);
    owner.assertCurrent();
    setProducts(prev => prev.map(p => (p.id === productId ? normalizeProduct(res.product) : p)));
  };

  const handleSaveSettings = async (newSettings: PrinterSettings) => {
    const owner = captureSession();
    await PosApi.saveMoneySettings(newSettings);
    owner.assertCurrent();
    setPrinterSettings(newSettings);
    PosStorage.setPrinterSettings(newSettings);
  };

  const refreshStaff = async () => {
    const owner = captureSession();
    try { const users = await PosApi.listUsers(); owner.assertCurrent(); setAllUsers(users); } catch { /* session may have expired; list reloads on next open */ }
  };

  const handleAddUser = async (input: Partial<User> & { password: string; pin: string }) => {
    const owner = captureSession();
    const created = await PosApi.createUser(input);
    owner.assertCurrent();
    setAllUsers(prev => [...prev, created]);
  };

  const handleToggleUserActive = async (userId: string, active: boolean) => {
    const owner = captureSession();
    const updated = await PosApi.updateUser(userId, { active });
    owner.assertCurrent();
    setAllUsers(prev => prev.map(u => (u.id === userId ? updated : u)));
  };

  const handleResetUserPin = async (userId: string, pin: string, password?: string, currentPassword?: string) => {
    const owner = captureSession();
    const updated = await PosApi.resetUserPin(userId, pin, password, currentPassword);
    owner.assertCurrent();
    setAllUsers(prev => prev.map(u => (u.id === userId ? updated : u)));
  };

  const pendingBadge = (pendingOfflineCount > 0 || recoveryError) ? (
    <div role="status" aria-label="Pending sales" className="flex items-center justify-between gap-3 border-b border-pos-divider bg-pos-warning-bg px-4 py-1.5 text-sm text-pos-warning-text shrink-0">
      <span>{pendingOfflineCount > 0
        ? `${pendingOfflineCount} ${pendingOfflineCount === 1 ? 'order' : 'orders'} waiting to sync`
        : 'Recovery needs attention'}</span>
      <Button variant="outline" size="compact" onClick={() => void handleManualSync()}>Retry sync</Button>
    </div>
  ) : null;

  // IF NOT LOGGED IN: DISPLAY AUTHENTICATION GATEWAY
  if (sessionChecking && !currentUser) {
    return <div role="status" className="min-h-screen flex items-center justify-center bg-pos-canvas text-sm text-pos-muted">Checking session…</div>;
  }
  if (!currentUser) {
    return (
      <>

        <LoginScreen
          notice={<>{sessionNotice && <div role="status" className="p-3 text-sm text-pos-text">{sessionNotice}
            {PosStorage.getToken() && <Button variant="link" size="inline" className="ml-3" onClick={() => { setSessionChecking(true); void verifySession.current(); }}>Retry session check</Button>}
          </div>}{pendingBadge}</>}
          onLoginSuccess={handleLoginSuccess}
          availableUsers={loginStaff}
          isOnline={isOnline}
        />
      </>
    );
  }

  const reportReady = reportReadyKey === `${currentUser.id}:${activeTab}:${sessionGeneration.current}`;
  const lastSavedOrder = orders.find(order => order.persistenceState === 'saved' &&
    (order.cashierId === currentUser.id || order.recordedById === currentUser.id));

  return (
    <div className="w-screen h-screen overflow-hidden bg-pos-chrome font-sans antialiased text-pos-text">
      <div className="flex h-full w-full overflow-hidden">
        {/* Sidebar: Role-gated */}
        <Sidebar
          activeTab={activeTab}
          onSelectTab={tab => {
            if (currentUser.role === 'cashier' && !['order_line', 'receipts', 'dashboard'].includes(tab)) {
              return;
            }
            if (tab !== activeTab && ['dashboard', 'profit_loss'].includes(tab)) setReportReadyKey('');
            setActiveTab(tab);
          }}
          userRole={currentUser.role}
          userName={currentUser.name}
          userAvatar={currentUser.avatar}
          isMobileOpen={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          onLogout={handleLogout}
        />

        {/* Main Container */}
        <div className="flex-1 flex flex-col overflow-hidden bg-pos-chrome">
          {/* Top Header - Clean, No Search Bar, No Bell, No Next Token */}
          <Header
            currentUser={currentUser}
            onOpenMobileSidebar={() => setIsMobileSidebarOpen(true)}
            onOpenMobileCart={() => { setActiveTab('order_line'); setIsMobileCartOpen(true); }}
            cartItemCount={cart.reduce((sum, it) => sum + it.quantity, 0)}
          />

          {(pendingOfflineCount > 0 || recoveryError || (saleFeedback && saleFeedback.state !== 'saved') || orders.some(order => order.persistenceState === 'rejected')) && (
            <section aria-label="Sale notifications" tabIndex={0} className="shrink-0 max-h-[20dvh] overflow-y-auto">
              {pendingBadge}
              {recoveryError && <div role="alert" className={noticeClasses('warning')}>{recoveryError}</div>}
              {orders.filter(order => order.persistenceState === 'pending' && order.recoveryBlockedReason).map(order => (
                <div key={`blocked-${order.id}`} role="alert" className={noticeClasses('warning')}>
                  Pending {order.orderNumber}: {order.recoveryBlockedReason}
                </div>
              ))}
              {saleFeedback && saleFeedback.state !== 'saved' && (
                <div role={saleFeedback.state === 'rejected' ? 'alert' : 'status'} aria-label="Sale result"
                  className={noticeClasses(saleFeedback.state === 'rejected' ? 'danger' : 'warning')}>
                  <span className="min-w-0 flex-1">{saleFeedback.state === 'pending'
                    ? `Pending: ${saleFeedback.error || 'recovery copy stored; waiting for the server.'}` : `Rejected: ${saleFeedback.error}`}</span>
                  {saleFeedback.state === 'rejected' && (
                    <>
                      {cart.length
                        ? <Button variant="outline" size="compact" disabled={isProcessingOrder} onClick={() => void handlePlaceOrder(saleFeedback.order.cashTenderedPaisa ?? saleFeedback.order.totalPaisa, paymentMethod)}>Retry sale</Button>
                        : <Button variant="outline" size="compact" disabled={isProcessingOrder} onClick={() => handleReviewRejected(saleFeedback.order)}>Review rejected sale</Button>}
                      <Button variant="ghost" size="compact" disabled={isProcessingOrder} onClick={() => void discardRejectedOrders([saleFeedback.order])}>Discard</Button>
                    </>
                  )}
                </div>
              )}
              {(() => {
                const extraRejected = orders.filter(order => order.persistenceState === 'rejected' && order.id !== saleFeedback?.order.id);
                const allRejected = [
                  ...(saleFeedback?.state === 'rejected' ? [saleFeedback.order] : []),
                  ...extraRejected,
                ];
                return (
                  <>
                    {allRejected.length >= 2 && (
                      <div className="flex items-center justify-between bg-pos-inset px-4 py-1.5 text-sm border-b border-pos-divider">
                        <span className="text-pos-secondary">{allRejected.length} rejected orders</span>
                        <Button variant="ghost-destructive" size="compact" disabled={isProcessingOrder} onClick={() => void discardRejectedOrders(allRejected)}>Clear all rejected</Button>
                      </div>
                    )}
                    {extraRejected.map(order => (
                      <div key={order.id} role="alert" className={noticeClasses('danger')}>
                        <span className="min-w-0 flex-1">Rejected {order.orderNumber}: {order.rejectionReason}{cart.length > 0 && ' Finish or clear the current cart to review.'}</span>
                        <Button variant="outline" size="compact" disabled={cart.length > 0 || isProcessingOrder} onClick={() => handleReviewRejected(order)} aria-label={`Review rejected order ${order.orderNumber}`}>Review</Button>
                        <Button variant="ghost" size="compact" disabled={isProcessingOrder} onClick={() => void discardRejectedOrders([order])}>Discard</Button>
                      </div>
                    ))}
                  </>
                );
              })()}
            </section>
          )}

          {/* View Body */}
          <div className="min-h-0 flex-1 flex overflow-hidden">
            {['order_line', 'receipts'].includes(activeTab) && (
              <div hidden={activeTab !== 'order_line'} className={`min-h-0 min-w-0 flex-1 ${activeTab === 'order_line' ? 'flex' : 'hidden'}`}>
                <OrderLineView
                  isLocked={isProcessingOrder}
                  products={products}
                  categories={categories}
                  cart={cart}
                  cartTotalPaisa={computeTotals(cart, printerSettings).totalPaisa}
                  onQuickAddToCart={handleQuickAddToCart}
                  onQuickDecrementFromCart={handleQuickDecrementFromCart}
                  onOpenVariationModal={product => { if (!orderInFlight.current && canAddQuantity(product, 1)) { setEditingCartItem(undefined); setVariationModalProduct(product); } }}
                  onOpenMobileCart={() => setIsMobileCartOpen(true)}
                />
                <CartDrawer
                  error={cartError}
                  cart={cart}
                  orderNumber=""
                  tokenNumber={0}
                  onUpdateQuantity={handleUpdateCartQuantity}
                  onRemoveItem={handleRemoveCartItem}
                  removedItem={removedLine?.item}
                  onUndoRemove={handleUndoRemove}
                  onEditItem={item => { if (!orderInFlight.current) { setEditingCartItem(item); setVariationModalProduct(item.product); } }}
                  onClearCart={handleClearCart}
                  taxBp={printerSettings.taxBp}
                  taxInclusive={printerSettings.taxInclusive}
                  paymentMethod={paymentMethod}
                  onSelectPaymentMethod={setPaymentMethod}
                  onPlaceOrder={handlePlaceOrder}
                  canReprintLastOrder={Boolean(lastSavedOrder)}
                  openingLastReceipt={openingLastReceipt}
                  onOpenPrintModal={() => {
                    if (cart.length) handleOpenPrintCurrentCart();
                    else if (lastSavedOrder) void openLastReceipt(lastSavedOrder);
                  }}
                  isProcessing={isProcessingOrder}
                  isMobileOpen={isMobileCartOpen}
                  onCloseMobile={() => setIsMobileCartOpen(false)}
                />
              </div>
            )}

            {activeTab === 'receipts' && <ReceiptsView onOpenReceipt={order => openReceipt(order, { copy: 'reprint' })} onBack={() => setActiveTab('order_line')} updatedOrder={receiptPreview?.order} />}
            {activeTab === 'manage_dishes' && !catalogReady && <div role="status" className="flex items-center gap-3 self-start p-6 text-sm text-pos-muted">Loading current menu… <Button variant="outline" size="compact" onClick={() => void handleManualSync()}>Retry menu loading</Button></div>}
            {activeTab === 'manage_dishes' && catalogReady && (currentUser.role === 'admin' || currentUser.role === 'manager') && (
              <ManageDishesView
                products={products}
                categories={categories}
                currentUser={currentUser}
                defaultLowStockThreshold={printerSettings.globalLowStockThreshold ?? 5}
                onSaveProduct={handleSaveProduct}
                onDeleteProduct={handleDeleteProduct}
                onSaveCategory={handleSaveCategory}
                onUpdateCategory={handleUpdateCategory}
                onDeleteCategory={handleDeleteCategory}
                onAdjustStock={handleAdjustStock}
              />
            )}

            {['dashboard', 'profit_loss'].includes(activeTab) && (!reportReady || reportLoading || reportError) && <div className="min-h-0 flex-1 overflow-auto bg-pos-canvas p-6 text-sm">
              {reportError && !reportLoading ? <div role="alert" className={alertClasses('danger', 'flex items-center justify-between gap-3')}>{reportError} <Button variant="outline" onClick={() => setReportRetry(value => value + 1)}>Retry report</Button></div> : <p role="status" className="text-pos-muted">Loading complete saved sales…</p>}
            </div>}
            {activeTab === 'dashboard' && reportReady && !reportLoading && !reportError && (
              <DashboardView
                orders={orders}
                products={products}
                onSelectOrderPreview={order => openReceipt(order, { copy: 'reprint' })}
                storeName={printerSettings.storeName}
                address={printerSettings.address}
                timeZone={printerSettings.timeZone}
                dayCutoffHour={printerSettings.dayCutoffHour}
              />
            )}

            {activeTab === 'profit_loss' && reportReady && !reportLoading && !reportError && (currentUser.role === 'admin' || currentUser.role === 'manager') && (
              <ProfitLossView
                orders={orders}
                products={products}
                categories={categories}
                userRole={currentUser.role}
                storeName={printerSettings.storeName}
                address={printerSettings.address}
                timeZone={printerSettings.timeZone}
                dayCutoffHour={printerSettings.dayCutoffHour}
              />
            )}

            {activeTab === 'staff' && currentUser.role === 'admin' && (
              <StaffManagementView
                users={allUsers}
                currentUser={currentUser}
                onAddUser={handleAddUser}
                onToggleUserActive={handleToggleUserActive}
                onResetUserPin={handleResetUserPin}
                loadStaffEvents={PosApi.getStaffEvents}
              />
            )}

            {activeTab === 'settings' && (currentUser.role === 'admin' || currentUser.role === 'manager') && (
              <SettingsView
                settings={printerSettings}
                onSaveSettings={handleSaveSettings}
                currentUser={currentUser}
                onResetCustomerDisplay={() => setCustomerConfirmation(null)}
                onOpenTestPrint={() => handleOpenPrintCurrentCart(true)}
              />
            )}
          </div>
        </div>
      </div>

      {cartError && !variationModalProduct && !isMobileCartOpen && <div role="alert" className={alertClasses('danger', 'pos-popover fixed inset-x-4 top-20 z-50 mx-auto flex w-fit max-w-lg items-center gap-3 shadow-pos-popover')}>{cartError}<Button variant="ghost" size="compact" onClick={() => setCartError('')}>Dismiss</Button></div>}
      {saleFeedback?.state === 'saved' && (
        <div role="status" aria-label="Sale result" className={alertClasses('success', 'pos-popover fixed inset-x-4 top-4 z-50 mx-auto flex w-fit items-center gap-2 shadow-pos-popover')}>
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>Saved. Order {saleFeedback.order.orderNumber} is confirmed.</span>
        </div>
      )}
      {/* Variation Customizer Modal */}
      {variationModalProduct && (
        <VariationModal
          key={editingCartItem?.cartItemId || variationModalProduct.id}
          error={cartError}
          maximumQuantity={Math.max(0, (products.find(p => p.id === variationModalProduct.id)?.stockQuantity ?? variationModalProduct.stockQuantity) - cart.filter(item => item.product.id === variationModalProduct.id && item.cartItemId !== editingCartItem?.cartItemId).reduce((sum, item) => sum + item.quantity, 0))}
          initialItem={editingCartItem}
          product={variationModalProduct}
          onClose={() => { setVariationModalProduct(null); setEditingCartItem(undefined); setCartError(''); }}
          onAddToCart={handleAddVariationToCart}
        />
      )}

      {receiptPreview && !refundTargetOrder && !correctionTargetOrder && (
        <ThermalReceiptModal
          key={receiptPreview.order.id}
          order={receiptPreview.order}
          settings={printerSettings}
          initialTab={receiptPreview.refundId ? 'refund' : undefined}
          initialRefundId={receiptPreview.refundId}
          copy={receiptPreview.copy}
          onRequestRefund={target => setRefundTargetOrder(target)}
          onRequestCorrection={target => setCorrectionTargetOrder(target)}
          onClose={closeReceipt}
        />
      )}

      {correctionTargetOrder && (
        <CorrectOrderModal
          key={correctionTargetOrder.id}
          order={correctionTargetOrder}
          onClose={needsFreshReceipt => {
            setCorrectionTargetOrder(null);
            if (needsFreshReceipt) closeReceipt();
          }}
          onReceiptRefreshed={order => {
            setCorrectionTargetOrder(null);
            updateSavedReceipt(order);
            openReceipt(order, { copy: 'reprint' });
          }}
          onCorrected={({ order: updatedOrder }) => {
            setCorrectionTargetOrder(null);
            updateSavedReceipt(updatedOrder);
            openReceipt(updatedOrder, { copy: 'reprint' });
            void refreshCatalog(sessionGeneration.current).catch(() => {});
          }}
        />
      )}

      {refundTargetOrder && currentUser && (
        <RefundModal
          key={refundTargetOrder.id}
          order={refundTargetOrder}
          currentUser={currentUser}
          requiredPermission={printerSettings.voidOrderPermission ?? 'manager'}
          onClose={needsFreshReceipt => {
            setRefundTargetOrder(null);
            if (needsFreshReceipt) closeReceipt();
          }}
          onReceiptRefreshed={order => {
            setRefundTargetOrder(null);
            updateSavedReceipt(order);
            openReceipt(order, { copy: 'reprint' });
          }}
          onRefunded={({ refund, order: updatedOrder }) => {
            setRefundTargetOrder(null);
            updateSavedReceipt(updatedOrder);
            openReceipt(updatedOrder, { refundId: refund.id });
            void refreshCatalog(sessionGeneration.current).catch(() => {});
          }}
        />
      )}

      {isLogoutConfirmOpen && (
        <ConfirmDialog title="Log out?" confirmLabel="Log out" onClose={() => setIsLogoutConfirmOpen(false)} onConfirm={confirmLogout}>
          Are you sure you want to log out of this terminal?
        </ConfirmDialog>
      )}
    </div>
  );
}
