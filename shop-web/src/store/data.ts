import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

export interface StoreSettings { storeMode: 'coming_soon' | 'open'; storeName: string; storeEmail: string; pages: Record<string, string> }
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
}
export interface Detail extends Item {
  description: string | null;
  barcode: string | null;
  images: { url: string; alt: string }[];
  variants: { productId: number; sku: string; size: string | null; price: string; available: number; inStock: boolean }[];
}
export interface Line { productId: number; sku: string; title: string; size: string | null; quantity: number; unitPrice: string; total: string; available: number }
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

export const useSettings = () => useQuery({ queryKey: ['store-settings'], queryFn: () => api.get<StoreSettings>('/api/v1/store/settings'), staleTime: 300_000 });
export const useCart = () => useQuery({ queryKey: ['cart'], queryFn: () => api.get<Quote>('/api/v1/store/cart') });
export const useCategories = () => useQuery({ queryKey: ['store-categories'], queryFn: () => api.get<{ id: number; name: string; slug: string; parent_id: number | null }[]>('/api/v1/store/categories'), staleTime: 300_000 });
export const useBrands = () => useQuery({ queryKey: ['store-brands'], queryFn: () => api.get<{ name: string; slug: string }[]>('/api/v1/store/brands'), staleTime: 300_000 });
export const useMe = () => useQuery({ queryKey: ['customer'], queryFn: () => api.get<{ id: number; email: string; full_name: string } | null>('/api/v1/store/account/me').catch(() => null), staleTime: 60_000 });

export const PROBLEM: Record<string, string> = {
  NOT_AVAILABLE: 'Δεν διατίθεται πια',
  INSUFFICIENT_STOCK: 'Δεν υπάρχει αρκετό απόθεμα',
  NO_PRICE: 'Χωρίς τιμή',
  CHOOSE_SIZE: 'Επιλέξτε μέγεθος',
};
