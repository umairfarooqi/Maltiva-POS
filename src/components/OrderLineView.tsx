import React, { useEffect, useState, useRef } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  CookingPot,
  CupSoda,
  Plus,
  Flame,
  Pizza,
  Sandwich,
  UtensilsCrossed,
  Search,
  X,
} from 'lucide-react';
import { Product, Category, CartItem } from '../types/pos';
import { formatPKR } from '../utils/formatCurrency';
import { normalizeProduct } from '../utils/normalizeProduct';
import { ProductStockBadge } from './ProductStockBadge';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { QuantityStepper } from './ui/QuantityStepper';
import { cleanLabel } from '../utils/cleanLabel';
import { EmptyState } from './ui/Page';
import { isEmbeddedImage } from '../utils/imageUpload';

interface OrderLineViewProps {
  isLocked?: boolean;
  products: Product[];
  categories: Category[];
  cart: CartItem[];
  onQuickAddToCart: (product: Product) => void;
  onQuickDecrementFromCart: (product: Product) => void;
  onOpenVariationModal: (product: Product) => void;
  onOpenMobileCart?: () => void;
}

export const OrderLineView: React.FC<OrderLineViewProps> = ({
  products,
  isLocked = false,
  categories,
  cart,
  onQuickAddToCart,
  onQuickDecrementFromCart,
  onOpenVariationModal,
  onOpenMobileCart,
}) => {
  const [activeCategoryId, setActiveCategoryId] = useState<string>('cat-all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const categoryScrollRef = useRef<HTMLDivElement>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const [categoryScroll, setCategoryScroll] = useState({ left: false, right: false });

  // Arrows appear only when some categories are off screen.
  const measureCategories = () => {
    const strip = categoryScrollRef.current;
    if (!strip) return;
    const left = strip.scrollLeft > 4;
    const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4;
    setCategoryScroll(previous => previous.left === left && previous.right === right ? previous : { left, right });
  };
  useEffect(() => {
    measureCategories();
    if (typeof ResizeObserver === 'undefined' || !categoryScrollRef.current) return;
    const observer = new ResizeObserver(measureCategories);
    observer.observe(categoryScrollRef.current);
    return () => observer.disconnect();
  }, [categories]);

  // "/" or F2 jumps to search from anywhere on this screen.
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== '/' && event.key !== 'F2') return;
      if (event.ctrlKey || event.altKey || event.metaKey || document.querySelector('[data-pos-dialog]')) return;
      if (event.key === '/' && (event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);

  const totalCartQty = cart.reduce((sum, item) => sum + item.quantity, 0);
  const totalCartPrice = cart.reduce((sum, item) => sum + item.totalPricePaisa, 0);

  // A search covers the whole menu, whichever category is open.
  const searching = searchQuery.trim() !== '';
  const filteredProducts = products.filter(product => {
    const matchesCategory =
      searching || activeCategoryId === 'cat-all'
        ? true
        : activeCategoryId === 'cat-deals'
          ? product.isDeal === true || product.categoryId === 'cat-deals'
          : product.categoryId === activeCategoryId;

    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      product.name.toLowerCase().includes(q) ||
      (product.categoryName && product.categoryName.toLowerCase().includes(q));

    return matchesCategory && matchesSearch;
  });

  const getProductCartQty = (productId: string) => {
    return cart
      .filter(item => item.product.id === productId)
      .reduce((sum, item) => sum + item.quantity, 0);
  };

  const scrollCategories = (direction: 'left' | 'right') => {
    if (categoryScrollRef.current) {
      categoryScrollRef.current.scrollBy({
        left: direction === 'left' ? -220 : 220,
        behavior: 'smooth',
      });
    }
  };

  const getCategoryIcon = (catId: string, catName = '') => {
    const lower = `${catId} ${catName}`.toLowerCase();
    if (catId === 'cat-all') return CookingPot;
    if (catId === 'cat-deals' || /deal|combo/.test(lower)) return Flame;
    if (lower.includes('pizza')) return Pizza;
    if (/sandwich|burger|wrap|shawarma|bread|bakery/.test(lower)) return Sandwich;
    if (/drink|shake|beverage|coffee|tea/.test(lower)) return CupSoda;
    return UtensilsCrossed;
  };

  return (
    <div className="min-w-0 flex-1 flex flex-col overflow-hidden select-none bg-pos-canvas font-sans">
      {/* Top Sticky Header & Category Strip */}
      <div className="shrink-0 space-y-2 border-b border-pos-divider bg-pos-chrome px-4 pb-2 pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-semibold text-pos-text">
            Menu <span className="ml-1 text-sm font-normal tabular-nums text-pos-muted">{filteredProducts.length} {filteredProducts.length === 1 ? 'dish' : 'dishes'}{searching ? ' found' : ''}</span>
          </h1>

          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative min-w-0 flex-1 sm:w-60 sm:max-w-xs">
              <Search className="w-4 h-4 text-pos-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                ref={searchRef}
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') { setSearchQuery(''); e.currentTarget.blur(); } }}
                placeholder="Search all dishes"
                aria-label="Search menu items"
                className="w-full pl-9 pr-12"
              />
              {searchQuery && (
                <Button variant="ghost" size="icon"
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-0 top-1/2 -translate-y-1/2"
                >
                  <X className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>

            {(categoryScroll.left || categoryScroll.right) && <div className="hidden items-center sm:flex">
              <Button variant="ghost" size="icon"
                disabled={!categoryScroll.left}
                onClick={() => scrollCategories('left')}
                aria-label="Previous menu categories"
              >
                <ChevronLeft className="w-4 h-4" />
              </Button>
              <Button variant="ghost" size="icon"
                disabled={!categoryScroll.right}
                onClick={() => scrollCategories('right')}
                aria-label="Next menu categories"
              >
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>}
          </div>
        </div>

        <div
          ref={categoryScrollRef}
          onScroll={measureCategories}
          style={categoryScroll.left || categoryScroll.right ? {
            maskImage: `linear-gradient(to right, ${categoryScroll.left ? 'transparent, black 2.5rem' : 'black'}, ${categoryScroll.right ? 'black calc(100% - 2.5rem), transparent' : 'black'})`,
          } : undefined}
          className="relative -mx-1 flex items-center gap-1 overflow-x-auto px-1 scrollbar-none"
        >
          {categories.map(cat => {
            const isSelected = searching ? cat.id === 'cat-all' : activeCategoryId === cat.id;
            const actualCount =
              cat.id === 'cat-all'
                ? products.length
                : cat.id === 'cat-deals'
                  ? products.filter(p => p.isDeal === true || p.categoryId === 'cat-deals').length
                  : products.filter(p => p.categoryId === cat.id).length;

            const Icon = getCategoryIcon(cat.id, cat.name);

            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => { setActiveCategoryId(cat.id); setSearchQuery(''); }}
                aria-pressed={isSelected}
                className={`flex h-pos-touch shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap rounded-pos-control px-3 text-sm font-medium transition-colors duration-[var(--pos-transition-fast)] ${isSelected
                  ? 'bg-pos-selected text-pos-text'
                  : 'text-pos-secondary hover:bg-pos-raised hover:text-pos-text'
                  }`}
              >
                {isEmbeddedImage(cat.icon)
                  ? <img src={cat.icon} alt="" className="size-6 shrink-0 rounded-pos-inner object-cover" />
                  : <Icon className={`size-4 shrink-0 ${isSelected ? 'text-pos-accent' : 'text-pos-muted'}`} aria-hidden="true" />}
                <span>{cleanLabel(cat.name)}</span>{' '}
                <span className={`text-xs tabular-nums ${isSelected ? '' : 'text-pos-muted'}`}>{actualCount}{' '}<span className="sr-only">items</span></span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable Product Grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-24 lg:pb-4">
        {filteredProducts.length === 0 ? (
          <EmptyState title="No dishes found">Check the spelling, or pick another category.</EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3">
            {filteredProducts.map(rawProduct => {
              const product = normalizeProduct(rawProduct);
              const qtyInCart = getProductCartQty(product.id);
              const cannotAdd = isLocked || !product.isAvailable || qtyInCart >= product.stockQuantity;
              const addItem = (event?: React.MouseEvent) => {
                event?.stopPropagation();
                if (!cannotAdd) {
                  if (product.variations?.length) onOpenVariationModal(product);
                  else onQuickAddToCart(product);
                }
              };
              const plainQty = cart
                .filter(item => item.product.id === product.id && item.selectedVariations.length === 0 && !item.notes?.trim())
                .reduce((sum, item) => sum + item.quantity, 0);
              const hasVariations = product.variations && product.variations.length > 0;
              const hasDiscount = product.originalPricePaisa != null && product.originalPricePaisa > product.pricePaisa;
              const discountPct = hasDiscount
                ? Math.round(((product.originalPricePaisa! - product.pricePaisa) / product.originalPricePaisa!) * 100)
                : 0;

              return (
                <div
                  key={product.id}
                  onClick={addItem}
                  className={`pos-panel relative flex h-full flex-col justify-between overflow-hidden transition-[border-color,transform] duration-[var(--pos-transition-fast)] ease-pos ${cannotAdd ? 'cursor-not-allowed' : 'cursor-pointer active:scale-[0.985]'
                    } ${qtyInCart > 0 ? 'border-pos-action' : 'hover:border-pos-control'}`}
                >
                  <div>
                    {/* Top Row: 1:1 Image + Badges */}
                    <div className="relative">
                      <button
                        type="button"
                        disabled={cannotAdd}
                        aria-label={`Add ${product.name}`}
                        onClick={e => {
                          e.stopPropagation();
                          addItem();
                        }}
                        className="block aspect-[2/1] max-h-32 w-full overflow-hidden bg-pos-inset disabled:opacity-60"
                      >
                        <img
                          src={product.image || '/placeholder-dish.svg'}
                          loading="lazy"
                          decoding="async"
                          alt={product.name}
                          onError={event => {
                            if (!event.currentTarget.src.endsWith('/placeholder-dish.svg')) {
                              event.currentTarget.src = '/placeholder-dish.svg';
                            }
                          }}
                          className={`h-full w-full ${product.image ? 'object-cover' : 'object-contain p-5'}`}
                        />
                      </button>

                      <div className="pointer-events-none absolute right-2 top-2 flex flex-col items-end gap-1">
                        {discountPct > 0 && (
                          <Badge tone="success">-{discountPct}%</Badge>
                        )}
                        <ProductStockBadge product={product} />
                      </div>
                    </div>

                    {/* Full-Width Category & Dish Name (No Side Cramping) */}
                    <div className="px-3 pt-2.5">
                      <span className="block truncate text-xs text-pos-muted">
                        {product.isDeal ? 'Deal' : cleanLabel(product.categoryName)}
                      </span>

                      <h3 className="min-h-10 text-sm font-medium leading-5 text-pos-text">
                        <button
                          type="button"
                          disabled={cannotAdd}
                          onClick={e => {
                            e.stopPropagation();
                            addItem();
                          }}
                          className="text-left w-full disabled:opacity-60 cursor-pointer"
                        >
                          <span className="line-clamp-2">{product.name}</span>
                        </button>
                      </h3>

                      {product.isAvailable && product.stockQuantity > 0 && qtyInCart >= product.stockQuantity && (
                        <p className="text-xs font-medium text-pos-warning-text">Max stock in order</p>
                      )}
                    </div>
                  </div>

                  {/* Bottom Bar: Price on Left + Touch Action Controls on Right */}
                  <div className="mt-auto flex min-h-16 flex-wrap items-center justify-between gap-2 py-2.5 pl-3 pr-2.5">
                    <div className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                      <span className="text-base font-semibold text-pos-text tabular-nums whitespace-nowrap">
                        {formatPKR(product.pricePaisa)}
                      </span>
                      {product.originalPricePaisa != null && product.originalPricePaisa > product.pricePaisa && (
                        <span className="text-xs text-pos-muted line-through tabular-nums whitespace-nowrap">
                          {formatPKR(product.originalPricePaisa)}
                        </span>
                      )}
                    </div>

                    {qtyInCart === 0 ? (
                      <Button variant="secondary"
                        type="button"
                        disabled={cannotAdd}
                        aria-label={`Add one ${product.name}`}
                        onClick={e => {
                          e.stopPropagation();
                          addItem();
                        }}
                        className="shrink-0"
                      >
                        <Plus className="w-4 h-4" aria-hidden="true" />
                        <span>{hasVariations ? 'Choose' : 'Add'}</span>
                      </Button>
                    ) : (
                      <QuantityStepper
                        size="compact"
                        primaryIncrement
                        value={qtyInCart}
                        decrementLabel={`Remove one ${product.name}`}
                        incrementLabel={`Add one ${product.name}`}
                        decrementDisabled={isLocked || plainQty === 0}
                        decrementTitle={plainQty === 0 ? 'Use the cart to edit customized items' : undefined}
                        incrementDisabled={cannotAdd}
                        onDecrement={() => onQuickDecrementFromCart(product)}
                        onIncrement={() => addItem()}
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {
        totalCartQty > 0 && onOpenMobileCart && (
          <div className="lg:hidden fixed bottom-4 right-4 z-40">
            <Button variant="primary" size="checkout"
              onClick={onOpenMobileCart}
              aria-label={`Proceed to checkout, ${totalCartQty} items, ${formatPKR(totalCartPrice)}`}
              className="max-w-[calc(100vw-2rem)] gap-3! shadow-pos-popover tabular-nums"
            >
              <span className="whitespace-nowrap">Checkout ({totalCartQty})</span>
              <span className="whitespace-nowrap tabular-nums">{formatPKR(totalCartPrice)}</span>
            </Button>
          </div>
        )
      }
    </div>
  );
};
