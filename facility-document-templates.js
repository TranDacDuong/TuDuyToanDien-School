'use strict';
const facilityDocumentTemplates = [
  {
    "title": "Công khai tuyển sinh dạy thêm – Mẫu số 02",
    "body": "CÔNG KHAI THÔNG TIN VỀ TUYỂN SINH CÁC KHÓA HỌC THÊM NĂM ……\nTên cơ sở dạy thêm: MindUp (tên theo đăng ký: …………………………)\nĐịa chỉ: 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\nĐiện thoại liên lạc: …………………………\n\n1. Môn học và thời lượng theo từng môn, khối\nMôn học | Khối | Thời lượng\n…… | …… | ……\n\n2. Địa điểm tổ chức các lớp học thêm\n25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\n\n3. Hình thức tổ chức dạy thêm, học thêm\n…………………………\n\n4. Thời khóa biểu các lớp học thêm\nLớp | Ngày và giờ học | Phòng | Người dạy\n…… | …… | …… | ……\n\n5. Danh sách người dạy thêm\nSTT | Họ và tên | Trình độ | Chuyên ngành | Đơn vị công tác | Ghi chú\n1 | …… | …… | …… | …… | ……\n\n6. Mức thu tiền học thêm\nLớp | Đơn giá | Đơn vị tính\n…… | …… | ……"
  },
  {
    "title": "Giáo viên báo cáo hiệu trưởng – Mẫu số 03",
    "body": "Cơ quan quản lý: …………………………\nTrường: …………………………\n\nBÁO CÁO THAM GIA DẠY THÊM NGOÀI NHÀ TRƯỜNG\nKính gửi: Hiệu trưởng Trường …………………………\nHọ và tên giáo viên: …………………………\nMôn học được trường phân công: …………………………\nNăm học: …………………………\n\n1. Môn học dạy thêm: …………………………\n2. Thời gian dạy thêm (ngày, giờ, ngày bắt đầu): …………………………\n3. Hình thức dạy thêm: …………………………\n4. Địa điểm: MindUp, 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\nĐiện thoại cơ sở: …………………………\n5. Mối quan hệ với người đứng tên đăng ký kinh doanh: …………………………\n\nTôi chịu trách nhiệm về nội dung báo cáo.\n\n……, ngày …… tháng …… năm ……\nNgười báo cáo (ký và ghi rõ họ tên): …………………………"
  },
  {
    "title": "Phiếu đăng ký học và xác nhận của phụ huynh",
    "body": "PHIẾU ĐĂNG KÝ HỌC THÊM\nMindUp – 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\n\nHọ và tên học sinh: …………………………\nKhối lớp: …………   Môn/lớp đăng ký: …………………………\nKhung giờ: …………………………\nHọ và tên cha/mẹ hoặc người giám hộ: …………………………\nSố điện thoại liên hệ: …………………………\n\nHọc sinh có nhu cầu và tự nguyện đăng ký lớp ghi trên phiếu. Cha/mẹ hoặc người giám hộ đồng ý cho học sinh tham gia.\n\nHà Nội, ngày …… tháng …… năm ……\nHọc sinh ký: …………………………   Cha/mẹ hoặc người giám hộ ký: …………………………"
  },
  {
    "title": "Báo cáo hoạt động dạy thêm gửi UBND phường",
    "body": "BÁO CÁO TÌNH HÌNH DẠY THÊM, HỌC THÊM\nBản dự thảo để đối chiếu mẫu tiếp nhận của phường\nKính gửi: UBND phường Bạch Mai, Hà Nội\n\nTên cơ sở: MindUp (tên theo đăng ký: …………………………)\nĐịa chỉ: 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\nChủ cơ sở/người đại diện: …………………………\nSố đăng ký kinh doanh: …………………………\nKỳ báo cáo, năm học và thời gian tổng hợp: …………………………\n\nMôn/khối | Số lớp | Số học sinh | Số giáo viên | Mức thu\n…… | …… | …… | …… | ……\n\nTình hình công khai, tổ chức dạy học: …………………………\nĐiều kiện mặt bằng, an toàn và PCCC: …………………………\nKhó khăn, kiến nghị: …………………………\n\nHà Nội, ngày …… tháng …… năm ……\nĐại diện cơ sở (ký, ghi rõ họ tên): …………………………"
  },
  {
    "title": "Danh mục hồ sơ kiểm tra cơ sở",
    "body": "DANH MỤC HỒ SƠ KIỂM TRA MINDUP\n25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\n\n□ Đăng ký kinh doanh và hồ sơ địa chỉ hoạt động\n□ Hợp đồng thuê, bàn giao và sơ đồ mặt bằng\n□ Mẫu 02 công khai tuyển sinh và lịch lớp\n□ Phân công, hồ sơ chuyên môn và hợp đồng giáo viên\n□ Báo cáo của giáo viên gửi hiệu trưởng (nếu áp dụng)\n□ Danh sách lớp, điểm danh và xác nhận của phụ huynh\n□ Báo cáo dạy thêm và chứng từ tiếp nhận của UBND phường\n□ Nội quy, phân công và hồ sơ PCCC theo diện áp dụng\n□ Hồ sơ PCCC từ chủ nhà hoặc ban quản lý (nếu áp dụng)\n□ Báo cáo học phí, chứng từ thuế và hồ sơ lao động\nNgày rà soát: …………………………\nNgười phụ trách: …………………………"
  },
  {
    "title": "Phiếu thu thập thông tin mặt bằng và PCCC",
    "body": "PHIẾU THU THẬP THÔNG TIN MẶT BẰNG VÀ PCCC\nTài liệu chuẩn bị làm việc với chủ nhà và Công an phường\nMindUp – 25 phố Chùa Quỳnh, phường Bạch Mai, Hà Nội\n\nChủ nhà/đầu mối quản lý, số điện thoại: …………………………\nSố tầng, tầng hầm và tổng diện tích sàn của nhà: …………………………\nTầng/phòng và diện tích MindUp sử dụng: …………………………\nSố người tối đa dự kiến có mặt cùng lúc: …………………………\nSố lối thoát, vị trí và đường đi ra ngoài: …………………………\nThiết bị báo cháy, chữa cháy, chiếu sáng sự cố: …………………………\nHồ sơ chủ nhà đã bàn giao: …………………………\nHồ sơ cần bổ sung sau khi xác định diện áp dụng: …………………………\nNgày kiểm tra thực tế, người phụ trách: …………………………"
  }
];
if (typeof module === 'object') module.exports = facilityDocumentTemplates;
