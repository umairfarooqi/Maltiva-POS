import { parseRupees, rupeeText } from '../shared/money';
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Plus,
  Search,
  LayoutGrid,
  List,
  MoreVertical,
  Edit2,
  Trash2,
  Package,
  X,
} from 'lucide-react';
import { Product, Category, VariationGroup, User, DealBundleItem } from '../types/pos';
import { formatPKR } from '../utils/formatCurrency';
import { normalizeProduct } from '../utils/normalizeProduct';
import { isEmbeddedImage } from '../utils/imageUpload';
import { ImageUploadField } from './ImageUploadField';
import { cleanLabel } from '../utils/cleanLabel';
import { ConfirmDialog, Dialog, DialogHeader, dialogBody, dialogFooter } from './ui/Dialog';
import { EmptyState, PageHeader } from './ui/Page';
import { ProductStockBadge } from './ProductStockBadge';
import { Button } from './ui/Button';
import { Input, Select, Textarea } from './ui/Field';
import { QuantityStepper } from './ui/QuantityStepper';
import { alertClasses } from './ui/Alert';

interface ManageDishesViewProps {
  defaultLowStockThreshold?: number;
  products: Product[];
  categories: Category[];
  currentUser: User;
  onSaveProduct: (productData: Partial<Product>) => Promise<void>;
  onDeleteProduct: (productId: string) => Promise<void>;
  onSaveCategory: (name: string, icon: string) => Promise<void>;
  onUpdateCategory: (category: Category) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
  onAdjustStock: (
    productId: string,
    changeAmount: number,
    reason: string,
    type: 'restock' | 'adjustment' | 'waste'
  ) => Promise<void>;
}

interface DynamicVariationOption {
  groupId: string;
  id: string;
  name: string;
  priceDeltaPaisa: number;
  costDeltaPaisa: number;
}

const FAST_FOOD_CATEGORY_EMOJIS = [
  { emoji: '🍔', label: 'burger' },
  { emoji: '🍕', label: 'pizza' },
  { emoji: '🍟', label: 'fries' },
  { emoji: '🌭', label: 'hot dog' },
  { emoji: '🥪', label: 'sandwich' },
  { emoji: '🌮', label: 'taco' },
  { emoji: '🍗', label: 'chicken' },
  { emoji: '🥤', label: 'drink' },
  { emoji: '🍩', label: 'donut' },
  { emoji: '🍦', label: 'ice cream' },
];

function parseOptionalOriginalPrice(raw: string, sellingPricePaisa: number, label = 'selling price'): number | null {
  if (!raw.trim()) return null;
  const orig = parseRupees(raw);
  if (orig < sellingPricePaisa) throw new Error(`Original price cannot be less than ${label}`);
  return orig > sellingPricePaisa ? orig : null;
}

export const ManageDishesView: React.FC<ManageDishesViewProps> = ({
  products,
  defaultLowStockThreshold = 5,
  categories,
  currentUser: _currentUser,
  onSaveProduct,
  onDeleteProduct,
  onSaveCategory,
  onUpdateCategory,
  onDeleteCategory,
  onAdjustStock,
}) => {
  const [moneyError, setMoneyError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const submitting = useRef(false);
  const [formGroups, setFormGroups] = useState<Omit<VariationGroup, 'options'>[]>([]);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('cat-all');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [isDishModalOpen, setIsDishModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [isDealModalOpen, setIsDealModalOpen] = useState(false);
  const [editingDeal, setEditingDeal] = useState<Product | null>(null);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [isStockModalOpen, setIsStockModalOpen] = useState(false);
  const [selectedStockProduct, setSelectedStockProduct] = useState<Product | null>(null);
  const [openMenuProductId, setOpenMenuProductId] = useState<string | null>(null);
  const [menuPosition, setMenuPosition] = useState({ top: 0, left: 0 });
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const menuProduct = products.find(product => product.id === openMenuProductId);
  const closeProductMenu = (restoreFocus = false) => {
    setOpenMenuProductId(null);
    if (restoreFocus) menuTriggerRef.current?.focus({ preventScroll: true });
  };
  const toggleProductMenu = (event: React.MouseEvent<HTMLButtonElement>, productId: string) => {
    event.stopPropagation();
    menuTriggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    setMenuPosition({
      left: Math.max(12, Math.min(rect.right - 192, window.innerWidth - 204)),
      top: rect.bottom + 160 < window.innerHeight - 12 ? rect.bottom + 4 : Math.max(12, rect.top - 160),
    });
    setOpenMenuProductId(previous => previous === productId ? null : productId);
  };
  useLayoutEffect(() => {
    if (!openMenuProductId || !menuRef.current || !menuTriggerRef.current) return;
    const anchor = menuTriggerRef.current.getBoundingClientRect();
    const menu = menuRef.current.getBoundingClientRect();
    setMenuPosition({
      left: Math.max(12, Math.min(anchor.right - menu.width, window.innerWidth - menu.width - 12)),
      top: Math.max(12, Math.min(
        anchor.bottom + menu.height + 4 <= window.innerHeight - 12 ? anchor.bottom + 4 : anchor.top - menu.height - 4,
        window.innerHeight - menu.height - 12,
      )),
    });
    menuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [openMenuProductId]);
  useEffect(() => { setOpenMenuProductId(null); }, [viewMode, selectedCategoryId, searchQuery]);
  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeProductMenu(true);
    } else if (event.key === 'Tab') {
      closeProductMenu(true);
    }
  };
  const [deleteConfirmTarget, setDeleteConfirmTarget] = useState<{
    id: string;
    name: string;
    type: 'dish' | 'deal' | 'category';
  } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  useEffect(() => { if (saveError || moneyError) document.querySelector<HTMLElement>('[role="dialog"] [role="alert"]')?.focus(); }, [saveError, moneyError]);
  useEffect(() => { setSaveError(''); setMoneyError(''); }, [isDishModalOpen, isDealModalOpen, isCategoryModalOpen, isStockModalOpen, deleteConfirmTarget?.id]);

  useEffect(() => {
    const handleOutsideClick = () => setOpenMenuProductId(null);
    const handleEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeProductMenu(true); };
    window.addEventListener('click', handleOutsideClick);
    window.addEventListener('keydown', handleEscape);
    window.addEventListener('resize', handleOutsideClick);
    window.addEventListener('scroll', handleOutsideClick, true);
    return () => {
      window.removeEventListener('click', handleOutsideClick);
      window.removeEventListener('keydown', handleEscape);
      window.removeEventListener('resize', handleOutsideClick);
      window.removeEventListener('scroll', handleOutsideClick, true);
    };
  }, []);

  const activeCategory =
    categories.find(c => c.id === selectedCategoryId) || categories[0] || {
      id: 'cat-all',
      name: 'All Menu',
      icon: '🍽️',
      itemCount: products.length,
      order: 0,
    };

  const categoryProducts = products.filter(p => {
    const matchesCategory =
      selectedCategoryId === 'cat-all'
        ? true
        : selectedCategoryId === 'cat-deals'
          ? p.isDeal === true || p.categoryId === 'cat-deals'
          : p.categoryId === selectedCategoryId;

    const matchesSearch =
      !searchQuery ||
      p.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (p.categoryName && p.categoryName.toLowerCase().includes(searchQuery.toLowerCase()));

    return matchesCategory && matchesSearch;
  });

  const [formName, setFormName] = useState('');
  const [formCategoryId, setFormCategoryId] = useState('cat-pizza');
  const [formPrice, setFormPrice] = useState('0');
  const [formOriginalPrice, setFormOriginalPrice] = useState('');
  const [formCostPrice, setFormCostPrice] = useState('0');
  const [formStock, setFormStock] = useState('30');
  const [formMinThreshold, setFormMinThreshold] = useState('5');
  const [formImage, setFormImage] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formVariations, setFormVariations] = useState<DynamicVariationOption[]>([]);

  // Partially entered money is valid editing state; final validation remains in Save.
  const previewProfit = (() => {
    try { return parseRupees(formPrice) - parseRupees(formCostPrice); }
    catch { return null; }
  })();

  const [dealName, setDealName] = useState('');
  const [dealCategoryId, setDealCategoryId] = useState('cat-deals');
  const [dealPrice, setDealPrice] = useState('0');
  const [dealOriginalPrice, setDealOriginalPrice] = useState('');
  const [dealCostPrice, setDealCostPrice] = useState('0');
  const [dealStock, setDealStock] = useState('0');
  const [dealMinThreshold, setDealMinThreshold] = useState('5');
  const [dealImage, setDealImage] = useState('');
  const [dealDescription, setDealDescription] = useState('');
  const [dealBundledItems, setDealBundledItems] = useState<DealBundleItem[]>([]);
  const [selectedProductToAdd, setSelectedProductToAdd] = useState('');
  const [customItemInput, setCustomItemInput] = useState('');

  const [catNameInput, setCatNameInput] = useState('');
  const [catIconInput, setCatIconInput] = useState('🍽️');

  const [stockChangeQty, setStockChangeQty] = useState('10');
  const [stockType, setStockType] = useState<'restock' | 'adjustment' | 'waste'>('restock');
  const [stockReason, setStockReason] = useState('Fresh inventory arrival');

  const openCreateDishModal = () => {
    setEditingProduct(null);
    setFormName('');
    setFormCategoryId(
      selectedCategoryId !== 'cat-all' && selectedCategoryId !== 'cat-deals'
        ? selectedCategoryId
        : categories[0]?.id || 'cat-pizza'
    );
    setFormPrice('0');
    setFormOriginalPrice('');
    setFormCostPrice('0');
    setFormStock('0');
    setFormMinThreshold(String(defaultLowStockThreshold));
    setFormImage('');
    setFormDescription('');
    setFormVariations([]);
    setFormGroups([]);
    setIsDishModalOpen(true);
  };

  const openEditDishModal = (product: Product) => {
    if (product.isDeal) {
      openEditDealModal(product);
      return;
    }
    setEditingProduct(product);
    setFormName(product.name || '');
    setFormCategoryId(product.categoryId || categories[0]?.id || 'cat-pizza');
    setFormPrice(product.pricePaisa != null && !isNaN(product.pricePaisa) ? rupeeText(product.pricePaisa) : '');
    setFormOriginalPrice(product.originalPricePaisa != null && !isNaN(product.originalPricePaisa) ? rupeeText(product.originalPricePaisa) : '');
    setFormCostPrice(product.costPricePaisa != null && !isNaN(product.costPricePaisa) ? rupeeText(product.costPricePaisa) : '');
    setFormStock(product.stockQuantity != null ? product.stockQuantity.toString() : '0');
    setFormMinThreshold(product.minStockThreshold != null ? product.minStockThreshold.toString() : '5');
    setFormImage(product.image || '');
    setFormDescription(product.description || '');

    const flattened: DynamicVariationOption[] = [];
    if (product.variations) {
      product.variations.forEach(g => {
        g.options.forEach(opt => {
          flattened.push({
            groupId: g.id,
            id: opt.id,
            name: opt.name,
            priceDeltaPaisa: opt.priceDeltaPaisa || 0,
            costDeltaPaisa: opt.costDeltaPaisa || 0,
          });
        });
      });
    }
    setFormVariations(flattened);
    setFormGroups((product.variations || []).map(({ options, ...group }) => group));
    setIsDishModalOpen(true);
  };

  const openCreateDealModal = () => {
    setEditingDeal(null);
    setDealName('');
    setDealCategoryId('cat-deals');
    setDealPrice('0');
    setDealOriginalPrice('');
    setDealCostPrice('0');
    setDealStock('0');
    setDealMinThreshold(String(defaultLowStockThreshold));
    setDealImage('');
    setDealDescription('');
    setDealBundledItems([]);
    setSelectedProductToAdd('');
    setCustomItemInput('');
    setIsDealModalOpen(true);
  };

  const openEditDealModal = (dealProduct: Product) => {
    setEditingDeal(dealProduct);
    setDealName(dealProduct.name || '');
    setDealCategoryId(dealProduct.categoryId || 'cat-deals');
    setDealPrice(dealProduct.pricePaisa != null && !isNaN(dealProduct.pricePaisa) ? rupeeText(dealProduct.pricePaisa) : '');
    setDealOriginalPrice(dealProduct.originalPricePaisa != null && !isNaN(dealProduct.originalPricePaisa) ? rupeeText(dealProduct.originalPricePaisa) : '');
    setDealCostPrice(dealProduct.costPricePaisa != null && !isNaN(dealProduct.costPricePaisa) ? rupeeText(dealProduct.costPricePaisa) : '');
    setDealStock(dealProduct.stockQuantity != null ? dealProduct.stockQuantity.toString() : '0');
    setDealMinThreshold(dealProduct.minStockThreshold != null ? dealProduct.minStockThreshold.toString() : '5');
    setDealImage(dealProduct.image || '');
    setDealDescription(dealProduct.description || '');
    setDealBundledItems(dealProduct.bundledProducts || []);
    setSelectedProductToAdd('');
    setCustomItemInput('');
    setIsDealModalOpen(true);
  };

  const openCreateCategoryModal = () => {
    setEditingCategory(null);
    setCatNameInput('');
    setCatIconInput('🍕');
    setIsCategoryModalOpen(true);
  };

  const openEditCategoryModal = (cat: Category, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingCategory(cat);
    setCatNameInput(cat.name);
    setCatIconInput(cat.icon || '🍽️');
    setIsCategoryModalOpen(true);
  };

  const handleSaveDish = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError('');
    if (moneyError) return;
    const category = categories.find(c => c.id === formCategoryId);
    const packagedVariations: VariationGroup[] = formGroups.map(group => ({
      ...group, options: formVariations.filter(opt => opt.groupId === group.id).map(({ groupId, ...option }) => option)
    }));
    if (packagedVariations.some(group => !group.name.trim() || group.options.length === 0 || group.options.some(opt => !opt.name.trim()))) {
      setSaveError('Each variation group needs a name and at least one named option.'); return;
    }

    let parsedPrice: number, parsedCost: number, parsedOriginalPrice: number | null = null;
    try {
      parsedPrice = parseRupees(formPrice);
      parsedCost = parseRupees(formCostPrice);
      parsedOriginalPrice = parseOptionalOriginalPrice(formOriginalPrice, parsedPrice, 'selling price');
      setMoneyError('');
    }
    catch (error) { setMoneyError((error as Error).message); return; }
    const parsedStock = Number(formStock);
    if (!editingProduct && (!formStock.trim() || !Number.isSafeInteger(parsedStock) || parsedStock < 0)) {
      setSaveError('Opening stock must be a nonnegative whole number.'); return;
    }
    const parsedMinThreshold = parseInt(formMinThreshold, 10);

    const finalPrice = !isNaN(parsedPrice) ? parsedPrice : (editingProduct?.pricePaisa ?? 0);
    const finalCost = !isNaN(parsedCost) ? parsedCost : (editingProduct?.costPricePaisa ?? 0);
    const finalImage =
      formImage.trim() ||
      editingProduct?.image ||
      '';

    if (submitting.current) return;
    submitting.current = true; setIsSaving(true);
    try {
      await onSaveProduct({
        id: editingProduct?.id,
        name: formName.trim() || editingProduct?.name || 'Maltiva Special Dish',
        categoryId: formCategoryId || editingProduct?.categoryId || 'cat-special',
        categoryName: category?.name || editingProduct?.categoryName || 'Special Dishes',
        pricePaisa: finalPrice,
        originalPricePaisa: parsedOriginalPrice,
        costPricePaisa: finalCost,
        ...(!editingProduct ? { stockQuantity: parsedStock } : {}),
        minStockThreshold: !isNaN(parsedMinThreshold) ? parsedMinThreshold : (editingProduct?.minStockThreshold ?? 5),
        image: finalImage,
        description: formDescription,
        isDeal: false,
        variations: packagedVariations,
      }); setIsDishModalOpen(false);
    }
    catch (error) { setSaveError((error as Error).message); }
    finally { submitting.current = false; setIsSaving(false); }
  };

  const handleSaveDeal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveError('');
    if (moneyError) return;
    const category = categories.find(c => c.id === dealCategoryId) || {
      name: 'Deals & Combos',
      id: 'cat-deals',
    };

    let parsedPrice: number, parsedCost: number, parsedOriginalPrice: number | null = null;
    try {
      parsedPrice = parseRupees(dealPrice);
      parsedCost = parseRupees(dealCostPrice);
      parsedOriginalPrice = parseOptionalOriginalPrice(dealOriginalPrice, parsedPrice, 'deal price');
      setMoneyError('');
    }
    catch (error) { setMoneyError((error as Error).message); return; }
    const parsedStock = Number(dealStock);
    if (!editingDeal && (!dealStock.trim() || !Number.isSafeInteger(parsedStock) || parsedStock < 0)) {
      setSaveError('Opening stock must be a nonnegative whole number.'); return;
    }
    const parsedMinThreshold = parseInt(dealMinThreshold, 10);

    const finalPrice = !isNaN(parsedPrice) ? parsedPrice : (editingDeal?.pricePaisa ?? 0);
    const finalCost = !isNaN(parsedCost) ? parsedCost : (editingDeal?.costPricePaisa ?? 0);
    const finalImage =
      dealImage.trim() ||
      editingDeal?.image ||
      '';

    if (submitting.current) return;
    submitting.current = true; setIsSaving(true);
    try {
      await onSaveProduct({
        id: editingDeal?.id,
        name: dealName.trim() || editingDeal?.name || 'Maltiva Mega Combo Deal',
        categoryId: dealCategoryId || editingDeal?.categoryId || 'cat-deals',
        categoryName: category.name,
        pricePaisa: finalPrice,
        originalPricePaisa: parsedOriginalPrice,
        costPricePaisa: finalCost,
        ...(!editingDeal ? { stockQuantity: parsedStock } : {}),
        minStockThreshold: !isNaN(parsedMinThreshold) ? parsedMinThreshold : (editingDeal?.minStockThreshold ?? 5),
        image: finalImage,
        description: dealDescription,
        isDeal: true,
        bundledProducts: dealBundledItems,
        variations: editingDeal?.variations || [],
      }); setIsDealModalOpen(false);
    }
    catch (error) { setSaveError((error as Error).message); }
    finally { submitting.current = false; setIsSaving(false); }
  };

  const handleSaveCategorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = catNameInput.trim() || `Category ${categories.length}`;
    const cleanIcon = catIconInput.trim() || '🍽️';
    if (submitting.current) return;
    submitting.current = true; setIsSaving(true); setSaveError('');
    try {
      if (editingCategory) await onUpdateCategory({ ...editingCategory, name: cleanName, icon: cleanIcon });
      else await onSaveCategory(cleanName, cleanIcon);
      setIsCategoryModalOpen(false);
    } catch (error) { setSaveError((error as Error).message); }
    finally { submitting.current = false; setIsSaving(false); }
  };

  const handleDeleteCategoryClick = (catId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (catId === 'cat-all' || catId === 'cat-uncategorized') return;
    const cat = categories.find(c => c.id === catId);
    setDeleteConfirmTarget({ id: catId, name: cat?.name || 'Category', type: 'category' });
  };

  const handleExecuteDelete = async () => {
    if (!deleteConfirmTarget || submitting.current) return;
    submitting.current = true; setSaveError('');
    setIsDeleting(true);
    try {
      if (deleteConfirmTarget.type === 'category') {
        await onDeleteCategory(deleteConfirmTarget.id);
        if (selectedCategoryId === deleteConfirmTarget.id) setSelectedCategoryId('cat-all');
      } else {
        await onDeleteProduct(deleteConfirmTarget.id);
      }
      setDeleteConfirmTarget(null);
    } catch (error) { setSaveError((error as Error).message); }
    finally { submitting.current = false; setIsDeleting(false); }
  };

  const handleStockAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStockProduct) return;
    const amount = Number(stockChangeQty);
    if (!Number.isSafeInteger(amount) || amount === 0) { setSaveError('Enter a nonzero whole stock quantity.'); return; }
    if (submitting.current) return;
    submitting.current = true; setIsSaving(true); setSaveError('');
    try {
      await onAdjustStock(selectedStockProduct.id, stockType === 'waste' ? -Math.abs(amount) : amount, stockReason, stockType);
      setIsStockModalOpen(false);
    } catch (error) { setSaveError((error as Error).message); }
    finally { submitting.current = false; setIsSaving(false); }
  };

  const addDynamicVariation = () => {
    const groupId = formGroups[0]?.id || `vgroup-${Date.now()}`;
    if (!formGroups.length) setFormGroups([{ id: groupId, name: "Options & Variations", required: false, multiSelect: true }]);
    setFormVariations(prev => [
      ...prev,
      { groupId, id: `opt-${Date.now()}`, name: '', priceDeltaPaisa: 0, costDeltaPaisa: 0 },
    ]);
  };

  const removeDynamicVariation = (indexToRemove: number) => {
    setFormVariations(prev => prev.filter((_, idx) => idx !== indexToRemove));
  };

  const handleAddProductToDeal = () => {
    if (!selectedProductToAdd) return;
    const prod = products.find(p => p.id === selectedProductToAdd);
    if (!prod) return;
    const existingIdx = dealBundledItems.findIndex(b => b.productId === prod.id);
    if (existingIdx !== -1) {
      const updated = [...dealBundledItems];
      updated[existingIdx].quantity += 1;
      setDealBundledItems(updated);
    } else {
      setDealBundledItems(prev => [
        ...prev,
        { productId: prod.id, productName: prod.name, quantity: 1, unitPricePaisa: prod.pricePaisa },
      ]);
    }
    setSelectedProductToAdd('');
  };

  const handleAddCustomItemToDeal = () => {
    if (!customItemInput.trim()) return;
    setDealBundledItems(prev => [
      ...prev,
      { productName: customItemInput.trim(), quantity: 1, unitPricePaisa: 0 },
    ]);
    setCustomItemInput('');
  };

  const handleUpdateDealItemQty = (index: number, delta: number) => {
    const updated = [...dealBundledItems];
    const newQty = updated[index].quantity + delta;
    if (newQty <= 0) {
      setDealBundledItems(updated.filter((_, idx) => idx !== index));
    } else {
      updated[index].quantity = newQty;
      setDealBundledItems(updated);
    }
  };

  const handleRemoveDealItem = (index: number) => {
    setDealBundledItems(prev => prev.filter((_, idx) => idx !== index));
  };

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden bg-pos-canvas">
      <aside aria-label="Categories" className="hidden w-64 shrink-0 select-none flex-col border-r border-pos-divider bg-pos-chrome md:flex">
        <h2 className="px-5 pb-2 pt-6 text-sm font-medium text-pos-muted">Categories</h2>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {categories.map(cat => {
            const isSelected = selectedCategoryId === cat.id;
            const actualCount =
              cat.id === 'cat-all'
                ? products.length
                : cat.id === 'cat-deals'
                  ? products.filter(p => p.isDeal || p.categoryId === 'cat-deals').length
                  : products.filter(p => p.categoryId === cat.id).length;
            return (
              <div
                key={cat.id}
                className={`flex items-center rounded-pos-control pr-1 text-sm transition-colors duration-[var(--pos-transition-fast)] ${isSelected
                  ? 'bg-pos-selected font-medium text-pos-text'
                  : 'text-pos-secondary hover:bg-pos-inset hover:text-pos-text'
                  }`}
              >
                <button type="button" onClick={() => setSelectedCategoryId(cat.id)} aria-pressed={isSelected} className="flex min-h-pos-touch min-w-0 flex-1 cursor-pointer items-center gap-2.5 pl-3 text-left">
                  {isEmbeddedImage(cat.icon)
                    ? <img src={cat.icon} alt="" className="size-6 shrink-0 rounded-pos-inner object-cover" />
                    : <span className="w-6 shrink-0 text-center text-base" aria-hidden="true">{cat.icon || '🍽'}</span>}
                  <span className="min-w-0 flex-1 truncate">{cleanLabel(cat.name)}</span>
                  <span className="pr-2 text-xs font-normal tabular-nums text-pos-muted">{actualCount}</span>
                </button>
                {cat.id !== 'cat-all' && (
                  <div className={isSelected ? 'flex shrink-0' : 'hidden'}>
                    <Button variant="ghost" size="icon-compact"
                      onClick={e => openEditCategoryModal(cat, e)}
                      aria-label={`Edit ${cat.name}`}
                    >
                      <Edit2 className="size-4" aria-hidden="true" />
                    </Button>
                    <Button variant="ghost-destructive" size="icon-compact"
                      onClick={e => handleDeleteCategoryClick(cat.id, e)}
                      aria-label={`Delete ${cat.name}`}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="border-t border-pos-divider p-3">
          <Button variant="outline" onClick={openCreateCategoryModal} className="w-full">
            <Plus className="size-4" aria-hidden="true" />
            Add Category
          </Button>
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 select-none flex-col overflow-hidden px-4 pt-4 sm:px-6 sm:pt-5">
        <div className="mb-4 flex flex-wrap items-center gap-2 md:hidden">
          <label htmlFor="mobile-category" className="text-sm text-pos-secondary">Category</label>
          <Select id="mobile-category" value={selectedCategoryId} onChange={e => setSelectedCategoryId(e.target.value)} className="min-w-[10rem] flex-1">{categories.map(cat => <option key={cat.id} value={cat.id}>{cleanLabel(cat.name)}</option>)}</Select>
          <Button variant="ghost" onClick={openCreateCategoryModal}>Add category</Button>
          {selectedCategoryId !== 'cat-all' && <><Button variant="ghost" onClick={() => openEditCategoryModal(activeCategory)}>Edit category</Button>{selectedCategoryId !== 'cat-uncategorized' && <Button variant="ghost-destructive" onClick={() => handleDeleteCategoryClick(selectedCategoryId)}>Delete category</Button>}</>}
        </div>
        <PageHeader title="Dishes & Deals">
          <Button variant="outline" onClick={openCreateDealModal}>Create Deal</Button>
          <Button variant="primary" onClick={openCreateDishModal}>
            <Plus className="size-4" aria-hidden="true" />
            Add New Dish
          </Button>
        </PageHeader>

        <div className="flex flex-wrap items-center justify-between gap-3 py-4">
          <h2 className="text-base font-semibold text-pos-text">
            {cleanLabel(activeCategory.name)} <span className="ml-1 text-sm font-normal tabular-nums text-pos-muted">{categoryProducts.length}</span>
          </h2>
          <div className="flex flex-1 items-center justify-end gap-2">
            <div className="relative min-w-0 flex-1 sm:max-w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-pos-muted" aria-hidden="true" />
              <Input
                type="text"
                placeholder="Search dishes or deals..."
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3"
              />
            </div>
            <div role="group" aria-label="Layout" className="flex shrink-0">
              {([['grid', 'Grid view', LayoutGrid], ['list', 'List view', List]] as const).map(([mode, label, Icon]) => (
                <Button key={mode} variant={viewMode === mode ? 'secondary' : 'ghost'} size="icon" title={label} aria-label={label}
                  aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}>
                  <Icon className="size-4" aria-hidden="true" />
                </Button>
              ))}
            </div>
          </div>
        </div>

        <div className="-mx-1 flex-1 overflow-y-auto px-1 pb-5 pt-px">
          {categoryProducts.length === 0 ? (
            <EmptyState title="No dishes found in this category">Add a dish, or clear the search.</EmptyState>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] gap-3">
              {categoryProducts.map(rawProduct => {
                const product = normalizeProduct(rawProduct);
                const safePrice = Number(product.pricePaisa) || 0;
                const safeCost = Number(product.costPricePaisa) || 0;
                const margin =
                  safePrice > 0 ? ((safePrice - safeCost) / safePrice) * 100 : 0;

                return (
                  <div
                    key={product.id}
                    className="pos-panel relative flex flex-col overflow-hidden transition-colors duration-[var(--pos-transition-fast)] hover:border-pos-control"
                  >
                    <div className="relative aspect-[16/10] w-full bg-pos-inset overflow-hidden">
                      <button
                        type="button"
                        aria-label={`Edit product image for ${product.name}`}
                        onClick={() => openEditDishModal(product)}
                        className="absolute inset-0 h-full w-full cursor-pointer"
                      >
                        <img
                          src={product.image}
                          alt={product.name}
                          onError={event => {
                            if (!event.currentTarget.src.endsWith('/placeholder-dish.svg')) {
                              event.currentTarget.src = '/placeholder-dish.svg';
                            }
                          }}
                          className="h-full w-full object-cover"
                        />
                      </button>
                      <div className="absolute top-2 left-2 flex items-center gap-1 pointer-events-none">
                        <ProductStockBadge product={product} />
                      </div>
                      <Button variant="ghost" size="icon-compact"
                        onClick={e => {
                          e.stopPropagation();
                          toggleProductMenu(e, product.id);
                        }}
                        className="absolute right-2 top-2 bg-pos-surface!"
                        aria-label={`Actions for ${product.name}`}
                        aria-haspopup="menu"
                        aria-expanded={openMenuProductId === product.id}
                      >
                        <MoreVertical className="w-4 h-4" />
                      </Button>
                    </div>

                    <div className="p-3 flex flex-col flex-1">
                      <span className="block truncate text-xs text-pos-muted">
                        {product.isDeal ? 'Deal' : cleanLabel(product.categoryName)}
                      </span>
                      <h3 className="line-clamp-2 min-h-10 text-sm font-medium leading-5 text-pos-text">
                        <button type="button" className="text-left w-full" onClick={() => openEditDishModal(product)}>{product.name}</button>
                      </h3>
                      <div className="mt-auto flex items-baseline justify-between gap-2 pt-2 tabular-nums">
                        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
                          <span className="whitespace-nowrap text-sm font-semibold text-pos-text">{formatPKR(safePrice)}</span>
                          {product.originalPricePaisa != null && product.originalPricePaisa > safePrice && (
                            <span className="whitespace-nowrap text-xs text-pos-muted line-through">{formatPKR(product.originalPricePaisa)}</span>
                          )}
                        </p>
                        <p className={`shrink-0 text-xs ${margin > 40 ? 'text-pos-muted' : 'text-pos-warning-text'}`}>{margin.toFixed(0)}% margin</p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="pos-panel relative overflow-x-auto">
              <table className="pos-table">
                <thead>
                  <tr>
                    <th>Dish</th>
                    <th className="hidden lg:table-cell">Category</th>
                    <th className="text-right!">Stock</th>
                    <th className="text-right!">Margin</th>
                    <th className="text-right!">Price</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {categoryProducts.map(rawProduct => {
                    const product = normalizeProduct(rawProduct);
                    const safePrice = Number(product.pricePaisa) || 0;
                    const margin = safePrice > 0 ? ((safePrice - (Number(product.costPricePaisa) || 0)) / safePrice) * 100 : 0;
                    return (
                      <tr key={product.id}>
                        <td className="py-2!">
                          <div className="flex items-center gap-3">
                            <img
                              src={product.image}
                              alt=""
                              onError={event => {
                                if (!event.currentTarget.src.endsWith('/placeholder-dish.svg')) {
                                  event.currentTarget.src = '/placeholder-dish.svg';
                                }
                              }}
                              className="size-10 shrink-0 rounded-pos-inner bg-pos-inset object-cover"
                            />
                            <h3 className="min-w-0 font-medium text-pos-text [overflow-wrap:anywhere]"><button type="button" className="min-h-pos-compact cursor-pointer text-left" onClick={() => openEditDishModal(product)}>{product.name}</button></h3>
                            <ProductStockBadge product={product} />
                          </div>
                        </td>
                        <td className="hidden whitespace-nowrap text-pos-secondary lg:table-cell">{product.isDeal ? 'Deal' : cleanLabel(product.categoryName)}</td>
                        <td className="text-right text-pos-secondary">{product.stockQuantity}</td>
                        <td className={`text-right ${margin > 40 ? 'text-pos-secondary' : 'text-pos-warning-text'}`}>{margin.toFixed(0)}%</td>
                        <td className="whitespace-nowrap text-right">
                          {product.originalPricePaisa != null && product.originalPricePaisa > safePrice && (
                            <span className="mr-2 text-xs text-pos-muted line-through">{formatPKR(product.originalPricePaisa)}</span>
                          )}
                          <span className="font-semibold text-pos-text">{formatPKR(safePrice)}</span>
                        </td>
                        <td className="py-1! text-right">
                          <Button variant="ghost" size="icon" onClick={e => toggleProductMenu(e, product.id)} aria-label={`Actions for ${product.name}`} aria-haspopup="menu" aria-expanded={openMenuProductId === product.id}>
                            <MoreVertical className="size-4" aria-hidden="true" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>

      {menuProduct && createPortal(
        <div
          ref={menuRef}
          onKeyDown={handleMenuKeyDown}
          role="menu" aria-label={`Actions for ${menuProduct.name}`}
          style={menuPosition}
          className="pos-popover fixed z-50 w-48 max-w-[calc(100vw-1.5rem)] rounded-pos-control border border-pos-border bg-pos-surface p-1 shadow-pos-popover"
          onClick={e => e.stopPropagation()}
        >
          <button
            role="menuitem"
            onClick={e => {
              setOpenMenuProductId(null);
              e.stopPropagation();
              menuProduct.isDeal
                ? openEditDealModal(menuProduct)
                : openEditDishModal(menuProduct);
            }}
            className="flex min-h-pos-compact w-full cursor-pointer items-center gap-3 rounded-pos-inner px-3 text-sm text-pos-text hover:bg-pos-raised"
          >
            <Edit2 className="w-4 h-4 text-pos-muted" />
            <span>Edit Product</span>
          </button>
          <button
            role="menuitem"
            onClick={e => {
              setOpenMenuProductId(null);
              e.stopPropagation();
              setSelectedStockProduct(menuProduct);
              setIsStockModalOpen(true);
            }}
            className="flex min-h-pos-compact w-full cursor-pointer items-center gap-3 rounded-pos-inner px-3 text-sm text-pos-text hover:bg-pos-raised"
          >
            <Package className="w-4 h-4 text-pos-muted" />
            <span>Adjust Stock</span>
          </button>
          <div className="my-1 h-px bg-pos-divider" />
          <button
            role="menuitem"
            onClick={e => {
              setOpenMenuProductId(null);
              e.stopPropagation();
              setDeleteConfirmTarget({
                id: menuProduct.id,
                name: menuProduct.name,
                type: menuProduct.isDeal ? 'deal' : 'dish',
              });
            }}
            className="flex min-h-pos-compact w-full cursor-pointer items-center gap-3 rounded-pos-inner px-3 text-sm text-pos-danger-text hover:bg-pos-danger-bg"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete Product</span>
          </button>
        </div>
        , document.body)}

      {/* DISH MODAL */}
      {isDishModalOpen && (
        <Dialog size="3xl" label="Dish editor" busy={isSaving || isDeleting} onClose={() => setIsDishModalOpen(false)} className="pos-editor">
          <fieldset disabled={isSaving || isDeleting} className="contents">
            <DialogHeader title={editingProduct ? 'Edit Dish' : 'Add New Dish'} onClose={() => setIsDishModalOpen(false)} closeLabel="Close dish editor" />
            {(moneyError || saveError) && <p role="alert" tabIndex={-1} className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>{moneyError || saveError}</p>}
            {isSaving && <p role="status" className="mx-5 mt-4 text-sm text-pos-muted">Saving changes…</p>}
            <form onSubmit={handleSaveDish} className="min-h-0 flex flex-col overflow-hidden">
              <div className={`${dialogBody} grid grid-cols-1 gap-6 sm:grid-cols-2`}>
                <div className="space-y-5">
                  <div>
                    <label htmlFor="manage-field-2" className="pos-label">
                      Dish Name
                    </label>
                    <Input id="manage-field-2"
                      type="text"
                      value={formName}
                      onChange={e => setFormName(e.target.value)}
                      className="w-full"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="manage-field-3" className="pos-label">
                      Category
                    </label>
                    <Select id="manage-field-3"
                      value={formCategoryId}
                      onChange={e => setFormCategoryId(e.target.value)}
                      className="w-full"
                    >
                      {categories.map(c => (
                        <option key={c.id} value={c.id}>
                          {cleanLabel(c.name)}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="manage-field-4" className="pos-label">
                        Selling Price (PKR)
                      </label>
                      <Input id="manage-field-4"
                        type="number"
                        value={formPrice}
                        onChange={e => { setFormPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="manage-field-orig-price" className="pos-label">
                        Original Price (PKR)
                      </label>
                      <Input id="manage-field-orig-price"
                        type="number"
                        placeholder="Optional (for discount)"
                        value={formOriginalPrice}
                        onChange={e => { setFormOriginalPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="manage-field-5" className="pos-label">
                        Cost Price (PKR)
                      </label>
                      <Input id="manage-field-5"
                        type="number"
                        value={formCostPrice}
                        onChange={e => { setFormCostPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                      />
                    </div>
                    <div>
                      <label htmlFor="manage-field-6" className="pos-label">
                        {editingProduct ? 'Stock when opened' : 'Opening stock'}
                      </label>
                      <Input id="manage-field-6"
                        type="number"
                        min="0" step="1" readOnly={Boolean(editingProduct)}
                        aria-describedby={editingProduct ? 'dish-stock-help' : undefined}
                        value={formStock}
                        onChange={e => setFormStock(e.target.value)}
                        className="w-full tabular-nums"
                      />
                      {editingProduct && <p id="dish-stock-help" className="mt-1 text-xs text-pos-muted">Use Adjust Stock from the product menu to record quantity changes.</p>}
                    </div>
                  </div>
                  <ImageUploadField id="manage-field-7" label="Dish Image" value={formImage} onChange={setFormImage} />
                  <div>
                    <label htmlFor="manage-field-8" className="pos-label">
                      Description
                    </label>
                    <Textarea id="manage-field-8"
                      value={formDescription}
                      onChange={e => setFormDescription(e.target.value)}
                      rows={3}
                      className="w-full"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-6">
                  <div className="rounded-pos-control bg-pos-inset px-4 py-3">
                    <p className="text-xs text-pos-muted">Estimated profit per dish</p>
                    <p className="mt-0.5 text-xl font-semibold tabular-nums text-pos-text">
                      {previewProfit === null ? 'Enter valid prices' : formatPKR(previewProfit)}
                    </p>
                  </div>

                  <div className="space-y-3">
                    <h4 className="text-sm font-medium text-pos-text">Variations and add-ons</h4>
                    {formGroups.length === 0 && (
                      <p className="text-xs text-pos-muted">Add a group such as "Size" or "Extras", then add its options (e.g. Large +100).</p>
                    )}
                    {formGroups.map((group, index) => {
                      const groupOptions = formVariations.filter(v => v.groupId === group.id);
                      const updateGroup = (patch: Partial<Omit<VariationGroup, 'options'>>) => setFormGroups(prev => prev.map(g => g.id === group.id ? { ...g, ...patch } : g));
                      const updateOption = (id: string, patch: Partial<DynamicVariationOption>) => setFormVariations(prev => prev.map(o => o.id === id ? { ...o, ...patch } : o));
                      return (
                        <div key={group.id} className="rounded-pos-control border border-pos-border p-3 space-y-3">
                          <div className="flex items-center gap-2">
                            <Input aria-label={`Group ${index + 1} name`} placeholder="Group name (e.g., Size, Extras)" value={group.name} onChange={e => updateGroup({ name: e.target.value })} className="min-w-0 flex-1" />
                            <Button variant="ghost-destructive" size="icon" type="button" aria-label={`Remove group ${group.name || index + 1}`}
                              onClick={() => { setFormGroups(prev => prev.filter(g => g.id !== group.id)); setFormVariations(prev => prev.filter(v => v.groupId !== group.id)); }}>
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                          <div className="flex flex-wrap gap-x-4 gap-y-1">
                            <label className="flex min-h-pos-touch cursor-pointer items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-pos-action" checked={group.required} onChange={e => updateGroup({ required: e.target.checked })} />Required choice</label>
                            <label className="flex min-h-pos-touch cursor-pointer items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-pos-action" checked={group.multiSelect} onChange={e => updateGroup({ multiSelect: e.target.checked })} />Allow multiple choices</label>
                          </div>
                          <div className="space-y-2">
                            {groupOptions.map(v => (
                              <div key={v.id} className="flex items-center gap-2">
                                <Input type="text" aria-label="Option name" placeholder="Option name (e.g., Extra Cheese)" value={v.name} onChange={e => updateOption(v.id, { name: e.target.value })} className="min-w-0 flex-1" />
                                <Input type="number" aria-label="Extra price" placeholder="+Price" value={rupeeText(v.priceDeltaPaisa)}
                                  onChange={e => {
                                    try { updateOption(v.id, { priceDeltaPaisa: parseRupees(e.target.value || '0', true) }); setMoneyError(''); }
                                    catch (error) { setMoneyError((error as Error).message); }
                                  }} className="w-24 tabular-nums" />
                                <Button variant="ghost-destructive" size="icon" type="button" aria-label={`Remove option ${v.name || ''}`}
                                  onClick={() => setFormVariations(prev => prev.filter(o => o.id !== v.id))}>
                                  <X className="w-4 h-4" />
                                </Button>
                              </div>
                            ))}
                            <Button variant="link" size="inline" type="button"
                              onClick={() => setFormVariations(prev => [...prev, { groupId: group.id, id: `opt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: '', priceDeltaPaisa: 0, costDeltaPaisa: 0 }])}>
                              <Plus className="w-3.5 h-3.5" /> Add option
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                    <Button variant="secondary" type="button" className="w-full"
                      onClick={() => setFormGroups(prev => [...prev, { id: `group-${Date.now()}`, name: '', required: false, multiSelect: false }])}>
                      <Plus className="w-4 h-4" /> Add variation group
                    </Button>
                  </div>
                </div>
              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  onClick={() => setIsDishModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                >
                  Save Dish
                </Button>
              </div>
            </form>
          </fieldset>
        </Dialog>
      )}

      {/* DEAL MODAL */}
      {isDealModalOpen && (
        <Dialog size="3xl" label="Deal editor" busy={isSaving || isDeleting} onClose={() => setIsDealModalOpen(false)} className="pos-editor">
          <fieldset disabled={isSaving || isDeleting} className="contents">
            <DialogHeader title={editingDeal ? 'Edit Deal' : 'Create New Deal'} onClose={() => setIsDealModalOpen(false)} closeLabel="Close deal editor" />
            {(moneyError || saveError) && <p role="alert" tabIndex={-1} className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>{moneyError || saveError}</p>}
            {isSaving && <p role="status" className="mx-5 mt-4 text-sm text-pos-muted">Saving changes…</p>}
            <form onSubmit={handleSaveDeal} className="min-h-0 flex flex-col overflow-hidden">
              <div className={`${dialogBody} grid grid-cols-1 gap-6 sm:grid-cols-2`}>
                <div className="space-y-4">
                  <div>
                    <label htmlFor="manage-field-9" className="pos-label">
                      Deal Title
                    </label>
                    <Input id="manage-field-9"
                      type="text"
                      value={dealName}
                      onChange={e => setDealName(e.target.value)}
                      className="w-full"
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="manage-field-10" className="pos-label">
                        Deal Price (PKR)
                      </label>
                      <Input id="manage-field-10"
                        type="number"
                        value={dealPrice}
                        onChange={e => { setDealPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                        required
                      />
                    </div>
                    <div>
                      <label htmlFor="manage-field-deal-orig" className="pos-label">
                        Original Price (PKR)
                      </label>
                      <Input id="manage-field-deal-orig"
                        type="number"
                        placeholder="Optional (e.g. 200)"
                        value={dealOriginalPrice}
                        onChange={e => { setDealOriginalPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="manage-field-11" className="pos-label">
                        Estimated Cost
                      </label>
                      <Input id="manage-field-11"
                        type="number"
                        value={dealCostPrice}
                        onChange={e => { setDealCostPrice(e.target.value); setMoneyError(''); }}
                        className="w-full tabular-nums"
                      />
                    </div>
                    <div>
                      <label htmlFor="manage-field-12" className="pos-label">
                        {editingDeal ? 'Stock when opened' : 'Opening stock'}
                      </label>
                      <Input id="manage-field-12"
                        type="number"
                        min="0" step="1" readOnly={Boolean(editingDeal)}
                        aria-describedby={editingDeal ? 'deal-stock-help' : undefined}
                        value={dealStock}
                        onChange={e => setDealStock(e.target.value)}
                        className="w-full tabular-nums"
                      />
                      {editingDeal && <p id="deal-stock-help" className="mt-1 text-xs text-pos-muted">Use Adjust Stock from the product menu to record quantity changes.</p>}
                    </div>
                  </div>
                  <ImageUploadField id="manage-field-13" label="Deal Image" value={dealImage} onChange={setDealImage} />
                  <div>
                    <label htmlFor="manage-field-14" className="pos-label">
                      Description
                    </label>
                    <Textarea id="manage-field-14"
                      value={dealDescription}
                      onChange={e => setDealDescription(e.target.value)}
                      rows={2}
                      className="w-full"
                    />
                  </div>
                </div>

                <div className="flex flex-col min-h-0">
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="manage-field-15" className="pos-label">
                      Bundled Items
                    </label>
                    <span className="text-xs font-medium text-pos-muted tabular-nums">
                      {dealBundledItems.length} {dealBundledItems.length === 1 ? 'item' : 'items'}
                    </span>
                  </div>

                  <div className="flex-1 min-h-0 flex flex-col rounded-pos-control border border-pos-border bg-pos-inset p-3 gap-3">
                    <div className="space-y-2 shrink-0">
                      <div className="flex items-center gap-2">
                        <Select id="manage-field-15"
                          value={selectedProductToAdd}
                          onChange={e => setSelectedProductToAdd(e.target.value)}
                          className="flex-1 min-w-0"
                        >
                          <option value="">Select Existing Dish...</option>
                          {products
                            .filter(p => !p.isDeal)
                            .map(p => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({formatPKR(p.pricePaisa)})
                              </option>
                            ))}
                        </Select>
                        <Button variant="secondary"
                          type="button"
                          onClick={handleAddProductToDeal}
                        >
                          Add
                        </Button>
                      </div>

                      <div className="flex items-center gap-2">
                        <Input
                          type="text"
                          placeholder="Or Custom Item (e.g. 1.5L Cold Drink)"
                          value={customItemInput}
                          onChange={e => setCustomItemInput(e.target.value)}
                          className="flex-1 min-w-0"
                        />
                        <Button variant="secondary"
                          type="button"
                          onClick={handleAddCustomItemToDeal}
                        >
                          Custom
                        </Button>
                      </div>
                    </div>

                    <div className="border-t border-pos-divider pt-3 flex-1 min-h-[140px] max-h-72 overflow-y-auto space-y-2 pr-1">
                      {dealBundledItems.map((item, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between gap-2 rounded-pos-inner bg-pos-surface py-1 pl-3 pr-1 text-sm"
                        >
                          <span className="font-medium text-pos-text truncate min-w-0 flex-1">
                            {item.productName}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <QuantityStepper
                              size="compact"
                              value={item.quantity}
                              decrementLabel={`Decrease ${item.productName} bundle quantity`}
                              incrementLabel={`Increase ${item.productName} bundle quantity`}
                              onDecrement={() => handleUpdateDealItemQty(idx, -1)}
                              onIncrement={() => handleUpdateDealItemQty(idx, 1)}
                            />
                            <Button variant="ghost-destructive" size="icon"
                              type="button"
                              aria-label={`Remove ${item.productName} from deal`}
                              onClick={() => handleRemoveDealItem(idx)}
                            >
                              <X className="size-5" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      ))}
                      {dealBundledItems.length === 0 && (
                        <p className="py-6 text-center text-sm text-pos-muted">
                          No items added to deal yet.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  onClick={() => setIsDealModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                >
                  Save Deal
                </Button>
              </div>
            </form>
          </fieldset>
        </Dialog>
      )}

      {/* CATEGORY MODAL */}
      {isCategoryModalOpen && (
        <Dialog size="sm" label="Category editor" busy={isSaving || isDeleting} onClose={() => setIsCategoryModalOpen(false)}>
          <fieldset disabled={isSaving || isDeleting} className="contents">
            <DialogHeader title={editingCategory ? 'Edit Category' : 'New Category'} onClose={() => setIsCategoryModalOpen(false)} closeLabel="Close category editor" />
            {(moneyError || saveError) && <p role="alert" tabIndex={-1} className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>{moneyError || saveError}</p>}
            {isSaving && <p role="status" className="mx-5 mt-4 text-sm text-pos-muted">Saving changes…</p>}
            <form onSubmit={handleSaveCategorySubmit} className="min-h-0 flex flex-col overflow-hidden">
              <div className={`${dialogBody} space-y-4`}>
                <div>
                  <label htmlFor="category-name-input" className="pos-label">
                    Category Name
                  </label>
                  <Input id="category-name-input"
                    type="text"
                    value={catNameInput}
                    onChange={e => setCatNameInput(e.target.value)}
                    className="w-full"
                    required
                  />
                </div>
                <ImageUploadField
                  id="category-image-input"
                  label="Category Image"
                  size={160}
                  value={isEmbeddedImage(catIconInput) ? catIconInput : ''}
                  onChange={v => setCatIconInput(v || '🍽️')}
                />
                <div>
                  <label htmlFor="category-icon-input" className="pos-label">
                    {isEmbeddedImage(catIconInput) ? 'Or use an emoji instead' : 'Icon Emoji'}
                  </label>
                  <Input id="category-icon-input"
                    type="text"
                    value={isEmbeddedImage(catIconInput) ? '' : catIconInput}
                    onChange={e => setCatIconInput(e.target.value)}
                    className="w-full text-lg text-center"
                    required={!isEmbeddedImage(catIconInput)}
                  />
                  <div className="mt-2 grid grid-cols-5 gap-2">
                    {FAST_FOOD_CATEGORY_EMOJIS.map(({ emoji, label }) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => setCatIconInput(emoji)}
                        aria-label={`Use ${label} emoji`}
                        aria-pressed={catIconInput === emoji}
                        className={`h-pos-touch cursor-pointer rounded-pos-control border text-lg transition-colors duration-[var(--pos-transition-fast)] hover:bg-pos-raised ${catIconInput === emoji
                          ? 'border-pos-accent bg-pos-selected'
                          : 'border-pos-border'
                          }`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  onClick={() => setIsCategoryModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                >
                  Save
                </Button>
              </div>
            </form>
          </fieldset>
        </Dialog>
      )}

      {/* STOCK ADJUSTMENT MODAL */}
      {isStockModalOpen && selectedStockProduct && (
        <Dialog size="sm" label="Adjust stock" busy={isSaving || isDeleting} onClose={() => setIsStockModalOpen(false)}>
          <fieldset disabled={isSaving || isDeleting} className="contents">
            <DialogHeader title="Adjust Stock" description={selectedStockProduct.name} onClose={() => setIsStockModalOpen(false)} closeLabel="Close stock adjustment" />
            {(moneyError || saveError) && <p role="alert" tabIndex={-1} className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>{moneyError || saveError}</p>}
            {isSaving && <p role="status" className="mx-5 mt-4 text-sm text-pos-muted">Saving changes…</p>}
            <form onSubmit={handleStockAdjustSubmit} className="min-h-0 flex flex-col overflow-hidden">
              <div className={`${dialogBody} space-y-4`}>
                <div>
                  <label htmlFor="manage-field-18" className="pos-label">
                    Type
                  </label>
                  <Select id="manage-field-18"
                    value={stockType}
                    onChange={e => setStockType(e.target.value as any)}
                    className="w-full"
                  >
                    <option value="restock">Restock (adds stock)</option>
                    <option value="adjustment">Manual adjustment (adds stock)</option>
                    <option value="waste">Waste or loss (removes stock)</option>
                  </Select>
                </div>
                <div>
                  <label htmlFor="manage-field-19" className="pos-label">
                    Quantity
                  </label>
                  <Input id="manage-field-19"
                    type="number"
                    value={stockChangeQty}
                    onChange={e => setStockChangeQty(e.target.value)}
                    className="w-full tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="manage-field-20" className="pos-label">
                    Reason
                  </label>
                  <Input id="manage-field-20"
                    type="text"
                    value={stockReason}
                    onChange={e => setStockReason(e.target.value)}
                    className="w-full"
                    required
                  />
                </div>
              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  onClick={() => setIsStockModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                >
                  Apply
                </Button>
              </div>
            </form>
          </fieldset>
        </Dialog>
      )}

      {/* DELETE CONFIRMATION DIALOG */}
      {deleteConfirmTarget && (
        <ConfirmDialog title={`Delete ${deleteConfirmTarget.name}?`} confirmLabel={isDeleting ? 'Deleting…' : 'Yes, Delete'} busy={isSaving || isDeleting}
          error={moneyError || saveError || undefined} onClose={() => setDeleteConfirmTarget(null)} onConfirm={handleExecuteDelete}>
          {deleteConfirmTarget.type === 'category' && 'All dishes and deals in this category will be deleted too. '}This cannot be undone.
        </ConfirmDialog>
      )}
    </div>
  );
};
