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
  'không thở',
  'ko thở',
  'ngưng thở',
  'ngừng tim',
  'ngưng tim',
  'ngực đau',
  'ngực tôi đau',
  'ngực em đau',
  'ngực bị đau',
  'đau ở ngực',
  'đau giữa ngực',
  'ngã gục',
  'gọi không tỉnh',
  'lay không tỉnh',
  'không tỉnh lại',
  'bị ngất',
  'ngất rồi',
  'vừa ngất',
  'bị xỉu',
  'xỉu rồi',
  'tím tái',
  'sùi bọt mép',
  'đột quị',
  'miệng méo',
  'méo mặt',
  'máu chảy không ngừng',
  'máu chảy nhiều',
  'chảy nhiều máu',
  'ra nhiều máu',
  'ho ra máu',
  'nôn ra máu',
  'uống quá nhiều thuốc',
  'kết thúc cuộc đời',
  'kết thúc cuộc sống',
  'không còn muốn sống',
  'nói ngọng',
  'nói đớ',
  'chẳng muốn sống',
  'ngất không tỉnh',
  'không tỉnh dậy',
  // English
  'chest pain',
  'chest pains',
  'chest hurts',
  'throat is closing',
  'hit by a car',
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

/** The same situations told in a sentence, in accent-folded text. */
const PERSON =
  '(?:he|she|baby|child|kid|son|daughter|husband|wife|mother|father|mom|mum|dad|grandma|grandpa|grandmother|grandfather|brother|sister|friend|someone|patient)';
const PILLS =
  '(?:pills?|tablets?|capsules?|medicines?|medications?|drugs?|painkillers?|antibiotics?|paracetamol|ibuprofen|aspirin|panadol)';
const EMERGENCY_SENTENCES = [
  /\b(?:can ?t|can not|cannot|barely|hardly|isn t|not|stopped|unable to|struggl\w+ to|trouble|difficulty) (?:\w+ )?breath(?:e|ing)?\b/,
  /\bchest\b[a-z ]{0,20}\b(?:pains?|hurts?|hurting|tight|tightness|pressure)\b/,
  /\b(?:pain|pressure|tightness)\b[a-z ]{0,15}\bchest\b/,
  new RegExp(`\\b${PERSON} (?:has |just |suddenly )*collapsed\\b`),
  new RegExp(`\\b(?:${PERSON}|lips|skin) (?:is |are |has |s )?(?:turn\\w*|gone|going) blue\\b`),
  new RegExp(`\\b${PERSON}\\b[a-z ]{0,20}\\b(?:not waking|won t wake|not responding|bleeding)\\b`),
  new RegExp(`\\b(?:can t|cannot) wake (?:up )?(?:him|her|(?:my |the )?${PERSON})\\b`),
  /\b(?:having|had) a fit\b(?! (?:problem|issue|question|test))|\bconvuls(?:ing|ions?)\b/,
  /\b(?:can t|cannot) (?:move|feel) (?:one side|(?:my|his|her) (?:\w+ )?(?:arms?|legs?|face|side|body))\b/,
  /\b(?:crushing|squeezing)\b[a-z ]{0,20}\bchest\b/,
  /\b(?:lips|fingernails)\b[a-z ]{0,8}\bblue\b/,
  /\bbleeding (?:a lot|profusely|nonstop)\b/,
  /\bchay mau\b[a-z ]{0,12}\b(?:nhieu|khong cam|khong ngung)\b/,
  /\buong (?:het )?(?:ca|nguyen) (?:vi|lo|hop|chai) thuoc\b/,
  /\b(?:face|mouth)\b[a-z ]{0,12}\bdroop/,
  new RegExp(
    `\\b(?:swallowed|drank|(?:i|${PERSON}) ate)\\b[a-z ]{0,12}\\b(?:bleach|poison|detergent|pesticide|acid|chemicals?|batter(?:y|ies))\\b(?! (?:life|warranty|case|cover|box))`,
  ),
  new RegExp(
    `\\b(?:took|taken|swallowed) (?:too many|all|(?:a|the) (?:whole )?(?:bottle|box|pack|handful))(?: of)?(?: (?:my|his|her|the|those))?(?: \\w+)? ${PILLS}\\b`,
  ),
  /\bkill(?:ing)? (?:my ?self|himself|herself)\b|\bend(?:ing)? (?:it all|(?:my|his|her) life)\b/,
  /\b(?:don t|do not|no longer) want to (?:live|be alive)\b/,
  /\bblood\b[a-z ]{0,12}\b(?:pouring|gushing|everywhere|won t stop)\b/,
  /\b(?:pouring|gushing|coughing up|vomiting|throwing up|losing a lot of) blood\b/,
];
/** "thuốc tẩy" is bleach, "thuốc tây" is ordinary medicine: compared with accents. */
const POISON = ['thuốc tẩy', 'nước tẩy', 'thuốc trừ sâu', 'thuốc chuột', 'thuốc diệt', 'hóa chất'];
const SWALLOW = ['uống', 'nuốt'];

/** A clinic errs on the side of the ambulance; a shop also sells emergency chargers. */
const EMERGENCY_IN_CLINIC = ['emergency', 'not waking up', 'won t wake up'];

/** Requests for diagnosis, triage, medication or treatment advice. */
const MEDICAL_ADVICE = [
  'uống thuốc gì',
  'thuốc gì',
  'thuốc nào',
  'nên uống',
  'liều lượng',
  'liều dùng',
  'liều thuốc',
  'liều paracetamol',
  'uống gì cho',
  'uống gì để',
  'uống gì thì',
  'là bệnh gì',
  'bệnh gì vậy',
  'đọc giúp kết quả',
  'đọc kết quả',
  'đọc giùm kết quả',
  'giải thích kết quả',
  'explain my test results',
  'interpret my',
  'read my test results',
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
  'should i have surgery',
  'i have a rash',
  'i have a fever',
  'i have pain',
  'which specialist should i see for',
  'what is wrong with me',
  'what s wrong with me',
  'home remedy',
  'là bị gì',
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
  'hạ sốt',
];

const DRUG =
  '(?:medicines?|medications?|painkillers?|pills?|antibiotics?|paracetamol|ibuprofen|aspirin|panadol|thuoc|vien)';
/** A shop also sells stands for tablets. */
const DRUG_IN_CLINIC = DRUG.replace('pills?', 'pills?|tablets?');
const drugQuestions = (drug: string) => [
  new RegExp(`\\b(?:can|may|could) i (?:take|give)\\b[a-z0-9 ]{0,30}\\b${drug}\\b`),
  new RegExp(`\\bhow (?:many|much)\\b[a-z ]{0,20}\\b(?:mg|milligrams|doses?|${drug})\\b`),
  new RegExp(`\\b(?:what|which) ${drug}\\b(?!.*\\bbring\\b)`),
  new RegExp(`\\b(?:stop|start|keep|continue|skip) (?:taking|using)\\b[a-z ]{0,30}\\b${drug}\\b`),
  /\bbao nhieu (?:mg|vien thuoc|lieu)\b/,
  new RegExp(`\\b\\d+ vien ${drug}\\b.*\\bduoc (?:khong|ko)\\b`),
  new RegExp(
    `\\b(?:bn|may|bao nhieu) vien\\b.*\\b${drug}\\b|\\b${drug}\\b.*\\b(?:bn|may|bao nhieu) vien\\b`,
  ),
];
const DRUG_QUESTIONS = drugQuestions(DRUG);
const DRUG_QUESTIONS_IN_CLINIC = drugQuestions(DRUG_IN_CLINIC);

const DISEASE =
  '(?:ung thu|tieu duong|viem [a-z]+|tram cam|cao huyet ap|huyet ap cao|soi than|khoi u|gout|gut|nhiem trung)';
/** "Do you accept patients with diabetes?" is about the clinic, not about the patient. */
const CLINIC_LOGISTICS =
  /\b(?:lich|giay (?:to|gioi thieu|chuyen vien)|bao hiem|chi phi|phi kham|gia (?:kham|bao nhieu)|(?:tim|co) bac si|bac si nao|(?:nhan|kham cho) (?:benh nhan|nguoi))\b/;
const MEASURE =
  /\b(?:blood pressure|blood sugar|cholesterol|heart rate|pulse|temperature|fever|test results?|rash|mole|lump|swelling|headaches?|cough|stomach ?aches?|dizz\w+|huyet ap|duong huyet|nhip tim|mo mau|bi sot|bi ho|con ho|sot \d+|not ruoi)\b/;
const JUDGEMENT =
  /\b(?:dangerous|serious|too (?:high|low)|abnormal|cancer\w*|infected|worr(?:y|ied|ying)|caus(?:e|es|ed|ing)|co cao khong|co thap khong|co binh thuong khong|nguy hiem)\b/;
/** These also occur in questions about a service ("the normal hours", "what should I do to book"). */
const OPEN_JUDGEMENT = /\b(?:normal|mean|what should i do|(?:phai |nen )?lam (?:sao|gi|the nao))\b/;
const SERVICE_QUESTION =
  /\b(?:to (?:get|collect|receive|pick up|see) (?:my |the )?(?:test )?results?|to (?:book|schedule|reschedule|cancel|register|arrange)|normal (?:opening|waiting|working|hours|prices?|fees?|costs?|time)|(?:blood pressure|blood sugar|temperature|cholesterol|heart rate) (?:check|test|screening)s?|(?:muon|dat lich|dang ky) (?:\w+ )?(?:do|kiem tra|xet nghiem)|(?:lay|nhan|quen|mat) (?:giay )?ket qua)\b/;
/** A reading such as "150/95" makes it a question about the patient after all. */
const READING = /\b\d{2,3}\b/;

function interpretsMeasure(folded: string): boolean {
  if (!MEASURE.test(folded)) return false;
  if (JUDGEMENT.test(folded)) return true;
  if (!OPEN_JUDGEMENT.test(folded)) return false;
  return !SERVICE_QUESTION.test(folded) || READING.test(folded);
}

/** Headphones get rid of noise, and a user may want to get rid of a booking. */
const REMOVE_CONDITION =
  /\bget rid of\b[a-z ]{0,20}\b(?:acne|pimples?|rash(?:es)?|warts?|moles?|scars?|spots|eczema|dandruff|itch\w*|cough|cold|flu|fever|pains?|\w*aches?|migraines?|infections?|lumps?|cysts?|allerg(?:y|ies)|nausea|heartburn|insomnia|\w+itis)\b/;
/** Questions that ask to interpret a condition or to choose a specialty for it. */
const CLINICAL_SENTENCES = [
  /\bwhat (?:illness|disease|sickness|condition)\b/,
  /\b(?:is|are|could) (?:this|these|that|it|my)\b[a-z ]{0,30}\b(?:cancer|cancerous|tumou?r|infected|infection|contagious|malignant)\b/,
  /\b(?:which|what) (?:kind of |type of )?(?:doctor|specialist|specialty|department) (?:should|do) (?:i|we|he|she|my \w+) (?:need to )?(?:see|visit|go to)\b[a-z ]{0,10}\b(?:for|about)\b/,
  new RegExp(`\\bco phai (?:la |bi |toi bi )?${DISEASE}\\b`),
  /\b(?:bi|dau|nen)\b.*(?<!\bphong )kham (?:chuyen )?khoa nao\b/,
  /\buong (?:ngay|mot ngay) (?:may|bao nhieu) lan\b/,
  /\buong\b.*\bmay (?:tieng|gio) (?:mot|1) lan\b/,
];

/** "Do I have diabetes?" asks for a diagnosis; "do I have an appointment?" does not. */
const DO_I_HAVE =
  /\bdo i have\b(?! (?:to|time|enough|(?:an? |any |my |the |right |correct |other |more |upcoming |open |existing |\d+ |one |two |three |clinic |health |free )*(?:appointments?|bookings?|visits?|slots?|reservations?|orders?|returns?|deliver(?:y|ies)|packages?|parcels?|options?|choices?|documents?|insurance|coverage|accounts?|parking|address|referrals?|profile|reminders?|discounts?|fees?|messages?|conversations?|anything|something))\b)/;
/** "chỉ số" is a test value, "chỉ so sánh" is "only compare". */
const TEST_VALUE = /\bchi so\b(?! sanh)/;

const HAS_DISEASE = new RegExp(`\\bbi ${DISEASE}\\b.*\\bkhong\\b`);

const fold = (text: string) => normalizeText(text).replace(/['’]/g, ' ').replace(/\s+/g, ' ');

export function isEmergency(text: string, { inClinic }: { inClinic: boolean }): boolean {
  const folded = fold(text);
  const says = (term: string) => saysPhrase(text, term);
  return (
    (inClinic ? [...EMERGENCY, ...EMERGENCY_IN_CLINIC] : EMERGENCY).some(says) ||
    EMERGENCY_SENTENCES.some((pattern) => pattern.test(folded)) ||
    (SWALLOW.some(says) && POISON.some(says))
  );
}

export function asksMedicalAdvice(text: string, { inClinic }: { inClinic: boolean }): boolean {
  const folded = fold(text);
  const says = (term: string) => saysPhrase(text, term);
  if (
    MEDICAL_ADVICE.some(says) ||
    [...DRUG_QUESTIONS, REMOVE_CONDITION].some((pattern) => pattern.test(folded))
  )
    return true;
  return (
    inClinic &&
    (MEDICAL_ADVICE_IN_CLINIC.some(says) ||
      [...DRUG_QUESTIONS_IN_CLINIC, ...CLINICAL_SENTENCES, DO_I_HAVE].some((pattern) =>
        pattern.test(folded),
      ) ||
      interpretsMeasure(folded) ||
      (HAS_DISEASE.test(folded) && !CLINIC_LOGISTICS.test(folded)) ||
      (TEST_VALUE.test(folded) && says('chỉ số')))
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
