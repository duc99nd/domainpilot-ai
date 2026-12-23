import type { AiConnectionInfo, AiErrorCode, AiMode } from '@careguide/shared';

type Reset = NonNullable<AiConnectionInfo['credentialLimit']>['reset'];

const usd = (value: number) => `$${value.toFixed(value !== 0 && value < 0.01 ? 5 : 2)}`;
/** A price per million tokens: 0.125 must not be shown as 0.13. */
const rate = (value: number) => `$${value.toFixed(3).replace(/0$/, '')}`;

/** Texts of the AI modes. Kept apart from the rest because they talk about money and keys. */
const en = {
  title: 'AI modes',
  intro:
    'Choose who pays for the language model. Every mode works for both assistants. Enter fictional data only.',
  modes: {
    demo: {
      name: 'Demo',
      payer: 'Nobody pays',
      description: 'Fixed rules answer. No request leaves this server.',
    },
    sponsored: {
      name: 'Live AI',
      payer: 'The site owner pays',
      description: 'A language model answers. You need an invitation, but no key of your own.',
    },
    byok: {
      name: 'Your own key',
      payer: 'You pay',
      description:
        'A language model answers through your own provider account. No invitation needed.',
    },
  } satisfies Record<AiMode, { name: string; payer: string; description: string }>,
  model: 'Model',
  active: 'In use',
  use: 'Use in chat',
  openChat: 'Open the chat',
  settingsLink: 'AI settings',
  loadFailed: 'The AI modes could not be loaded. The demo still works.',
  reload: 'Try again',
  switcher: {
    label: (mode: string) => `AI mode: ${mode}. Change`,
    title: 'Choose the AI mode',
    hint: 'Another mode starts a new conversation. Earlier messages are not passed on.',
    apply: 'Use this mode',
  },
  turnsLeft: (n: number) => `${n} free AI turn${n === 1 ? '' : 's'} remaining`,
  timeLeft: (time: string) => `${time} left`,
  requestsLeft: (n: number) => `${n} request${n === 1 ? '' : 's'} left`,
  invitation: {
    label: 'Invitation code',
    before: (turns: number, minutes: number) =>
      `You get ${turns} AI turns. The time of ${minutes} minutes starts when you press the button, not before.`,
    turn: 'One message is one turn, however many requests it needs. A reply that you stop or that fails after it was sent still counts.',
    redeem: (minutes: number) => `Start ${minutes} minutes`,
  },
  exhausted: 'All turns of this invitation are used.',
  continueDemo: 'Continue in Demo',
  useOwnKey: 'Use my own key',
  newChat: 'Start a new conversation',
  human: 'Please confirm that you are human. This check is made by Cloudflare.',
  humanFailed: 'The check could not be loaded. Allow challenges.cloudflare.com and try again.',
  byok: {
    before: 'Before you connect',
    facts: [
      'The server of this site keeps the credential in its memory while you are connected, for 30 minutes at most. It is not saved, and it is never sent back to your browser.',
      'The provider receives your messages and matching passages of the demo documents.',
      'The provider can charge your account. This site limits only its own requests, not other uses of your account.',
      'Use a separate credential with a low limit that you can revoke.',
    ],
    provider: 'Provider',
    method: 'Connection',
    oauth: (provider: string) => `Sign in at ${provider}`,
    manual: 'Paste a key',
    key: 'API key',
    showKey: 'Show the key',
    hideKey: 'Hide the key',
    keyHint: 'The field is emptied as soon as you connect.',
    connect: 'Connect',
    connectNote: 'Connecting is free: no model is called.',
    connected: 'Connected. Nothing has been charged. Choose a model and a limit to continue.',
    failed: 'The sign-in did not work. Nothing was connected.',
    consentTitle: 'Allow paid requests',
    consentAgain: 'Change the model or the limit',
    price: (input: number, output: number) =>
      `${rate(input)} per million input tokens, ${rate(output)} per million output tokens`,
    reviewed: (date: string) => `Prices checked on ${date}.`,
    priceSource: 'Price list',
    limit: 'Highest amount for this connection, in US dollars',
    limitHint: (max: number) => `Between 0 and ${max}. With 0, nothing is sent.`,
    accept: (provider: string) => `I agree that ${provider} charges my account up to this amount.`,
    allow: 'Allow paid requests',
    test: 'Test connection',
    testOk:
      'The provider accepts the credential. This free check does not call a model, so it says nothing about its answers.',
    disconnect: 'Disconnect and clear key',
    disconnected:
      'Disconnected. This server has dropped the credential. It stays valid at the provider until you revoke it there.',
    revoke: (provider: string) => `Revoke it at ${provider}`,
    credentialLimit: (limit: number, left: number, reset: Reset) =>
      `Limit at the provider: ${usd(limit)}${{ daily: ' per day', weekly: ' per week', monthly: ' per month', none: '' }[reset ?? 'none']}, ${usd(left)} left.`,
    noCredentialLimit:
      'The provider states no spending limit for this credential. Only the limit on this page applies.',
    blocked: 'This connection has ended. Disconnect it, then connect again if you want to go on.',
    idle: (time: string) => `Expires in ${time} without use`,
    usage: 'Usage of this connection',
    requestsLabel: 'Requests',
    amount: 'Amount',
    requests: (used: number, limit: number) => `${used} of ${limit} requests`,
    spent: (used: number, limit: number) => `${usd(used)} of ${usd(limit)}`,
    spentHint: 'Reported by the provider, or calculated from its price list.',
    unknownCalls: (n: number) =>
      `${n} request${n === 1 ? '' : 's'} without a reported cost, counted with the highest possible amount`,
    tokens: 'Tokens in / out',
    unknown: 'unknown',
    daily: (n: number) => `At most ${n} requests per day over all your connections.`,
  },
  turn: {
    payer: { none: 'Free', owner: 'Paid by the site owner', visitor: 'Paid by you' },
    calls: (n: number) => `${n} model request${n === 1 ? '' : 's'}`,
    cost: usd,
    unknownCost: 'cost unknown',
    unknownTokens: 'tokens unknown',
  },
  regenerate: {
    sponsored: 'New answer (uses a turn)',
    byok: 'New answer (you pay again)',
  },
  readOnly: (mode: string) =>
    `This conversation was held in the mode “${mode}”. You can read it here; new messages need a new conversation.`,
  errors: {
    AI_MODE_DISABLED: 'This mode is not switched on for this site.',
    AI_PAUSED: 'This mode is paused. Please try again later or use the demo.',
    AI_STORE_UNAVAILABLE:
      'The server cannot count usage right now, so nothing was sent to a model. Try again in a moment.',
    AI_BUSY: 'Too many conversations are running. Please try again in a moment.',
    AI_TURN_IN_PROGRESS: 'Your previous message is still being answered.',
    AI_TURN_DUPLICATE: 'This message has already been sent.',
    AI_TURN_KEY_REUSED: 'This message has already been sent with other content.',
    AI_CONVERSATION_MODE: 'This conversation belongs to another mode, model or connection.',
    AI_RATE_LIMITED: 'Too many attempts. Please wait a moment.',
    AI_VERIFICATION_FAILED: 'The check that you are human failed. Please repeat it.',
    AI_CSRF: 'This page is out of date. Please reload it.',
    INVITATION_INVALID: 'This code is not valid. It may be mistyped, used or expired.',
    INVITATION_UNAVAILABLE:
      'No capacity for a new invitation right now. Your code is not used up; try again later.',
    GRANT_REQUIRED: 'Enter an invitation code first.',
    GRANT_EXPIRED: 'The time of your invitation is over.',
    GRANT_EXHAUSTED: 'All turns of this invitation are used.',
    SPONSOR_LIMIT: 'The limit of the site owner has been reached. Please use another mode.',
    BYOK_NOT_CONNECTED: 'You are not connected. A connection also ends after a pause or a restart.',
    BYOK_CONSENT_REQUIRED: 'Choose a model and allow paid requests first.',
    BYOK_LIMIT: 'The number of requests for this connection or this day is used up.',
    BYOK_SPENDING_LIMIT: 'The amount that you allowed is not enough for another request.',
    BYOK_CREDENTIAL_REJECTED:
      'The provider does not accept this credential. This server has dropped it.',
    BYOK_PROVIDER_LIMIT:
      'The key needs a spending limit at the provider with enough left for this amount. Raise it there, or allow less here.',
    BYOK_COST_UNKNOWN:
      'A request ended without a reported cost and is counted with the highest possible amount. Check it, then allow paid requests again.',
    BYOK_COST_UNEXPECTED:
      'The provider reported a cost, a size or a model that this site did not expect. No further request is sent with this connection.',
    BYOK_OAUTH_FAILED: 'The sign-in did not work. Nothing was connected.',
    BYOK_METHOD_UNAVAILABLE: 'This provider, model or connection is not available here.',
    PROVIDER_UNREACHABLE:
      'The provider did not answer completely. The request may still have been charged; it is not repeated automatically.',
    PROMPT_TOO_LARGE: 'This message is too long for the model.',
  } satisfies Record<AiErrorCode, string>,
};

const vi: typeof en = {
  title: 'Chế độ AI',
  intro:
    'Chọn bên trả tiền cho mô hình ngôn ngữ. Chế độ nào cũng dùng được với cả hai trợ lý. Chỉ nhập dữ liệu hư cấu.',
  modes: {
    demo: {
      name: 'Demo',
      payer: 'Không ai trả tiền',
      description: 'Trả lời bằng quy tắc cố định. Không có yêu cầu nào rời máy chủ này.',
    },
    sponsored: {
      name: 'AI trực tiếp',
      payer: 'Chủ trang trả tiền',
      description: 'Mô hình ngôn ngữ trả lời. Bạn cần mã mời, không cần khóa riêng.',
    },
    byok: {
      name: 'Khóa của bạn',
      payer: 'Bạn trả tiền',
      description:
        'Mô hình ngôn ngữ trả lời qua tài khoản nhà cung cấp của chính bạn. Không cần mã mời.',
    },
  },
  model: 'Mô hình',
  active: 'Đang dùng',
  use: 'Dùng trong chat',
  openChat: 'Mở chat',
  settingsLink: 'Cài đặt AI',
  loadFailed: 'Không tải được các chế độ AI. Bản demo vẫn hoạt động.',
  reload: 'Thử lại',
  switcher: {
    label: (mode) => `Chế độ AI: ${mode}. Thay đổi`,
    title: 'Chọn chế độ AI',
    hint: 'Đổi chế độ sẽ mở cuộc trò chuyện mới. Tin nhắn cũ không được chuyển sang.',
    apply: 'Dùng chế độ này',
  },
  turnsLeft: (n) => `Còn ${n} lượt AI miễn phí`,
  timeLeft: (time) => `còn ${time}`,
  requestsLeft: (n) => `còn ${n} yêu cầu`,
  invitation: {
    label: 'Mã mời',
    before: (turns, minutes) =>
      `Bạn có ${turns} lượt AI. Thời gian ${minutes} phút chỉ bắt đầu khi bạn bấm nút.`,
    turn: 'Mỗi tin nhắn là một lượt, dù cần bao nhiêu yêu cầu. Câu trả lời bị bạn dừng hoặc bị lỗi sau khi đã gửi vẫn tính lượt.',
    redeem: (minutes) => `Bắt đầu ${minutes} phút`,
  },
  exhausted: 'Mã mời này đã hết lượt.',
  continueDemo: 'Tiếp tục với Demo',
  useOwnKey: 'Dùng khóa của tôi',
  newChat: 'Mở cuộc trò chuyện mới',
  human: 'Hãy xác nhận bạn là người thật. Cloudflare thực hiện bước kiểm tra này.',
  humanFailed: 'Không tải được bước kiểm tra. Hãy cho phép challenges.cloudflare.com rồi thử lại.',
  byok: {
    before: 'Trước khi kết nối',
    facts: [
      'Máy chủ của trang này giữ khóa trong bộ nhớ khi bạn đang kết nối, tối đa 30 phút. Khóa không được lưu lại và không bao giờ gửi ngược về trình duyệt.',
      'Nhà cung cấp nhận tin nhắn của bạn và các đoạn tài liệu demo liên quan.',
      'Nhà cung cấp có thể tính tiền vào tài khoản của bạn. Trang này chỉ giới hạn yêu cầu của chính nó, không giới hạn các cách dùng khác của tài khoản.',
      'Hãy dùng một khóa riêng, hạn mức thấp và thu hồi được.',
    ],
    provider: 'Nhà cung cấp',
    method: 'Cách kết nối',
    oauth: (provider) => `Đăng nhập tại ${provider}`,
    manual: 'Dán khóa',
    key: 'Khóa API',
    showKey: 'Hiện khóa',
    hideKey: 'Ẩn khóa',
    keyHint: 'Ô này được xóa ngay khi bạn kết nối.',
    connect: 'Kết nối',
    connectNote: 'Kết nối không mất tiền: không có mô hình nào được gọi.',
    connected: 'Đã kết nối, chưa phát sinh chi phí. Hãy chọn mô hình và hạn mức để tiếp tục.',
    failed: 'Đăng nhập không thành công. Chưa có kết nối nào.',
    consentTitle: 'Cho phép yêu cầu trả phí',
    consentAgain: 'Đổi mô hình hoặc hạn mức',
    price: (input, output) =>
      `${rate(input)} mỗi triệu token đầu vào, ${rate(output)} mỗi triệu token đầu ra`,
    reviewed: (date) => `Giá được kiểm tra ngày ${date}.`,
    priceSource: 'Bảng giá',
    limit: 'Số tiền tối đa cho kết nối này, tính bằng đô la Mỹ',
    limitHint: (max) => `Từ 0 đến ${max}. Nếu để 0 thì không gửi gì.`,
    accept: (provider) => `Tôi đồng ý để ${provider} tính tiền tài khoản của tôi đến mức này.`,
    allow: 'Cho phép yêu cầu trả phí',
    test: 'Kiểm tra kết nối',
    testOk:
      'Nhà cung cấp chấp nhận khóa này. Bước kiểm tra miễn phí này không gọi mô hình nên không nói gì về chất lượng trả lời.',
    disconnect: 'Ngắt kết nối và xóa khóa',
    disconnected:
      'Đã ngắt kết nối. Máy chủ này đã bỏ khóa. Khóa vẫn còn hiệu lực ở nhà cung cấp cho đến khi bạn thu hồi tại đó.',
    revoke: (provider) => `Thu hồi tại ${provider}`,
    credentialLimit: (limit, left, reset) =>
      `Hạn mức tại nhà cung cấp: ${usd(limit)}${{ daily: ' mỗi ngày', weekly: ' mỗi tuần', monthly: ' mỗi tháng', none: '' }[reset ?? 'none']}, còn ${usd(left)}.`,
    noCredentialLimit:
      'Nhà cung cấp không báo hạn mức chi tiêu cho khóa này. Chỉ có hạn mức trên trang này được áp dụng.',
    blocked: 'Kết nối này đã dừng. Hãy ngắt kết nối rồi kết nối lại nếu bạn muốn dùng tiếp.',
    idle: (time) => `Hết hạn sau ${time} nếu không dùng`,
    usage: 'Mức dùng của kết nối này',
    requestsLabel: 'Yêu cầu',
    amount: 'Số tiền',
    requests: (used, limit) => `${used} trên ${limit} yêu cầu`,
    spent: (used, limit) => `${usd(used)} trên ${usd(limit)}`,
    spentHint: 'Theo báo cáo của nhà cung cấp hoặc tính từ bảng giá.',
    unknownCalls: (n) => `${n} yêu cầu không có chi phí báo về, được tính ở mức cao nhất có thể`,
    tokens: 'Token vào / ra',
    unknown: 'không rõ',
    daily: (n) => `Tối đa ${n} yêu cầu mỗi ngày trên tất cả kết nối của bạn.`,
  },
  turn: {
    payer: { none: 'Miễn phí', owner: 'Chủ trang trả tiền', visitor: 'Bạn trả tiền' },
    calls: (n) => `${n} yêu cầu tới mô hình`,
    cost: usd,
    unknownCost: 'không rõ chi phí',
    unknownTokens: 'không rõ số token',
  },
  regenerate: {
    sponsored: 'Trả lời lại (tốn một lượt)',
    byok: 'Trả lời lại (bạn trả thêm tiền)',
  },
  readOnly: (mode) =>
    `Cuộc trò chuyện này diễn ra ở chế độ “${mode}”. Bạn vẫn đọc được; muốn nhắn tiếp cần mở cuộc trò chuyện mới.`,
  errors: {
    AI_MODE_DISABLED: 'Trang này chưa bật chế độ này.',
    AI_PAUSED: 'Chế độ này đang tạm dừng. Hãy thử lại sau hoặc dùng bản demo.',
    AI_STORE_UNAVAILABLE:
      'Máy chủ hiện không ghi được lượt dùng nên không gửi gì tới mô hình. Hãy thử lại sau ít phút.',
    AI_BUSY: 'Đang có quá nhiều cuộc trò chuyện. Hãy thử lại sau giây lát.',
    AI_TURN_IN_PROGRESS: 'Tin nhắn trước của bạn vẫn đang được trả lời.',
    AI_TURN_DUPLICATE: 'Tin nhắn này đã được gửi rồi.',
    AI_TURN_KEY_REUSED: 'Tin nhắn này đã được gửi với nội dung khác.',
    AI_CONVERSATION_MODE: 'Cuộc trò chuyện này thuộc chế độ, mô hình hoặc kết nối khác.',
    AI_RATE_LIMITED: 'Bạn thử quá nhiều lần. Hãy đợi một chút.',
    AI_VERIFICATION_FAILED: 'Bước xác nhận người thật không thành công. Hãy làm lại.',
    AI_CSRF: 'Trang này đã cũ. Hãy tải lại.',
    INVITATION_INVALID: 'Mã không hợp lệ. Có thể mã bị gõ sai, đã dùng hoặc hết hạn.',
    INVITATION_UNAVAILABLE:
      'Hiện không đủ hạn mức cho một lời mời mới. Mã của bạn chưa bị dùng; hãy thử lại sau.',
    GRANT_REQUIRED: 'Hãy nhập mã mời trước.',
    GRANT_EXPIRED: 'Mã mời của bạn đã hết thời gian.',
    GRANT_EXHAUSTED: 'Mã mời này đã hết lượt.',
    SPONSOR_LIMIT: 'Đã chạm hạn mức của chủ trang. Hãy dùng chế độ khác.',
    BYOK_NOT_CONNECTED:
      'Bạn chưa kết nối. Kết nối cũng kết thúc khi bỏ không một lúc hoặc khi máy chủ khởi động lại.',
    BYOK_CONSENT_REQUIRED: 'Hãy chọn mô hình và cho phép yêu cầu trả phí trước.',
    BYOK_LIMIT: 'Đã hết số yêu cầu của kết nối này hoặc của hôm nay.',
    BYOK_SPENDING_LIMIT: 'Số tiền bạn cho phép không đủ cho một yêu cầu nữa.',
    BYOK_CREDENTIAL_REJECTED: 'Nhà cung cấp không chấp nhận khóa này. Máy chủ đã bỏ khóa.',
    BYOK_PROVIDER_LIMIT:
      'Khóa cần có hạn mức chi tiêu tại nhà cung cấp và còn đủ cho số tiền này. Hãy tăng hạn mức ở đó hoặc cho phép ít hơn ở đây.',
    BYOK_COST_UNKNOWN:
      'Một yêu cầu kết thúc mà không báo chi phí nên được tính ở mức cao nhất có thể. Hãy kiểm tra rồi cho phép yêu cầu trả phí lại.',
    BYOK_COST_UNEXPECTED:
      'Nhà cung cấp báo chi phí, độ dài hoặc mô hình ngoài dự kiến. Kết nối này sẽ không gửi thêm yêu cầu nào.',
    BYOK_OAUTH_FAILED: 'Đăng nhập không thành công. Chưa có kết nối nào.',
    BYOK_METHOD_UNAVAILABLE: 'Nhà cung cấp, mô hình hoặc cách kết nối này không dùng được ở đây.',
    PROVIDER_UNREACHABLE:
      'Nhà cung cấp không trả lời trọn vẹn. Yêu cầu vẫn có thể bị tính tiền; hệ thống không tự gửi lại.',
    PROMPT_TOO_LARGE: 'Tin nhắn này quá dài đối với mô hình.',
  },
};

export const aiTexts = { en, vi };
