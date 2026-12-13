# Bộ đọc caption tiếng Việt (không cần LLM)

`src/core/viCaption.ts` đọc caption nhập hàng ký gửi viết tự do bằng tiếng Việt và trả về nhà ký gửi, danh mục, giá nhập, giá bán, số lượng, tên món, cảnh báo và độ tin cậy. Không gọi mạng, không gọi LLM, chạy trong vài phần nghìn giây.

## Dùng ở đâu

- `parseInventoryCaption` (src/core/captionParser.ts) gọi bộ đọc trước. Chỉ khi bộ đọc thiếu trường thì mới cần đến LLM (nếu có truyền vào); trường LLM trả về được ưu tiên, trường còn thiếu lấy từ bộ đọc.
- `sanitizeVND` hiểu thêm `1tr2`, `1,2 triệu`, `350 nghìn`, `2 củ`.
- Node **Parse + Sanitize + SKU** trong `n8n/workflows/inventory_intake.json` chứa đúng mã của `viCaption.ts`, sinh bằng `npm run sync:captions`. Test `tests/n8nCaptionNode.test.ts` báo lỗi nếu hai bên lệch nhau.

## Luồng n8n sau khi sửa

- Thêm node **Gate Parsed**: caption chưa đủ thông tin thì đi thẳng sang **Send Retry Message** với câu hỏi cụ thể ("Caption còn thiếu giá nhập..."), không chạm tới cơ sở dữ liệu. Trước đây luồng vẫn chạy tiếp vào bước tạo nhà ký gửi và ghi kho.
- **Find/Create Consignor**, **Insert inventory** và **Send Confirm Keyboard** đọc dữ liệu từ node Parse (`$('Parse + Sanitize + SKU').item.json`). Trước đây chúng đọc `$json.parsed`, `$json.sku`, `$json.staff_context` từ kết quả câu SQL liền trước, nơi các trường này không tồn tại.
- Nhà ký gửi mới được lưu với tên hiển thị thật ("Bảo Ngọc") thay vì lặp lại mã ("BAO_NGOC").
- Màn hình xác nhận hiện thêm tên món và các cảnh báo (giá bán thấp hơn giá nhập, đoán danh mục do gõ sai...).
- Thêm node **Load Consignors** giữa **Gate Valid** và node Parse: lấy danh sách nhà ký gửi đang hoạt động của shop (`code`, `display_name`) và đưa vào bộ đọc, để caption ghi "chị Mai" được ghi vào đúng nhà ký gửi đã có thay vì tạo thêm một người trùng.

## Khớp nhà ký gửi với danh sách của shop

Nhân viên hiếm khi gõ đúng họ tên đầy đủ như lúc tạo nhà ký gửi. Bộ đọc so tên trong caption với danh sách của shop theo ba mức:

1. **Trùng tên** sau khi bỏ dấu và chữ hoa ("nguyen thi mai" = "Nguyễn Thị Mai").
2. **Tên gọi**: một hoặc hai chữ cuối khớp với phần cuối của một tên dài hơn ("chị Mai" → Nguyễn Thị Mai).
3. **Gõ sai một chữ**: cùng số chữ, chỉ khác đúng một chữ, chữ đó dài từ 4 ký tự và sai đúng một ký tự ("Heang Bao Hang" → Hoàng Bảo Hằng).

Chỉ một người khớp thì bộ đọc dùng người đó và báo lại trong cảnh báo (`Mình hiểu "Mai" là Nguyễn Thị Mai (KS01).`). Nhiều người khớp thì bộ đọc không đoán mà hỏi lại kèm danh sách (`"Lan" khớp với 2 nhà ký gửi: ... Bạn ghi rõ họ tên hoặc mã nhé.`), kể cả khi shop có nhà ký gửi mặc định. Người mới chỉ trùng tên gọi với người đã có ("Phạm Thị Mai" khi shop đã có "Nguyễn Thị Mai") vẫn là người mới.

`tests/consignorBench.test.ts` dựng 3 shop có 15 nhà ký gửi và 200 caption mỗi shop (tests/fixtures/captions/roster.ts): họ tên đầy đủ, không dấu, "chị/anh + tên", chỉ tên, gõ sai, mã, người mới, người mới trùng tên gọi.

| Shop | Trước: đúng / tạo trùng / gộp nhầm | Sau: đúng / tạo trùng / gộp nhầm |
|---|---|---|
| seed 1 | 64.5% / 35.5% / 0% | 96% / 3.5% / 0% |
| seed 2 | 69% / 31% / 0% | 97% / 3% / 0% |
| seed 3 | 65% / 35% / 0% | 97% / 3% / 0% |

Số hỏi lại không cần thiết là 0–0.5%. Phần trùng còn lại là lỗi gõ trong chữ ngắn (dưới 4 ký tự, như "Lê"/"Lý"), cố ý để như vậy vì khớp chúng sẽ gộp nhầm hai người khác nhau.

## Đo lường

`npm run bench:captions` chạy 3 bộ 400 caption sinh ngẫu nhiên có hạt giống cố định (tests/fixtures/captions/corpus.ts): 8 kiểu viết (dấu phẩy, gạch ngang, câu nói, đảo thứ tự, nhiều dòng...), 10 định dạng giá, lỗi gõ danh mục, emoji.

| Bộ | Cách cũ (tách 4 trường): đúng / sai / phải hỏi | Bộ đọc mới: đúng / sai / phải hỏi |
|---|---|---|
| seed 1 | 1.3% / 1.3% / 97.5% | 99% / 0% / 1% |
| seed 2 | 2.8% / 0% / 97.3% | 99.3% / 0% / 0.8% |
| seed 3 | 2% / 0.3% / 97.8% | 99.8% / 0% / 0.3% |

Thêm 25 caption viết tay theo kiểu khác bộ sinh (tests/fixtures/captions/handwritten.ts): đọc đúng 25/25.

## Giới hạn

- Bộ caption sinh ngẫu nhiên được viết cùng lúc với bộ đọc, nên con số trên là lưới chống thoái lui, không phải độ chính xác trên caption thật của shop. Nên bổ sung caption thật (đã ẩn tên) vào `handwritten.ts` khi có.
- Khi có hai giá mà không có chữ "nhập"/"bán", bộ đọc coi giá nhỏ hơn là giá nhập và giảm độ tin cậy.
- Tên nhà ký gửi không có chữ "chị/anh/shop..." đi trước là đoán; nếu shop truyền danh sách nhà ký gửi (`consignors`) thì bộ đọc khớp theo tên và mã đã biết.
- Gõ sai trong chữ ngắn (họ hoặc tên dưới 4 ký tự) không được sửa, nên vẫn có thể tạo nhà ký gửi trùng; nhân viên gộp tay khi thấy.
- Đọc "hàng của X" là tên X (trước đây đọc nhầm thành "Hàng X").
