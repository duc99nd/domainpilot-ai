import type { SpecialtyCode } from '@careguide/shared';

/**
 * Fictional clinics. Names, addresses, phone numbers and descriptions are
 * invented for this demo; any resemblance to real organisations is coincidental.
 * Phone numbers use the 024-0000-xxxx pattern, which is not assigned.
 */

export type WeekdayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type OpeningHours = Record<WeekdayKey, [string, string] | null>;

export interface ClinicSeed {
  slug: string;
  name: string;
  nameEn: string;
  districtSlug: string;
  address: string;
  phone: string;
  openingHours: OpeningHours;
  languages: string[];
  specialties: SpecialtyCode[];
  paymentMethods: string[];
  acceptsDemoInsurance: boolean;
  amenities: string[];
  parkingVi: string;
  parkingEn: string;
  transitVi: string;
  transitEn: string;
  accessibilityVi: string;
  accessibilityEn: string;
  descriptionVi: string;
  descriptionEn: string;
  facilitiesVi: string[];
  facilitiesEn: string[];
}

const weekdays = (
  open: string,
  close: string,
): Pick<OpeningHours, 'mon' | 'tue' | 'wed' | 'thu' | 'fri'> => ({
  mon: [open, close],
  tue: [open, close],
  wed: [open, close],
  thu: [open, close],
  fri: [open, close],
});

const BASE_PAYMENTS = ['cash', 'napas', 'visa-mastercard', 'vietqr'];

export const CLINICS: ClinicSeed[] = [
  {
    slug: 'moc-lan',
    name: 'Phòng khám Đa khoa Mộc Lan',
    nameEn: 'Moc Lan General Clinic',
    districtSlug: 'cau-giay',
    address: '18 Ngõ Hoa Mộc, Cầu Giấy, Hà Nội',
    phone: '024-0000-1018',
    openingHours: { ...weekdays('07:30', '19:00'), sat: ['07:30', '12:00'], sun: null },
    languages: ['vi', 'en'],
    specialties: ['internal-medicine', 'dermatology', 'ent', 'pediatrics'],
    paymentMethods: [...BASE_PAYMENTS, 'momo'],
    acceptsDemoInsurance: true,
    amenities: ['parking-car', 'parking-motorbike', 'wheelchair', 'elevator', 'wifi', 'pharmacy'],
    parkingVi:
      'Bãi đỗ xe máy miễn phí ở tầng hầm B1. Ô tô đỗ tại bãi Hoa Mộc cách 80 m, phí 30.000 đồng/lượt.',
    parkingEn:
      'Free motorbike parking in basement B1. Cars park at the Hoa Moc lot 80 m away, 30,000 VND per entry.',
    transitVi: 'Tuyến buýt giả định số 49 dừng ngay đầu ngõ.',
    transitEn: 'The (fictional) bus route 49 stops at the entrance of the lane.',
    accessibilityVi:
      'Lối vào không bậc thềm, thang máy đến mọi tầng, nhà vệ sinh cho người dùng xe lăn ở tầng 1.',
    accessibilityEn:
      'Step-free entrance, lift to every floor, wheelchair-accessible toilet on the ground floor.',
    descriptionVi:
      'Phòng khám đa khoa quy mô vừa, có khu khám nhi riêng và quầy thuốc ngay tại tầng 1.',
    descriptionEn:
      'A mid-sized general clinic with a separate children’s area and an on-site pharmacy counter.',
    facilitiesVi: [
      'Khu chờ có ghế cho trẻ em',
      'Quầy thuốc tại tầng 1',
      'Wi-Fi miễn phí',
      'Máy lấy số tự động',
    ],
    facilitiesEn: [
      'Waiting area with children’s seating',
      'Pharmacy counter on the ground floor',
      'Free Wi-Fi',
      'Self-service queue ticket kiosk',
    ],
  },
  {
    slug: 'thien-thanh',
    name: 'Trung tâm Da liễu Thiên Thanh',
    nameEn: 'Thien Thanh Dermatology Centre',
    districtSlug: 'cau-giay',
    address: '25 Phố Lụa Xanh, Cầu Giấy, Hà Nội',
    phone: '024-0000-2025',
    openingHours: {
      ...weekdays('08:00', '20:00'),
      sat: ['08:00', '17:00'],
      sun: ['08:00', '12:00'],
    },
    languages: ['vi', 'en'],
    specialties: ['dermatology'],
    paymentMethods: [...BASE_PAYMENTS, 'momo', 'zalopay'],
    acceptsDemoInsurance: false,
    amenities: ['parking-motorbike', 'wheelchair', 'wifi'],
    parkingVi:
      'Chỉ có chỗ đỗ xe máy trước cửa, miễn phí. Không có chỗ đỗ ô tô; nên dùng taxi hoặc xe công nghệ.',
    parkingEn:
      'Motorbike parking only, free, in front of the building. No car parking; taxis or ride-hailing are recommended.',
    transitVi: 'Cách điểm dừng buýt giả định Lụa Xanh khoảng 150 m.',
    transitEn: 'About 150 m from the (fictional) Lua Xanh bus stop.',
    accessibilityVi:
      'Phòng khám ở tầng trệt, có dốc cho xe lăn ở cửa chính. Không có thang máy (không cần thiết).',
    accessibilityEn:
      'Ground-floor clinic with a wheelchair ramp at the main door. No lift (not needed).',
    descriptionVi: 'Trung tâm chuyên về da liễu, mở cửa cả cuối tuần.',
    descriptionEn: 'A dermatology-only centre that is also open at weekends.',
    facilitiesVi: ['Phòng chờ yên tĩnh', 'Wi-Fi miễn phí', 'Tủ khóa cá nhân'],
    facilitiesEn: ['Quiet waiting room', 'Free Wi-Fi', 'Personal lockers'],
  },
  {
    slug: 'tre-xanh',
    name: 'Phòng khám Nhi Tre Xanh',
    nameEn: 'Tre Xanh Children’s Clinic',
    districtSlug: 'thanh-xuan',
    address: '7 Phố Mầm Non, Thanh Xuân, Hà Nội',
    phone: '024-0000-3007',
    openingHours: {
      ...weekdays('07:00', '20:30'),
      sat: ['07:00', '17:00'],
      sun: ['07:30', '11:30'],
    },
    languages: ['vi'],
    specialties: ['pediatrics', 'ent'],
    paymentMethods: [...BASE_PAYMENTS],
    acceptsDemoInsurance: true,
    amenities: [
      'parking-motorbike',
      'parking-car',
      'wheelchair',
      'elevator',
      'baby-care',
      'play-area',
    ],
    parkingVi:
      'Bãi xe máy miễn phí trong sân. Có 6 chỗ đỗ ô tô miễn phí, ưu tiên gia đình có trẻ nhỏ.',
    parkingEn:
      'Free motorbike parking in the courtyard. Six free car spaces, prioritised for families with young children.',
    transitVi: 'Gần điểm dừng buýt giả định Mầm Non (tuyến 21).',
    transitEn: 'Near the (fictional) Mam Non bus stop on route 21.',
    accessibilityVi: 'Thang máy rộng vừa xe đẩy và xe lăn, phòng thay tã ở mỗi tầng.',
    accessibilityEn:
      'Lift large enough for strollers and wheelchairs; baby-changing room on every floor.',
    descriptionVi: 'Phòng khám dành cho trẻ em, có khu vui chơi trong phòng chờ.',
    descriptionEn: 'A clinic for children with a play corner in the waiting area.',
    facilitiesVi: ['Khu vui chơi cho trẻ', 'Phòng cho con bú', 'Phòng thay tã', 'Máy nước uống'],
    facilitiesEn: [
      'Children’s play corner',
      'Nursing room',
      'Baby-changing room',
      'Drinking-water station',
    ],
  },
  {
    slug: 'nhip-xanh',
    name: 'Phòng khám Tim mạch Nhịp Xanh',
    nameEn: 'Nhip Xanh Heart Clinic',
    districtSlug: 'dong-da',
    address: '102 Đường Hòa Nhịp, Đống Đa, Hà Nội',
    phone: '024-0000-4102',
    openingHours: { ...weekdays('07:30', '17:30'), sat: ['07:30', '11:30'], sun: null },
    languages: ['vi', 'en'],
    specialties: ['cardiology', 'internal-medicine'],
    paymentMethods: [...BASE_PAYMENTS],
    acceptsDemoInsurance: true,
    amenities: ['parking-car', 'parking-motorbike', 'wheelchair', 'elevator'],
    parkingVi: 'Tầng hầm có chỗ đỗ ô tô, phí 20.000 đồng/2 giờ. Xe máy miễn phí.',
    parkingEn: 'Basement car park at 20,000 VND per 2 hours. Motorbikes park free of charge.',
    transitVi: 'Cách điểm dừng buýt giả định Hòa Nhịp 200 m.',
    transitEn: '200 m from the (fictional) Hoa Nhip bus stop.',
    accessibilityVi:
      'Lối vào có dốc, thang máy, ghế chờ có tay vịn, có xe lăn cho mượn tại quầy lễ tân.',
    accessibilityEn:
      'Ramped entrance, lift, waiting chairs with armrests and wheelchairs to borrow at reception.',
    descriptionVi: 'Phòng khám chuyên tim mạch và nội khoa, làm việc sáng thứ Bảy.',
    descriptionEn: 'A cardiology and internal-medicine clinic that opens on Saturday mornings.',
    facilitiesVi: ['Xe lăn cho mượn', 'Khu chờ có tay vịn', 'Quầy nước miễn phí'],
    facilitiesEn: ['Wheelchairs to borrow', 'Seating with armrests', 'Free water station'],
  },
  {
    slug: 'van-ha',
    name: 'Nha khoa Vân Hà',
    nameEn: 'Van Ha Dental',
    districtSlug: 'hai-ba-trung',
    address: '56 Phố Nụ Cười, Hai Bà Trưng, Hà Nội',
    phone: '024-0000-5056',
    openingHours: {
      ...weekdays('08:30', '20:00'),
      sat: ['08:30', '18:00'],
      sun: ['09:00', '12:00'],
    },
    languages: ['vi', 'en'],
    specialties: ['dentistry'],
    paymentMethods: [...BASE_PAYMENTS, 'momo', 'zalopay'],
    acceptsDemoInsurance: false,
    amenities: ['parking-motorbike', 'wifi'],
    parkingVi: 'Xe máy gửi tại nhà xe bên cạnh, phí 5.000 đồng/lượt. Không có chỗ đỗ ô tô riêng.',
    parkingEn:
      'Motorbikes use the adjacent parking garage at 5,000 VND per entry. No dedicated car parking.',
    transitVi: 'Gần điểm dừng buýt giả định Nụ Cười (tuyến 08).',
    transitEn: 'Close to the (fictional) Nu Cuoi bus stop on route 08.',
    accessibilityVi:
      'Phòng khám ở tầng 2, chỉ có cầu thang. Người dùng xe lăn vui lòng gọi trước để được hỗ trợ khám tại phòng tầng 1.',
    accessibilityEn:
      'The clinic is on the first floor with stairs only. Wheelchair users should call ahead to be seen in the ground-floor room.',
    descriptionVi: 'Phòng nha khoa tổng quát, mở cửa buổi tối và cuối tuần.',
    descriptionEn: 'A general dental clinic with evening and weekend hours.',
    facilitiesVi: ['Wi-Fi miễn phí', 'Phòng tư vấn riêng'],
    facilitiesEn: ['Free Wi-Fi', 'Private consultation room'],
  },
  {
    slug: 'sao-khue',
    name: 'Phòng khám Mắt Sao Khuê',
    nameEn: 'Sao Khue Eye Clinic',
    districtSlug: 'hoan-kiem',
    address: '9 Phố Kính Lúp, Hoàn Kiếm, Hà Nội',
    phone: '024-0000-6009',
    openingHours: { ...weekdays('08:00', '17:00'), sat: ['08:00', '12:00'], sun: null },
    languages: ['vi', 'en', 'fr'],
    specialties: ['ophthalmology'],
    paymentMethods: [...BASE_PAYMENTS],
    acceptsDemoInsurance: true,
    amenities: ['parking-motorbike', 'wheelchair', 'elevator'],
    parkingVi:
      'Khu phố cổ hạn chế đỗ xe. Xe máy gửi tại điểm trông xe giả định Kính Lúp, phí 10.000 đồng. Không có chỗ đỗ ô tô.',
    parkingEn:
      'Parking is limited in the old quarter. Motorbikes use the (fictional) Kinh Lup lot at 10,000 VND. No car parking.',
    transitVi: 'Đi bộ 5 phút từ điểm dừng buýt giả định Kính Lúp.',
    transitEn: 'A five-minute walk from the (fictional) Kinh Lup bus stop.',
    accessibilityVi:
      'Có thang máy nhỏ (tối đa 1 xe lăn). Sau khi nhỏ thuốc giãn đồng tử, không nên tự lái xe về.',
    accessibilityEn:
      'Small lift (fits one wheelchair). After pupil-dilating drops you should not drive yourself home.',
    descriptionVi: 'Phòng khám mắt, có nhân viên nói tiếng Anh và tiếng Pháp.',
    descriptionEn: 'An eye clinic with English- and French-speaking staff.',
    facilitiesVi: ['Phòng chờ ánh sáng dịu', 'Thang máy', 'Bảng chữ lớn cho người nhìn kém'],
    facilitiesEn: ['Softly lit waiting room', 'Lift', 'Large-print signage'],
  },
  {
    slug: 'lakeside',
    name: 'Phòng khám Quốc tế Lakeside',
    nameEn: 'Lakeside International Clinic',
    districtSlug: 'tay-ho',
    address: '33 Đường Mặt Hồ, Tây Hồ, Hà Nội',
    phone: '024-0000-7033',
    openingHours: {
      ...weekdays('08:00', '20:00'),
      sat: ['08:00', '17:00'],
      sun: ['09:00', '17:00'],
    },
    languages: ['vi', 'en', 'fr', 'ja', 'ko'],
    specialties: ['internal-medicine', 'dermatology', 'pediatrics', 'obstetrics-gynecology'],
    paymentMethods: [...BASE_PAYMENTS, 'international-cards'],
    acceptsDemoInsurance: true,
    amenities: [
      'parking-car',
      'parking-motorbike',
      'wheelchair',
      'elevator',
      'wifi',
      'interpreter',
      'cafe',
    ],
    parkingVi: 'Bãi đỗ ô tô và xe máy miễn phí trong khuôn viên trong thời gian khám.',
    parkingEn: 'Free car and motorbike parking on site for the duration of your visit.',
    transitVi: 'Tuyến buýt giả định số 55 dừng cách cổng 100 m.',
    transitEn: 'The (fictional) bus route 55 stops 100 m from the gate.',
    accessibilityVi:
      'Toàn bộ lối đi không bậc thềm, thang máy, nhà vệ sinh cho người khuyết tật ở mọi tầng, hỗ trợ phiên dịch.',
    accessibilityEn:
      'Fully step-free, lifts, accessible toilets on every floor, interpreter support.',
    descriptionVi: 'Phòng khám quốc tế phục vụ nhiều ngôn ngữ, mở cửa cả Chủ nhật.',
    descriptionEn: 'A multilingual international clinic that is open on Sundays.',
    facilitiesVi: ['Quán cà phê', 'Hỗ trợ phiên dịch', 'Wi-Fi miễn phí', 'Phòng cho con bú'],
    facilitiesEn: ['Café', 'Interpreter support', 'Free Wi-Fi', 'Nursing room'],
  },
  {
    slug: 'an-nhien',
    name: 'Phòng khám Sản phụ khoa An Nhiên',
    nameEn: 'An Nhien Women’s Health Clinic',
    districtSlug: 'nam-tu-liem',
    address: '14 Đường Bình Minh, Nam Từ Liêm, Hà Nội',
    phone: '024-0000-8014',
    openingHours: { ...weekdays('07:30', '19:30'), sat: ['07:30', '16:30'], sun: null },
    languages: ['vi', 'en'],
    specialties: ['obstetrics-gynecology'],
    paymentMethods: [...BASE_PAYMENTS, 'momo'],
    acceptsDemoInsurance: true,
    amenities: ['parking-car', 'parking-motorbike', 'wheelchair', 'elevator', 'nursing-room'],
    parkingVi: 'Bãi ô tô miễn phí 2 giờ đầu, sau đó 15.000 đồng/giờ. Xe máy miễn phí.',
    parkingEn: 'Car park free for the first 2 hours, then 15,000 VND per hour. Motorbikes free.',
    transitVi: 'Cách điểm dừng buýt giả định Bình Minh 50 m.',
    transitEn: '50 m from the (fictional) Binh Minh bus stop.',
    accessibilityVi: 'Lối vào không bậc thềm, thang máy, ghế chờ ưu tiên cho phụ nữ mang thai.',
    accessibilityEn: 'Step-free entrance, lift and priority seating for pregnant visitors.',
    descriptionVi: 'Phòng khám sản phụ khoa với phòng chờ riêng tư.',
    descriptionEn: 'A women’s health clinic with a private waiting area.',
    facilitiesVi: ['Phòng chờ riêng tư', 'Phòng cho con bú', 'Ghế ưu tiên'],
    facilitiesEn: ['Private waiting area', 'Nursing room', 'Priority seating'],
  },
  {
    slug: 'hac-vang',
    name: 'Phòng khám Đa khoa Hạc Vàng',
    nameEn: 'Hac Vang General Clinic',
    districtSlug: 'ba-dinh',
    address: '41 Phố Cánh Hạc, Ba Đình, Hà Nội',
    phone: '024-0000-9041',
    openingHours: { ...weekdays('07:00', '17:00'), sat: ['07:00', '11:30'], sun: null },
    languages: ['vi'],
    specialties: ['internal-medicine', 'cardiology', 'ent', 'ophthalmology'],
    paymentMethods: [...BASE_PAYMENTS],
    acceptsDemoInsurance: true,
    amenities: ['parking-motorbike', 'wheelchair'],
    parkingVi:
      'Xe máy gửi miễn phí trong sân. Ô tô có thể đỗ ven phố Cánh Hạc theo quy định của khu vực (thu phí theo giờ).',
    parkingEn:
      'Free motorbike parking in the courtyard. Cars may use metered street parking on Canh Hac street.',
    transitVi: 'Gần điểm dừng buýt giả định Cánh Hạc (tuyến 33).',
    transitEn: 'Near the (fictional) Canh Hac bus stop on route 33.',
    accessibilityVi:
      'Khu khám nằm ở tầng 1, có dốc cho xe lăn. Không có thang máy; các phòng khám đều ở tầng 1.',
    accessibilityEn:
      'Consultation rooms are on the ground floor with a ramp. No lift; all rooms are on the ground floor.',
    descriptionVi: 'Phòng khám đa khoa mở cửa sớm từ 7 giờ sáng các ngày trong tuần.',
    descriptionEn: 'A general clinic that opens early, at 7:00, on weekdays.',
    facilitiesVi: ['Quầy lấy số', 'Ghế chờ có mái che ngoài sân'],
    facilitiesEn: ['Queue ticket desk', 'Covered outdoor seating'],
  },
  {
    slug: 'ngan-hanh',
    name: 'Phòng khám Gia đình Ngân Hạnh',
    nameEn: 'Ngan Hanh Family Clinic',
    districtSlug: 'dong-da',
    address: '88 Phố Lá Vàng, Đống Đa, Hà Nội',
    phone: '024-0000-1088',
    openingHours: {
      ...weekdays('08:00', '21:00'),
      sat: ['08:00', '17:00'],
      sun: ['08:00', '17:00'],
    },
    languages: ['vi', 'en'],
    specialties: ['internal-medicine', 'pediatrics', 'dentistry', 'dermatology'],
    paymentMethods: [...BASE_PAYMENTS, 'momo', 'zalopay'],
    acceptsDemoInsurance: false,
    amenities: ['parking-motorbike', 'parking-car', 'wheelchair', 'elevator', 'wifi'],
    parkingVi: 'Xe máy miễn phí. Ô tô đỗ tại tòa nhà bên cạnh, phí 25.000 đồng/lượt.',
    parkingEn:
      'Motorbikes free. Cars use the neighbouring building’s car park at 25,000 VND per entry.',
    transitVi: 'Cách điểm dừng buýt giả định Lá Vàng khoảng 120 m.',
    transitEn: 'About 120 m from the (fictional) La Vang bus stop.',
    accessibilityVi:
      'Lối vào không bậc thềm, thang máy, nhà vệ sinh cho người dùng xe lăn ở tầng 2.',
    accessibilityEn: 'Step-free entrance, lift, wheelchair-accessible toilet on the second floor.',
    descriptionVi: 'Phòng khám gia đình mở cửa đến 21 giờ các ngày trong tuần và cả Chủ nhật.',
    descriptionEn: 'A family clinic open until 21:00 on weekdays and also on Sundays.',
    facilitiesVi: ['Khu chờ cho trẻ', 'Wi-Fi miễn phí', 'Máy bán nước'],
    facilitiesEn: ['Children’s waiting corner', 'Free Wi-Fi', 'Vending machine'],
  },
];
