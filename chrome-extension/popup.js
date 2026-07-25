"use strict";

var connection = document.getElementById("connection");
var details = document.getElementById("details");

function showStatus() {
  chrome.runtime.sendMessage({ type: "status" }).then(function (status) {
    connection.textContent = status.connected ? "Connected" : "Local service not found";
    connection.className = status.connected ? "ok" : "bad";
    details.textContent = status.base || "Run start.sh on the Mac.";
  });
}

document.getElementById("select-current").addEventListener("click", function () {
  chrome.tabs.query({ active: true, currentWindow: true }).then(function (tabs) {
    if (!tabs.length) {
      throw new Error("No active tab");
    }
    return chrome.runtime.sendMessage({ type: "setCurrentTab", tabId: tabs[0].id });
  }).then(function (result) {
    if (!result.ok) {
      throw new Error(result.error || "Could not select tab");
    }
    details.textContent = "This ChatGPT tab is now Current.";
    showStatus();
  }).catch(function (error) {
    details.textContent = error.message;
    details.className = "bad";
  });
});

document.getElementById("rediscover").addEventListener("click", function () {
  connection.textContent = "Searching…";
  chrome.runtime.sendMessage({ type: "rediscover" }).then(function (result) {
    if (!result.ok) {
      throw new Error(result.error || "Not found");
    }
    showStatus();
  }).catch(function (error) {
    connection.textContent = "Local service not found";
    connection.className = "bad";
    details.textContent = error.message;
  });
});

document.getElementById("options").addEventListener("click", function () {
  chrome.runtime.openOptionsPage();
});

showStatus();
