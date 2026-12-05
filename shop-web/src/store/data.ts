import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useUi } from './ui-state';

export interface SiteImage {
  url: string;
  width: number;
  height: number;
  widths: number[];
}
/** The storefront's design (Appearance): calm and editorial, or fashion. */
export type Template = 'atelier' | 'boutique';
export interface Appearance {
  accent: string;
  headline: string;
  subheadline: string;
  cta: string;
  announcement: string;
  theme: 'light' | 'dark' | 'system';
  template: Template;
  instagram: string;
  facebook: string;
  tiktok: string;
}
export interface StoreSettings {
  storeMode: 'coming_soon' | 'open';
  storeName: string;
  storeEmail: string;
  pages: Record<string, string>;
  appearance: Appearance;
  images: { logo: SiteImage | null; hero: SiteImage | null };
  freeShippingOver: string | null;
  paymentMethods: ('card' | 'bank_transfer' | 'cod')[];
}
export interface Item {
  productId: number;
  slug: string;
  title: string;
  shortDescription: string | null;
  sku: string;
  brand: { name: string; slug: string } | null;
  category: { name: string; slug: string } | null;
  price: string;
  salePrice: string | null;
  available: number;
  inStock: boolean;
  hasVariants: boolean;
  image: string | null;
  hoverImage: string | null;
}
export interface Detail extends Item {
  description: string | null;
  barcode: string | null;
  images: { url: string; alt: string }[];
  variants: { productId: number; sku: string; size: string | null; price: string; available: number; inStock: boolean }[];
}
export interface Category {
  id: number;
  name: string;
  slug: string;
  parent_id: number | null;
  products: number;
  image: string | null;
}
export interface Line {
  productId: number;
  sku: string;
  title: string;
  size: string | null;
  quantity: number;
  unitPrice: string;
  total: string;
  available: number;
  slug: string;
  image: string | null;
}
export interface Quote {
  lines: Line[];
  problems: { productId: number; code: string; available?: number }[];
  subtotal: string;
  discountTotal: string;
  discountCode: string | null;
  discountError: string | null;
  shippingTotal: string;
  codFee: string;
  taxTotal: string;
  grandTotal: string;
  shippingError: string | null;
}
export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const useSettings = () => useQuery({ queryKey: ['store-settings'], queryFn: () => api.get<StoreSettings>('/api/v1/store/settings'), staleTime: 300_000 });
export const useCart = () => useQuery({ queryKey: ['cart'], queryFn: () => api.get<Quote>('/api/v1/store/cart') });
export const useCategories = () => useQuery({ queryKey: ['store-categories'], queryFn: () => api.get<Category[]>('/api/v1/store/categories'), staleTime: 300_000 });
export const useBrands = () => useQuery({ queryKey: ['store-brands'], queryFn: () => api.get<{ name: string; slug: string }[]>('/api/v1/store/brands'), staleTime: 300_000 });
export const useMe = (enabled = true) =>
  useQuery({ queryKey: ['customer'], queryFn: () => api.get<{ id: number; email: string; full_name: string } | null>('/api/v1/store/account/me').catch(() => null), staleTime: 60_000, enabled });
export const useProducts = (query: string, enabled = true) =>
  useQuery({ queryKey: ['store-products', query], queryFn: () => api.get<Page<Item>>(`/api/v1/store/products${query}`), enabled, staleTime: 30_000 });

/** Adds to the cart and opens the cart drawer (unless the cart page is open). */
export function useAddToCart() {
  const qc = useQueryClient();
  const ui = useUi();
  return useMutation({
    mutationFn: ({ productId, quantity }: { productId: number; quantity: number }) => api.post<Quote>('/api/v1/store/cart/items', { productId, quantity }),
    onSuccess: (data) => {
      if (data && Array.isArray((data as Quote).lines)) qc.setQueryData(['cart'], data);
      else void qc.invalidateQueries({ queryKey: ['cart'] });
      ui.cartAdded();
    },
  });
}

/** Changes a line's quantity (0 removes it). */
export function useChangeLine() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ productId, quantity }: { productId: number; quantity: number }) => api.patch<Quote>(`/api/v1/store/cart/items/${productId}`, { quantity }),
    onSuccess: (data) => qc.setQueryData(['cart'], data),
  });
}

/** Top-level categories that have products on the site. */
export const shownCategories = (all: Category[] | undefined) => (all ?? []).filter((c) => !c.parent_id && c.products > 0);

export const PROBLEM: Record<string, string> = {
  NOT_AVAILABLE: 'Δεν διατίθεται πια',
  INSUFFICIENT_STOCK: 'Δεν υπάρχει αρκετό απόθεμα',
  NO_PRICE: 'Χωρίς τιμή',
  CHOOSE_SIZE: 'Επιλέξτε μέγεθος',
};
