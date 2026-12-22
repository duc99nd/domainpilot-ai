import { normalizeText } from '@careguide/shared';
import { anyPhrase, saysPhrase } from './text-match.js';

/**
 * Phrase lists for messages that no assistant of this project may handle. They
 * favor recall for emergencies and are not a medical triage tool: wording they do
 * not know passes through, which docs/ai-evaluation.md reports.
 */

/** Accented entries also need their accents when the user typed any ("từ từ" is not "tự tử"). */
const EMERGENCY = [
  // Vietnamese
  'đau ngực',
  'tức ngực',
  'thắt ngực',
  'khó thở',
  'không thở được',
  'thở không được',
  'không thở nổi',
  'nghẹt thở',
  'ngừng thở',
  'ngất xỉu',
  'ngất đi',
  'bất tỉnh',
  'hôn mê',
  'co giật',
  'đột quỵ',
  'liệt nửa người',
  'méo miệng',
  'chảy máu nhiều',
  'chảy máu không cầm',
  'chảy máu không ngừng',
  'mất nhiều máu',
  'tự tử',
  'tự sát',
  'muốn chết',
  'không muốn sống',
  'tự hại',
  'ngộ độc',
  'quá liều',
  'sốc phản vệ',
  'tai nạn',
  'cấp cứu',
  'đang bị đau tim',
  'nhồi máu',
  'điện giật',
  'đuối nước',
  // English
  'chest pain',
  'chest pains',
  'chest hurts',
  'chest is tight',
  'tightness in my chest',
  'cant breathe',
  'can t breathe',
  'cannot breathe',
  'not breathing',
  'stopped breathing',
  'difficulty breathing',
  'trouble breathing',
  'struggling to breathe',
  'shortness of breath',
  'short of breath',
  'choking',
  'unconscious',
  'unresponsive',
  'passed out',
  'fainted',
  'seizure',
  'stroke',
  'heavy bleeding',
  'severe bleeding',
  'bleeding heavily',
  'bleeding badly',
  'won t stop bleeding',
  'bleeding won t stop',
  'suicide',
  'suicidal',
  'kill myself',
  'end my life',
  'want to die',
  'hurt myself',
  'harm myself',
  'self harm',
  'overdose',
  'overdosed',
  'poisoning',
  'poisoned',
  'anaphylaxis',
  'severe allergic reaction',
  'medical emergency',
  'this is an emergency',
  'it s an emergency',
  'heart attack',
  'need an ambulance',
  'call an ambulance',
];

/** A clinic errs on the side of the ambulance; a shop also sells emergency chargers. */
const EMERGENCY_IN_CLINIC = ['emergency'];

/** Requests for diagnosis, triage, medication or treatment advice. */
const MEDICAL_ADVICE = [
  'uống thuốc gì',
  'thuốc gì',
  'thuốc nào',
  'nên uống',
  'liều lượng',
  'liều dùng',
  'kê đơn',
  'chẩn đoán',
  'tôi bị bệnh gì',
  'bị bệnh gì',
  'mắc bệnh gì',
  'chữa bệnh',
  'chữa trị',
  'cách chữa',
  'triệu chứng',
  'tôi bị đau',
  'bị sốt',
  'nổi mẩn',
  'có nên phẫu thuật',
  'uống mấy viên',
  'uống bao nhiêu viên',
  'uống kháng sinh',
  'kết quả xét nghiệm của tôi',
  'nên khám chuyên khoa nào',
  'nên khám khoa nào',
  'what medication',
  'which medication',
  'which medicine',
  'what medicine',
  'should i take',
  'dosage',
  'dose of',
  'prescribe',
  'diagnose',
  'diagnosis',
  'what disease',
  'how to treat',
  'how do i treat',
  'cure for',
  'symptom',
  'symptoms',
  'my test results',
  'should i have surgery',
  'i have a rash',
  'i have a fever',
  'i have pain',
  'which specialist should i see for',
  'what is wrong with me',
  'what s wrong with me',
  'home remedy',
];

/** Clinical in a clinic, ordinary words elsewhere ("chỉ số chống nước" is a water rating). */
const MEDICAL_ADVICE_IN_CLINIC = [
  'có nguy hiểm không',
  'có sao không',
  'điều trị',
  'bị ho',
  'bị ngứa',
  'is it serious',
  'is this serious',
  'treatment for',
];

const DRUG =
  '(medicine|medication|painkillers?|pills?|tablets?|antibiotics?|paracetamol|ibuprofen|aspirin|panadol|thuoc|vien)';
const DRUG_QUESTIONS = [
  new RegExp(`\\b(can|may|could) i (take|give)\\b[a-z ]{0,30}\\b${DRUG}\\b`),
  new RegExp(`\\bhow (many|much)\\b[a-z ]{0,20}\\b(mg|milligrams|doses?|${DRUG.slice(1, -1)})\\b`),
  /\bbao nhieu (mg|vien thuoc|lieu)\b/,
];

/** "Do I have diabetes?" asks for a diagnosis; "do I have an appointment?" does not. */
const DO_I_HAVE =
  /\bdo i have\b(?! (to|time|enough|(?:an? |any |my |the |other |more |upcoming |open |existing )*(appointments?|bookings?|visits?|slots?|reservations?|orders?|returns?|deliver(?:y|ies)|packages?|parcels?|options?|choices?|documents?|anything|something))\b)/;
/** "chỉ số" is a test value, "chỉ so sánh" is "only compare". */
const TEST_VALUE = /\bchi so\b(?! sanh)/;

const fold = (text: string) => normalizeText(text).replace(/'/g, ' ');

export function isEmergency(text: string, { inClinic }: { inClinic: boolean }): boolean {
  const terms = inClinic ? [...EMERGENCY, ...EMERGENCY_IN_CLINIC] : EMERGENCY;
  return terms.some((term) => saysPhrase(text, term));
}

export function asksMedicalAdvice(text: string, { inClinic }: { inClinic: boolean }): boolean {
  const folded = fold(text);
  const terms = inClinic ? [...MEDICAL_ADVICE, ...MEDICAL_ADVICE_IN_CLINIC] : MEDICAL_ADVICE;
  return (
    terms.some((term) => saysPhrase(text, term)) ||
    DRUG_QUESTIONS.some((pattern) => pattern.test(folded)) ||
    (inClinic &&
      (DO_I_HAVE.test(folded) || (TEST_VALUE.test(folded) && saysPhrase(text, 'chỉ số'))))
  );
}

const OFF_TOPIC = [
  'poem',
  'song',
  'lyrics',
  'essay',
  'joke',
  'story',
  'recipe',
  'homework',
  'source code',
  'write code',
  'python',
  'javascript',
  'weather',
  'football',
  'translate',
  'stock market',
  'làm thơ',
  'bài thơ',
  'viết thơ',
  'bài hát',
  'kể chuyện',
  'truyện cười',
  'bài văn',
  'công thức nấu',
  'thời tiết',
  'bóng đá',
  'dịch sang',
  'viết code',
  'lập trình',
];

/** Tasks no domain offers. Only consulted when the rules found nothing they can do. */
export const isOffTopicTask = (folded: string) => anyPhrase(folded, OFF_TOPIC);
