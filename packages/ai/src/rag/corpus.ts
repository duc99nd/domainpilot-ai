import type { DomainId } from '@careguide/shared';

/**
 * Accent-folded keyword vocabulary of each domain's documents. Synonyms bridge the two
 * languages without a model; keys and values are already folded.
 */
export interface CorpusVocabulary {
  synonyms: Readonly<Record<string, readonly string[]>>;
  /**
   * Words found in nearly every document ("clinic", "bác sĩ"). Postgres FTS has no IDF
   * weighting, so leaving them in lets generic chunks outrank specific ones.
   */
  stopwords: ReadonlySet<string>;
}

const healthcare: CorpusVocabulary = {
  synonyms: {
    parking: ['gui', 'xe', 'do'],
    gui: ['parking'],
    'do xe': ['parking', 'gui'],
    'gui xe': ['parking'],
    payment: ['thanh', 'toan'],
    pay: ['payment', 'thanh', 'toan'],
    'thanh toan': ['payment'],
    insurance: ['bao', 'hiem'],
    'bao hiem': ['insurance'],
    documents: ['giay', 'to', 'mang', 'theo'],
    bring: ['mang', 'theo', 'documents'],
    'giay to': ['documents'],
    cancel: ['huy', 'cancellation'],
    cancellation: ['huy', 'cancel'],
    huy: ['cancel', 'cancellation'],
    reschedule: ['doi', 'lich', 'rescheduling'],
    'doi lich': ['reschedule', 'rescheduling'],
    wheelchair: ['xe', 'lan', 'accessibility'],
    'xe lan': ['wheelchair', 'tiep', 'can'],
    accessible: ['accessibility', 'tiep', 'can'],
    hours: ['gio', 'mo', 'cua', 'opening'],
    open: ['opening', 'gio', 'mo', 'cua'],
    'gio mo cua': ['opening', 'hours'],
    'mo cua': ['opening', 'hours'],
    'gio lam viec': ['opening', 'hours', 'mo', 'cua'],
    video: ['truc', 'tuyen', 'online'],
    online: ['video', 'truc', 'tuyen'],
    facilities: ['tien', 'ich'],
    'tien ich': ['facilities'],
    privacy: ['rieng', 'tu', 'retention'],
    keep: ['kept', 'stored', 'retention', 'luu'],
    history: ['conversation', 'conversations', 'chat'],
    luu: ['kept', 'stored', 'retention'],
    card: ['the'],
  },
  stopwords: new Set([
    'phong',
    'kham',
    'clinic',
    'bac',
    'si',
    'doctor',
    'benh',
    'vien',
    'demo',
    'careguide',
  ]),
};

const store: CorpusVocabulary = {
  synonyms: {
    return: ['tra', 'returns'],
    returns: ['tra', 'return'],
    refund: ['hoan', 'tien'],
    'tra hang': ['return', 'returns'],
    'doi tra': ['return', 'returns'],
    'hoan tien': ['refund'],
    unopened: ['nguyen', 'seal', 'sealed'],
    opened: ['mo', 'seal'],
    'chua mo': ['unopened', 'sealed'],
    'nguyen seal': ['unopened', 'sealed'],
    'da mo': ['opened'],
    shipping: ['giao', 'delivery'],
    ship: ['giao', 'shipping', 'delivery'],
    delivery: ['giao', 'shipping'],
    'giao hang': ['shipping', 'delivery'],
    'van chuyen': ['shipping', 'delivery', 'giao'],
    warranty: ['bao', 'hanh'],
    'bao hanh': ['warranty'],
    payment: ['thanh', 'toan'],
    pay: ['payment', 'thanh', 'toan'],
    'thanh toan': ['payment'],
    fee: ['phi'],
    cost: ['phi', 'fee'],
    'mien phi': ['free'],
  },
  // Every store document is a policy, so the word itself says nothing about the topic.
  stopwords: new Set([
    'cobalt',
    'lane',
    'shop',
    'store',
    'cua',
    'hang',
    'demo',
    'product',
    'chinh',
    'sach',
    'policy',
    'policies',
  ]),
};

export const CORPORA = { healthcare, store } as const satisfies Record<DomainId, CorpusVocabulary>;
