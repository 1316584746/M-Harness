/* 必须在 React / CSS 模块之前同步执行：按本机主题立刻打 data-theme，避免深色用户启动时先闪一帧浅色残影 */
(function () {
  try {
    var t = localStorage.getItem("theme") === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
    document.documentElement.style.background = t === "dark" ? "#181818" : "#f7f7f8";
  } catch (_) {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.style.background = "#181818";
  }
})();
