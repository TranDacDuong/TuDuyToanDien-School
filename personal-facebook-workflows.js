(function(root,factory){const value=factory();if(typeof module==='object'&&module.exports)module.exports=value;else root.FacebookWorkflows=value;})(globalThis,function(){
"use strict";
const fields={
 quote:[['mode','Cách chọn châm ngôn','select',[['auto','AI đề xuất và kiểm nguồn'],['original','Câu tự viết, không gán tác giả'],['provided','Câu do tôi cung cấp']]],['quote','Câu châm ngôn mong muốn','textarea'],['author','Tác giả (nếu biết)','text']],
 material:[['focus','Dạng tài liệu mong muốn','select',[['topic','Tài liệu chuyên đề'],['practice','Đề luyện tập'],['review','Đề ôn tập']]],['focus_note','Phạm vi và cấu trúc cần chú trọng','textarea']],
 mistake:[['question','Câu hỏi hoặc lỗi sai muốn khai thác','textarea'],['misconception','Lý do học sinh dễ mắc lỗi','textarea']],
 challenge:[['question','Bài toán muốn sử dụng hoặc biến đổi','textarea'],['difficulty','Mức thử thách','select',[['auto','Theo khối lớp'],['medium','Vận dụng'],['advanced','Vận dụng cao']]]],
 method:[['article','Tên bài viết / phương pháp muốn giới thiệu','text'],['audience','Đối tượng người đọc','select',[['students','Học sinh'],['parents','Phụ huynh'],['both','Cả hai']]]],
 curiosity:[['application','Ứng dụng Toán hoặc khoa học muốn tìm hiểu','text'],['source_note','Gợi ý nguồn, xuất xứ ảnh hoặc quyền sử dụng','textarea']],
 recap:[['branches','Các nhánh kiến thức và công thức cần có','textarea']],
 achievement:[['facts','Kết quả thật, kỳ kiểm tra, phạm vi được phép nêu','textarea'],['consent','Đã có sự đồng ý phù hợp để công khai ảnh/kết quả','checkbox']],
 enrollment:[['facts','Lớp, khối, thời gian, địa điểm, học phí đã xác nhận','textarea'],['media','Định dạng','select',[['poster','Poster thông báo'],['photo','Ảnh lớp thật']]]],
 class_story:[['facts','Tình huống đã xảy ra, chi tiết được phép chia sẻ','textarea'],['consent','Đã có sự đồng ý phù hợp để công khai ảnh/câu chuyện','checkbox']],
 mindup:[['facts','Hoạt động, địa điểm và thời gian thực tế','textarea'],['media','Định dạng','select',[['photo','Ảnh thực tế'],['notice','Thông báo trên ảnh thiết kế']]]]
};
const prompts={
 quote:'Đề xuất 5 câu ứng viên trong quá trình suy nghĩ, đối chiếu lịch sử, chọn duy nhất một câu mạnh nhất. Nếu người dùng chọn câu tự viết, tuyệt đối không gán tác giả. Nếu dùng câu trích dẫn, xác minh tác giả và nguồn gốc. Caption 1–3 câu.',
 material:'Tài liệu bám chuyên đề thứ Ba và khối đã chọn; ưu tiên bài tập mới, có đáp án/lời giải tách phần. Ảnh bìa, Word/PDF được xuất trên laptop.',
 mistake:'Tạo duy nhất một câu hỏi cực đơn giản dễ gây nhầm. question chứa đề đầy đủ; answer và solution lưu riêng để công bố sau. Caption và ảnh câu hỏi không tiết lộ lời giải. Nêu lỗi sai và nguyên nhân ở teaching_point.',
 challenge:'Tìm nguồn ý tưởng uy tín (NRICH, Plus Maths, đề thi được phép), điều chỉnh theo chuyên đề tuần; question là đề hoàn chỉnh, answer và solution lưu riêng. Caption và ảnh không tiết lộ đáp án.',
 method:'Tìm một phương pháp học tập cụ thể có căn cứ từ trường đại học, tổ chức giáo dục uy tín hoặc nghiên cứu khoa học. Viết ba đoạn ngắn, tự nhiên: giải thích phương pháp là gì; chỉ rõ cách áp dụng với một ví dụ học sinh có thể thực hiện ngay; nêu tác dụng và giới hạn đúng theo nguồn. Tổng khoảng 100–150 từ, tránh lời khuyên mơ hồ, khoa trương, trải nghiệm giả và trùng ý tưởng. Gắn liên kết trực tiếp đến bài viết gốc đã kiểm chứng.',
 curiosity:'Tìm một ứng dụng thực tế thú vị gắn trực tiếp với chuyên đề tuần. Ưu tiên nguồn khoa học, toán học, trường đại học hoặc tổ chức chuyên môn uy tín. Giải thích tình huống, cơ chế hoạt động và liên hệ kiến thức một cách dễ hiểu bằng chi tiết cụ thể, không phóng đại. Dẫn liên kết gốc đã kiểm chứng. Đề xuất ảnh minh họa đúng hiện tượng, không giả ảnh tư liệu hoặc số liệu.',
 recap:'Tạo một sơ đồ tư duy trung tâm với 3–6 nhánh kiến thức, công thức và điều kiện; cân đối, dễ đọc trên điện thoại, dùng chuyên đề và tài liệu thứ Ba.',
 achievement:'Chỉ dùng kết quả và ảnh đã được người dùng cung cấp và xác nhận được phép công khai; không bịa lời nhận xét, xếp hạng hoặc điểm. Tôn trọng riêng tư.',
 enrollment:'Dựa đúng thông tin lớp, lịch, địa điểm, học phí đã xác nhận. Nếu dạng poster, dùng ảnh thiết kế chữ; không giả ảnh lớp.',
 class_story:'Dựa trên tình huống và ảnh cung cấp, không sáng tác lời thoại hay cảm xúc. Chỉ dùng thông tin được phép công khai.',
 mindup:'Dựa trên sự kiện hoặc thông báo thực tế, giữ thông tin ngắn, chính xác; giữ ảnh thật khi chọn ảnh, hoặc thiết kế thông báo chữ khi chọn thông báo.'
};
const materialDefault='Tài liệu học tập đầy đủ các dạng bài liên quan, gồm lý thuyết, ví dụ minh họa, bài tập tự luyện từ dễ đến khó và lời giải.';
const mistakeDefault='Tạo một câu hỏi thật đơn giản nhưng dễ mắc sai lầm thuộc chuyên đề tuần. Ảnh nền trắng, chữ đen, công thức rõ ràng; đáp án và lời giải lưu riêng.';
const challengeDefault='Tạo một bài toán hay, ngắn gọn, kích thích tư duy và phù hợp với chuyên đề tuần. Ảnh nền trắng, chữ đen, công thức rõ ràng; đáp án và lời giải lưu riêng.';
const methodDefault='Tìm một phương pháp học tập có căn cứ khoa học. Giới thiệu ngắn gọn phương pháp, cách áp dụng thực tế, lợi ích và dẫn link bài viết gốc. Viết tự nhiên, cụ thể, tránh sáo rỗng và trùng lặp với các bài trước.';
const curiosityDefault='Tìm một ứng dụng thực tế thú vị liên quan đến chuyên đề kiến thức trong tuần. Giải thích dễ hiểu cách ứng dụng hoạt động và liên hệ với kiến thức đã học, tạo ảnh minh họa chính xác và dẫn link nguồn uy tín.';
function containsLatex(text){return /\$\$|\$[^$\r\n]+\$|\\(?:[a-zA-Z]+|[()[\]])/.test(String(text||''));}
function curiosityRequest(plan={}){
 const details=plan.editorial_details||{};
 return [plan.instruction,details.application,details.source_note].filter(Boolean).join('. ')||curiosityDefault;
}
function methodRequest(plan={}){
 const details=plan.editorial_details||{};
 const audience={parents:'Dành cho phụ huynh',both:'Dành cho học sinh và phụ huynh'}[details.audience];
 return [plan.instruction,details.article,audience].filter(Boolean).join('. ')||methodDefault;
}
function mistakeRequest(plan={}){
 const details=plan.editorial_details||{};
 return [plan.instruction,details.question,details.misconception].filter(Boolean).join('. ')||mistakeDefault;
}
function challengeRequest(plan={}){
 const details=plan.editorial_details||{};
 const difficulty={medium:'Mức độ vận dụng',advanced:'Mức độ vận dụng cao'}[details.difficulty];
 return [plan.instruction,details.question,difficulty].filter(Boolean).join('. ')||challengeDefault;
}
function materialRequest(plan={}){
 const spec=plan.material_spec||{},details=plan.editorial_details||{};
 if(spec.mode==='natural')return plan.instruction||materialDefault;
 const parts=[plan.instruction,details.focus_note];
 if(details.focus==='practice')parts.unshift('Đề luyện tập');else if(details.focus==='review')parts.unshift('Đề ôn tập');
 if(spec.count&&spec.count!==6)parts.push(`${spec.count} câu`);
 if(spec.duration&&spec.duration!==45)parts.push(`${spec.duration} phút`);
 if(spec.series)parts.push(spec.series);
 if(spec.level&&spec.level!=='Nhận biết, thông hiểu, vận dụng và vận dụng cao')parts.push(spec.level);
 return parts.filter(Boolean).join('. ')||materialDefault;
}
function sanitize(slug,input){const data={};for(const [key,,kind,options] of fields[slug]||[]){const value=input?.[key];if(kind==='checkbox')data[key]=value===true;else if(kind==='select')data[key]=options.some(o=>o[0]===value)?value:options[0][0];else data[key]=String(value||'').trim().slice(0,12000);}return data;}
return {fields,prompts,sanitize,materialDefault,materialRequest,mistakeDefault,mistakeRequest,challengeDefault,challengeRequest,methodDefault,methodRequest,curiosityDefault,curiosityRequest,containsLatex};
});
