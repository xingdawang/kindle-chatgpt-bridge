(function () {
  "use strict";

  var status = document.getElementById("settings-status");
  var groups = document.querySelectorAll(".choice-group[data-setting]");

  function markSelected(group, value) {
    var buttons = group.querySelectorAll("button[data-value]");
    for (var i = 0; i < buttons.length; i += 1) {
      var selected = buttons[i].getAttribute("data-value") === value;
      buttons[i].setAttribute("aria-pressed", selected ? "true" : "false");
      buttons[i].className = selected ? "choice-selected" : "";
    }
  }

  function choose(group, value) {
    var key = group.getAttribute("data-setting");
    try {
      localStorage.setItem(key, value);
      markSelected(group, value);
      window.KindleUI.applyDisplaySettings();
      status.textContent = "已保存";
      setTimeout(function () {
        status.textContent = "点击选项后自动保存";
      }, 1600);
    } catch (_error) {
      status.textContent = "浏览器无法保存设置";
    }
  }

  for (var groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    (function (group) {
      var key = group.getAttribute("data-setting");
      var fallback = group.getAttribute("data-default") || "";
      markSelected(group, window.KindleUI.readSetting(key, fallback));
      var buttons = group.querySelectorAll("button[data-value]");
      for (var buttonIndex = 0; buttonIndex < buttons.length; buttonIndex += 1) {
        buttons[buttonIndex].addEventListener("click", function () {
          choose(group, this.getAttribute("data-value") || fallback);
        });
      }
    }(groups[groupIndex]));
  }
}());
