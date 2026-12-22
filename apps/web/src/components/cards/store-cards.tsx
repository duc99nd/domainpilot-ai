'use client';

import { useState } from 'react';
import {
  BatteryMedium,
  Bluetooth,
  Cable,
  PackageCheck,
  PackageOpen,
  Truck,
  Volume2,
} from 'lucide-react';
import type {
  Availability,
  Order,
  OrderList,
  Product,
  ProductComparison,
  ProductList,
  Stock,
} from '@careguide/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ChatActions } from '@/lib/chat-types';
import { formatDateTime, formatLocalDate, formatVnd } from '@/lib/format';
import { useI18n } from '@/lib/i18n/client';
import { cn } from '@/lib/utils';

export function StockBadge({ availability, stock }: Pick<Product, 'availability' | 'stock'>) {
  const { t } = useI18n();
  const tone: Record<Availability, string> = {
    in_stock: 'border-success/40 bg-success/10 text-success',
    low_stock: 'border-warning-foreground/30 bg-warning text-warning-foreground',
    out_of_stock: 'bg-muted text-muted-foreground',
    unknown: 'border-dashed text-muted-foreground',
  };
  return (
    <Badge variant="outline" className={tone[availability]} data-testid="stock-badge">
      {t.store.availability[availability]}
      {stock ? ` (${stock})` : ''}
    </Badge>
  );
}

export function ProductCard({
  product,
  index,
  selected,
  onToggleSelect,
  disabled,
}: {
  product: Product;
  index?: number;
  selected?: boolean;
  onToggleSelect?: () => void;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <article
      data-testid="product-card"
      className={cn(
        'flex flex-col gap-2 rounded-lg border bg-card p-4 shadow-xs transition-colors',
        selected && 'border-primary ring-1 ring-primary',
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold leading-tight">
          {index !== undefined && <span className="mr-1 text-muted-foreground">{index}.</span>}
          {product.name}
        </h3>
        <span className="whitespace-nowrap font-semibold text-primary">
          {formatVnd(product.priceVnd, locale)}
        </span>
      </div>
      <p className="text-sm text-muted-foreground">
        {locale === 'vi' ? product.descriptionVi : product.descriptionEn}
      </p>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {product.wireless !== null && (
          <li className="flex items-center gap-1">
            {product.wireless ? (
              <Bluetooth className="size-3.5" aria-hidden />
            ) : (
              <Cable className="size-3.5" aria-hidden />
            )}
            {product.wireless ? t.store.wireless : t.store.wired}
          </li>
        )}
        {product.noiseCancelling && (
          <li className="flex items-center gap-1">
            <Volume2 className="size-3.5" aria-hidden />
            {t.store.noiseCancelling}
          </li>
        )}
        {product.batteryHours !== null && (
          <li className="flex items-center gap-1">
            <BatteryMedium className="size-3.5" aria-hidden />
            {t.store.hours(product.batteryHours)}
          </li>
        )}
      </ul>
      <div className="mt-auto flex items-center justify-between gap-2 pt-1">
        <StockBadge availability={product.availability} stock={product.stock} />
        {onToggleSelect && (
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              className="size-4 accent-[var(--primary)]"
              checked={selected ?? false}
              onChange={onToggleSelect}
              disabled={disabled}
            />
            {t.cards.selectToCompare}
          </label>
        )}
      </div>
    </article>
  );
}

export function ProductsCard({ data, actions }: { data: ProductList; actions: ChatActions }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string[]>([]);
  const toggle = (id: string) =>
    setSelected((s) =>
      s.includes(id) ? s.filter((x) => x !== id) : s.length >= 4 ? s : [...s, id],
    );
  return (
    <section data-testid="products-card" className="grid grid-cols-1 gap-3">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-muted-foreground">
          {t.store.productsFound(data.total)}
        </h3>
        {selected.length >= 2 && (
          <Button
            size="sm"
            variant="secondary"
            disabled={actions.disabled}
            onClick={() =>
              actions.sendAction?.(
                { type: 'compare_products', productIds: selected },
                t.cards.compareSelected(selected.length),
              )
            }
            data-testid="compare-button"
          >
            {t.cards.compareSelected(selected.length)}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {data.items.map((p, i) => (
          <ProductCard
            key={p.id}
            product={p}
            index={i + 1}
            selected={selected.includes(p.id)}
            onToggleSelect={() => toggle(p.id)}
            disabled={actions.disabled}
          />
        ))}
      </div>
    </section>
  );
}

export function ProductComparisonCard({ data }: { data: ProductComparison }) {
  const { t, locale } = useI18n();
  const lowest = Math.min(...data.products.map((p) => p.priceVnd));
  const yesNo = (value: boolean | null) =>
    value === null ? '—' : value ? t.store.yes : t.store.no;
  const rows: Array<{ label: string; cell: (p: Product) => React.ReactNode }> = [
    {
      label: t.store.price,
      cell: (p) => (
        <span className={p.priceVnd === lowest ? 'font-semibold text-success' : undefined}>
          {formatVnd(p.priceVnd, locale)}
        </span>
      ),
    },
    { label: t.store.stock, cell: (p) => <StockBadge {...p} /> },
    { label: t.store.wireless, cell: (p) => yesNo(p.wireless) },
    { label: t.store.noiseCancelling, cell: (p) => yesNo(p.noiseCancelling) },
    {
      label: t.store.battery,
      cell: (p) => (p.batteryHours === null ? '—' : t.store.hours(p.batteryHours)),
    },
    { label: t.store.weight, cell: (p) => `${p.weightGrams} g` },
    { label: t.store.warranty, cell: (p) => t.store.months(p.warrantyMonths) },
  ];
  return (
    <section data-testid="product-comparison-card" className="rounded-lg border bg-card">
      <h3 className="border-b px-4 py-3 font-semibold">{t.store.comparison}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t.store.comparison}</caption>
          <thead>
            <tr className="border-b bg-muted/50">
              <td className="px-3 py-2 sm:px-4" />
              {data.products.map((p) => (
                <th key={p.id} scope="col" className="px-3 py-2 text-left font-semibold sm:px-4">
                  {p.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b last:border-0">
                <th
                  scope="row"
                  className="px-3 py-2 text-left font-normal text-muted-foreground sm:px-4"
                >
                  {row.label}
                </th>
                {data.products.map((p) => (
                  <td key={p.id} className="px-3 py-2 sm:px-4">
                    {row.cell(p)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function StockCard({ data }: { data: Stock }) {
  const { t } = useI18n();
  return (
    <section data-testid="stock-card" className="rounded-lg border bg-card p-4">
      <h3 className="mb-2 text-sm font-semibold text-muted-foreground">{t.store.stock}</h3>
      <ul className="grid gap-2 text-sm">
        {data.items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3">
            <span className="font-medium">{item.name}</span>
            <StockBadge availability={item.availability} stock={item.stock} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const STATUS_ICON = { PROCESSING: PackageOpen, SHIPPED: Truck, DELIVERED: PackageCheck } as const;

export function OrderCard({
  order,
  index,
  disabled,
  onTrack,
  onReturn,
}: {
  order: Order;
  index?: number;
  disabled?: boolean;
  onTrack?: () => void;
  onReturn?: (item: Order['items'][number]) => void;
}) {
  const { t, locale } = useI18n();
  const Icon = STATUS_ICON[order.status];
  return (
    <article
      data-testid="order-card"
      className="grid grid-cols-1 gap-3 rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-semibold">
          {index !== undefined && <span className="text-muted-foreground">{index}.</span>}
          <span className="font-mono text-sm">{order.reference}</span>
        </h3>
        <Badge variant={order.status === 'SHIPPED' ? 'default' : 'secondary'} className="gap-1">
          <Icon aria-hidden />
          {t.store.orderStatus[order.status]}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">
        {t.store.placed} {formatDateTime(order.placedAt, locale)}
        {order.estimatedDelivery &&
          ` · ${t.store.estimated} ${formatLocalDate(order.estimatedDelivery, locale)}`}
        {order.deliveredAt &&
          ` · ${t.store.delivered} ${formatDateTime(order.deliveredAt, locale)}`}
      </p>
      {order.status !== 'DELIVERED' && (
        <p className="text-sm">
          {locale === 'vi' ? order.lastUpdateVi : order.lastUpdateEn}
          {order.carrier && <span className="text-muted-foreground"> · {order.carrier}</span>}
        </p>
      )}
      <ul className="grid grid-cols-1 gap-2 border-t pt-3 text-sm">
        {order.items.map((item) => (
          <li key={item.productId} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">
              {item.quantity} × {item.productName}
            </span>
            <span className="text-muted-foreground">{formatVnd(item.unitPriceVnd, locale)}</span>
            <span className="ml-auto">
              {item.returnReference ? (
                <Badge variant="outline" data-testid="return-reference">
                  {t.store.returnRequested} {item.returnReference}
                </Badge>
              ) : item.returnEligibility === 'eligible' && onReturn ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onReturn(item)}
                  aria-label={`${t.store.returnItem}: ${item.productName}, ${order.reference}`}
                  data-testid="return-button"
                >
                  {t.store.returnItem}
                </Button>
              ) : (
                <span className="text-xs text-muted-foreground">
                  {item.returnEligibility === 'window_closed'
                    ? t.store.windowClosed(formatLocalDate(order.returnBy!, locale))
                    : ''}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {onTrack && (
        <div>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={onTrack}
            aria-label={`${t.store.track}: ${order.reference}`}
            data-testid="track-button"
          >
            <Truck aria-hidden />
            {t.store.track}
          </Button>
        </div>
      )}
    </article>
  );
}

/** Orders in the chat: buttons continue the conversation instead of changing anything. */
export function OrdersCard({
  data: { purpose, items },
  actions,
}: {
  data: OrderList;
  actions: ChatActions;
}) {
  const { t } = useI18n();
  return (
    <section
      data-testid="orders-card"
      aria-label={t.store.orders}
      className="grid grid-cols-1 gap-3"
    >
      {items.map((order, i) => (
        <ChatOrder
          key={order.reference}
          order={order}
          actions={actions}
          index={i + 1}
          canTrack={purpose !== 'return'}
          canReturn={purpose !== 'track'}
        />
      ))}
    </section>
  );
}

export function ChatOrder({
  order,
  actions,
  index,
  canTrack = false,
  canReturn = true,
}: {
  order: Order;
  actions: ChatActions;
  index?: number;
  canTrack?: boolean;
  canReturn?: boolean;
}) {
  const { t } = useI18n();
  const { reference } = order;
  return (
    <OrderCard
      order={order}
      index={index}
      disabled={actions.disabled}
      onTrack={
        canTrack
          ? () =>
              actions.sendAction?.(
                { type: 'track_order', reference },
                `${t.store.track}: ${reference}`,
              )
          : undefined
      }
      onReturn={
        canReturn
          ? ({ productId, productName }) =>
              actions.sendAction?.(
                { type: 'return_order', reference, productId },
                `${t.store.returnItem}: ${productName} (${reference})`,
              )
          : undefined
      }
    />
  );
}
