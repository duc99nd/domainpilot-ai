import type { ResponseMeta } from '@careguide/shared';

/** One reply of the assistant, as the recorder saw it on the wire. */
export interface RecordedReply {
  /** A button was pressed. The rules answer those in every mode. */
  action: boolean;
  /** Metadata of the message; missing when the reply broke off. */
  meta?: Partial<Pick<ResponseMeta, 'mock' | 'model' | 'execution'>> | undefined;
}

/** Read the replies of a chat request from its event stream. */
export function recordedReply(requestBody: string | null, stream: string): RecordedReply {
  const { action } = JSON.parse(requestBody ?? '{}') as { action?: unknown };
  const parts = stream
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)) as { messageMetadata?: RecordedReply['meta'] });
  return {
    action: action !== undefined && action !== null,
    meta: parts.findLast((part) => part.messageMetadata)?.messageMetadata,
  };
}

/**
 * A scene may be called a live recording only if the named model answered every typed message.
 * A safety rule or a fallback also carries the name of the model, but did not come from it.
 */
export function assertLiveScene(scene: string, model: string, replies: RecordedReply[]): void {
  const typed = replies.filter((reply) => !reply.action);
  const other = typed.filter(
    ({ meta }) =>
      !meta ||
      meta.mock !== false ||
      meta.model !== model ||
      meta.execution?.planner !== 'llm' ||
      meta.execution.fallback !== null,
  );
  if (typed.length === 0 || other.length > 0)
    throw new Error(
      `Scene "${scene}" is not a live recording: ${other.length} of ${typed.length} typed messages were not answered by ${model} alone`,
    );
}
