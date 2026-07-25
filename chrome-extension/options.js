"use strict";

var port = document.getElementById("port");
var span = document.getElementById("span");
var status = document.getElementById("status");

chrome.storage.local.get(["preferredPort", "portSearchSpan"]).then(function (stored) {
  port.value = stored.preferredPort || 8766;
  span.value = stored.portSearchSpan === undefined ? 50 : stored.portSearchSpan;
});

document.getElementById("save").addEventListener("click", function () {
  var preferredPort = Math.min(65535, Math.max(1024, Number(port.value || 8766)));
  var portSearchSpan = Math.min(100, Math.max(0, Number(span.value || 0)));
  chrome.storage.local.set({
    preferredPort: preferredPort,
    portSearchSpan: portSearchSpan
  }).then(function () {
    return chrome.runtime.sendMessage({ type: "rediscover" });
  }).then(function () {
    status.textContent = "Saved.";
    setTimeout(function () { status.textContent = ""; }, 1500);
  }).catch(function () {
    status.textContent = "Saved; service is currently offline.";
  });
});
