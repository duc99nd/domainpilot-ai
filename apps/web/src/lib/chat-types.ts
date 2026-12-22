import type { UIMessage } from 'ai';
import type {
  AppointmentView,
  ChatAction,
  Citation,
  ClinicSummary,
  ConfirmActionResult,
  Comparison,
  ConfirmationSummary,
  DomainId,
  ProviderDetails,
  ProviderSummary,
  ResponseMeta,
  SearchCriteria,
  SlotView,
  StatusStep,
} from '@careguide/shared';

export interface ProvidersCardData {
  criteria: SearchCriteria;
  total: number;
  items: ProviderSummary[];
}

export interface SlotsCardData {
  provider: ProviderDetails;
  date: string | null;
  timeOfDay: string | null;
  slots: SlotView[];
  dates: string[];
  rescheduleAppointmentId: string | null;
}

export interface NoticeData {
  kind: 'degraded' | 'emergency' | 'scope' | 'limit' | 'injection';
  message: string;
}

export type CareDataTypes = {
  providers: ProvidersCardData;
  slots: SlotsCardData;
  comparison: Comparison;
  citations: Citation[];
  confirmation: ConfirmationSummary;
  /** Written by the API after the user confirms; appears when a conversation is reloaded. */
  appointment: ConfirmActionResult;
  appointments: { scope: string; purpose?: string; items: AppointmentView[] };
  provider: ProviderDetails;
  clinics: { filter: unknown; items: ClinicSummary[] };
  suggestions: { items: string[] };
  notice: NoticeData;
  status: { step: StatusStep };
  action: ChatAction;
};

export type CareMetadata = Partial<ResponseMeta> & { messageId?: string; action?: ChatAction };
export type CareMessage = UIMessage<CareMetadata, CareDataTypes>;

/** Callbacks a card can use to continue the conversation. */
export interface ChatActions {
  domain: DomainId;
  conversationId?: string;
  sendText?: (text: string) => void;
  sendAction?: (action: ChatAction, label: string) => void;
  disabled?: boolean;
}
