/** Injection tokens. Plain TypeScript services are registered by token so DI
 * does not depend on emitted decorator metadata for them. */
export const CONFIG = Symbol('CONFIG');
export const DATABASE = Symbol('DATABASE');
export const BOOKING = Symbol('BOOKING');
export const PRODUCTS = Symbol('PRODUCTS');
export const ORDERS = Symbol('ORDERS');
export const DIRECTORY = Symbol('DIRECTORY');
export const SEARCH = Symbol('SEARCH');
export const USERS = Symbol('USERS');
export const KNOWLEDGE = Symbol('KNOWLEDGE');
export const AGENT = Symbol('AGENT');
export const ACCESS = Symbol('ACCESS');
export const RATE_LIMITER = Symbol('RATE_LIMITER');
