import type { ProductCategory } from '@careguide/shared';

/**
 * Catalogue and order templates of the fictional "Cobalt Lane" store. Brands, products,
 * prices, stock and parcels are invented.
 */
export interface ProductSeed {
  id: string;
  name: string;
  category: ProductCategory;
  descriptionVi: string;
  descriptionEn: string;
  priceVnd: number;
  /** Null when the question makes no sense for the product, such as for a cable. */
  wireless: boolean | null;
  noiseCancelling: boolean | null;
  batteryHours: number | null;
  weightGrams: number;
  /** Null: the stock record is missing. The assistant must then say that it does not know. */
  stock: number | null;
}

export const PRODUCTS: readonly ProductSeed[] = [
  {
    id: 'loop-on-ear',
    name: 'Loop On-Ear',
    category: 'headphones',
    descriptionVi: 'Tai nghe on-ear nhẹ, gập gọn, hợp mang đi hằng ngày.',
    descriptionEn: 'Light on-ear headphones that fold flat for daily trips.',
    priceVnd: 990_000,
    wireless: true,
    noiseCancelling: false,
    batteryHours: 30,
    weightGrams: 165,
    stock: 0,
  },
  {
    id: 'drift',
    name: 'Drift',
    category: 'headphones',
    descriptionVi: 'Tai nghe chụp tai êm, pin dài, không có chống ồn chủ động.',
    descriptionEn: 'Soft over-ear headphones with a long battery life, without noise cancelling.',
    priceVnd: 1_290_000,
    wireless: true,
    noiseCancelling: false,
    batteryHours: 40,
    weightGrams: 240,
    stock: 12,
  },
  {
    id: 'drift-pro',
    name: 'Drift Pro',
    category: 'headphones',
    descriptionVi: 'Bản nâng cấp của Drift, có chống ồn chủ động và hai micro.',
    descriptionEn: 'The upgraded Drift with active noise cancelling and two microphones.',
    priceVnd: 1_890_000,
    wireless: true,
    noiseCancelling: true,
    batteryHours: 35,
    weightGrams: 255,
    stock: 3,
  },
  {
    id: 'summit-studio',
    name: 'Summit Studio',
    category: 'headphones',
    descriptionVi: 'Tai nghe cao cấp có chống ồn, dành cho nghe nhạc tại nhà.',
    descriptionEn: 'Premium noise-cancelling headphones for listening at home.',
    priceVnd: 3_490_000,
    wireless: true,
    noiseCancelling: true,
    batteryHours: 50,
    weightGrams: 310,
    stock: 5,
  },
  {
    id: 'relay-headset',
    name: 'Relay Headset',
    category: 'headphones',
    descriptionVi: 'Tai nghe có dây USB-C kèm micro cần, dùng cho họp trực tuyến.',
    descriptionEn: 'A wired USB-C headset with a boom microphone for online meetings.',
    priceVnd: 690_000,
    wireless: false,
    noiseCancelling: false,
    batteryHours: null,
    weightGrams: 180,
    stock: 20,
  },
  {
    id: 'pebble-buds',
    name: 'Pebble Buds',
    category: 'earbuds',
    descriptionVi: 'Tai nghe nhét tai nhỏ gọn, kèm hộp sạc.',
    descriptionEn: 'Small earbuds with a charging case.',
    priceVnd: 790_000,
    wireless: true,
    noiseCancelling: false,
    batteryHours: 24,
    weightGrams: 45,
    stock: 18,
  },
  {
    id: 'pebble-buds-anc',
    name: 'Pebble Buds ANC',
    category: 'earbuds',
    descriptionVi: 'Pebble Buds có chống ồn chủ động.',
    descriptionEn: 'Pebble Buds with active noise cancelling.',
    priceVnd: 1_590_000,
    wireless: true,
    noiseCancelling: true,
    batteryHours: 20,
    weightGrams: 48,
    stock: null,
  },
  {
    id: 'brick-10k',
    name: 'Brick 10K',
    category: 'power-bank',
    descriptionVi: 'Pin sạc dự phòng 10.000 mAh, hai cổng USB-C.',
    descriptionEn: 'A 10,000 mAh power bank with two USB-C ports.',
    priceVnd: 450_000,
    wireless: null,
    noiseCancelling: null,
    batteryHours: null,
    weightGrams: 210,
    stock: 25,
  },
  {
    id: 'link-usb-c',
    name: 'Link USB-C Cable',
    category: 'cable',
    descriptionVi: 'Cáp sạc USB-C dài 1,5 m, bọc vải.',
    descriptionEn: 'A braided 1.5 m USB-C charging cable.',
    priceVnd: 150_000,
    wireless: null,
    noiseCancelling: null,
    batteryHours: null,
    weightGrams: 40,
    stock: 60,
  },
  {
    id: 'dock-7',
    name: 'Dock 7',
    category: 'hub',
    descriptionVi: 'Bộ chia USB-C bảy cổng, có HDMI và khe thẻ nhớ.',
    descriptionEn: 'A seven-port USB-C hub with HDMI and a card reader.',
    priceVnd: 890_000,
    wireless: null,
    noiseCancelling: null,
    batteryHours: null,
    weightGrams: 95,
    stock: 8,
  },
];

export interface OrderTemplate {
  /** Unique per user, so providing the orders twice never duplicates them. */
  key: string;
  status: 'PROCESSING' | 'SHIPPED' | 'DELIVERED';
  placedDaysAgo: number;
  shippedDaysAgo: number | null;
  deliveredDaysAgo: number | null;
  estimatedInDays: number | null;
  carrier: string | null;
  lastUpdateVi: string;
  lastUpdateEn: string;
  items: ReadonlyArray<{ productId: string; quantity: number }>;
}

/** Every demo session gets its own copy of these orders, newest first. */
export const ORDER_TEMPLATES: readonly OrderTemplate[] = [
  {
    key: 'on-its-way',
    status: 'SHIPPED',
    placedDaysAgo: 2,
    shippedDaysAgo: 1,
    deliveredDaysAgo: null,
    estimatedInDays: 2,
    carrier: 'Paper Kite Express',
    lastUpdateVi: 'Kiện hàng đã rời kho phân loại Hà Nội.',
    lastUpdateEn: 'The parcel left the Hanoi sorting centre.',
    items: [{ productId: 'drift-pro', quantity: 1 }],
  },
  {
    key: 'delivered-recently',
    status: 'DELIVERED',
    placedDaysAgo: 8,
    shippedDaysAgo: 7,
    deliveredDaysAgo: 5,
    estimatedInDays: null,
    carrier: 'Paper Kite Express',
    lastUpdateVi: 'Kiện hàng đã được giao.',
    lastUpdateEn: 'The parcel was delivered.',
    items: [{ productId: 'relay-headset', quantity: 1 }],
  },
  {
    key: 'delivered-two-items',
    status: 'DELIVERED',
    placedDaysAgo: 15,
    shippedDaysAgo: 14,
    deliveredDaysAgo: 12,
    estimatedInDays: null,
    carrier: 'Paper Kite Express',
    lastUpdateVi: 'Kiện hàng đã được giao.',
    lastUpdateEn: 'The parcel was delivered.',
    items: [
      { productId: 'pebble-buds', quantity: 1 },
      { productId: 'link-usb-c', quantity: 2 },
    ],
  },
  {
    key: 'outside-return-window',
    status: 'DELIVERED',
    placedDaysAgo: 48,
    shippedDaysAgo: 47,
    deliveredDaysAgo: 45,
    estimatedInDays: null,
    carrier: 'Paper Kite Express',
    lastUpdateVi: 'Kiện hàng đã được giao.',
    lastUpdateEn: 'The parcel was delivered.',
    items: [{ productId: 'dock-7', quantity: 1 }],
  },
];
