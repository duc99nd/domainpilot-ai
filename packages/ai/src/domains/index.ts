import type { Database } from '@careguide/database';
import {
  BookingService,
  DirectoryService,
  OrderService,
  ProductService,
  ProviderSearchService,
} from '@careguide/domain';
import { DomainRegistry } from '../agent/domain.js';
import { createHealthcareDomain } from './healthcare/index.js';
import { createStoreDomain } from './store/index.js';

export { MESSAGES as HEALTHCARE_MESSAGES } from './healthcare/templates.js';
export { MESSAGES as STORE_MESSAGES } from './store/templates.js';
export { createHealthcareDomain, createStoreDomain };

/** Every assistant this server offers. A new domain is added to this list. */
export function createDomainRegistry(db: Database): DomainRegistry {
  return new DomainRegistry([
    createHealthcareDomain({
      db,
      search: new ProviderSearchService(db),
      directory: new DirectoryService(db),
      booking: new BookingService(db),
    }),
    createStoreDomain({ db, products: new ProductService(db), orders: new OrderService(db) }),
  ]);
}
