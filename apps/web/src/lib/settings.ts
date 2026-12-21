const OUTAGE_KEY = 'cg_simulate_outage';

export function readSimulateOutage(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(OUTAGE_KEY) === '1';
}

export function writeSimulateOutage(value: boolean): void {
  if (value) window.localStorage.setItem(OUTAGE_KEY, '1');
  else window.localStorage.removeItem(OUTAGE_KEY);
}
