window.RollerDoorAdmin = (() => {
  const panel = document.getElementById("rollerDoor");
  const status = document.getElementById("rollerDoorStatus");
  const feedback = document.getElementById("rollerDoorFeedback");
  const history = document.getElementById("rollerDoorHistory");
  const buttons = [...panel.querySelectorAll("[data-door-command]")];
  const actions = { open: "Mở", stop: "Dừng", close: "Đóng" };
  const states = {
    queued: "Đang chờ laptop",
    claimed: "Laptop đang xử lý",
    accepted: "Tuya đã nhận lệnh",
    rejected: "Tuya từ chối lệnh",
    unknown: "Chưa xác nhận kết quả",
    expired: "Đã hết hạn",
    cancelled: "Đã hủy",
  };
  let interval;
  let pending = false;

  async function update(action) {
    if (pending || document.hidden) return;
    pending = true;
    for (const button of buttons) button.disabled = true;
    try {
      const params = action ? { p_action: action, p_id: crypto.randomUUID() } : {};
      const { data, error } = await window.sb.rpc("roller_door_admin", params);
      if (error) throw error;
      status.textContent = data.bridge_online
        ? `Laptop đã kết nối · Tuya: ${data.device_online === true ? "Online" : data.device_online === false ? "Offline" : "Chưa xác định"}${data.control_enabled ? "" : " · Chế độ chỉ đọc"}`
        : "Laptop chưa kết nối.";
      history.replaceChildren(...data.history.map(row => {
        const item = document.createElement("li");
        item.textContent = `${new Date(row.created_at).toLocaleString("vi-VN")} · ${actions[row.action]} · ${states[row.status]}`;
        return item;
      }));
      if (action) feedback.textContent = "Đã ghi lệnh vào hàng đợi.";
      for (const button of buttons) {
        button.disabled = !data.control_enabled ||
          (button.dataset.doorCommand !== "stop" && data.device_online !== true);
      }
    } catch (error) {
      if (action) {
        feedback.textContent = error.message === "Another door command is in progress"
          ? "Một lệnh khác đang được xử lý. Bạn có thể dùng Dừng."
          : "Chưa xác nhận được lệnh. Xem nhật ký trước khi thao tác lại.";
      } else {
        status.textContent = "Không đọc được trạng thái cửa cuốn.";
      }
    } finally {
      pending = false;
    }
  }

  for (const button of buttons) button.addEventListener("click", () => {
    const action = button.dataset.doorCommand;
    if (action !== "stop" && !window.confirm(`Gửi lệnh ${actions[action].toLowerCase()} cửa cuốn MindUp?`)) return;
    void update(action);
  });

  return {
    open() {
      void update();
      interval = setInterval(() => void update(), 3000);
    },
    close() {
      clearInterval(interval);
    },
  };
})();
