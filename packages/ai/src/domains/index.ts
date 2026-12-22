import type { Database } from '@careguide/database';
import { BookingService, DirectoryService, ProviderSearchService } from '@careguide/domain';
import { DomainRegistry } from '../agent/domain.js';
import { createHealthcareDomain } from './healthcare/index.js';

export { MESSAGES as HEALTHCARE_MESSAGES } from './healthcare/templates.js';
export { createHealthcareDomain };

/** Every assistant this server offers. A new domain is added to this list. */
export function createDomainRegistry(db: Database): DomainRegistry {
  return new DomainRegistry([
    createHealthcareDomain({
      db,
      search: new ProviderSearchService(db),
      directory: new DirectoryService(db),
      booking: new BookingService(db),
    }),
  ]);
}
