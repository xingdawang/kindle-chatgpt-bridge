(function () {
  "use strict";

  var extractor = window.KindleExtractor;
  var documentEpoch = String(Date.now()) + "-" + Math.random().toString(36).slice(2);
  var clientRevision = 0;
  var mutationTimer = null;
  var settlingTimer = null;
  var lastExtractionAt = 0;
  var lastContentHash = "";
  var lastContentChangeAt = Date.now();
  var lastUrl = location.href;
  var lastRecentsHash = "";
  var generationEpoch = "";
  var debounceMs = 600;
  var blobImageCache = {};
  var blobImageInflight = {};
  var blobImageFailed = {};

  function sendMessage(message) {
    try {
      return chrome.runtime.sendMessage(message).catch(function () { return null; });
    } catch (_error) {
      return Promise.resolve(null);
    }
  }

  function statusFor(raw, contentHash) {
    if (raw.page.native_streaming) {
      if (!generationEpoch) {
        generationEpoch = String(Date.now());
      }
      return "streaming";
    }
    if (contentHash !== lastContentHash) {
      lastContentChangeAt = Date.now();
    }
    if (raw.messages.length && Date.now() - lastContentChangeAt < 1800) {
      return "settling";
    }
    generationEpoch = "";
    return raw.messages.length ? "complete" : "loading";
  }

  function imageBlocks(raw) {
    var result = [];
    var messages = raw.messages || [];
    for (var messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
      var blocks = messages[messageIndex].blocks || [];
      for (var blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
        if (blocks[blockIndex].type === "image") {
          result.push(blocks[blockIndex]);
        }
      }
    }
    return result;
  }

  function applyBlobImageCache(raw) {
    var blocks = imageBlocks(raw);
    for (var i = 0; i < blocks.length; i += 1) {
      if (blobImageCache[blocks[i].src]) {
        blocks[i].src = blobImageCache[blocks[i].src];
      }
    }
  }

  function hydrateBlobImages(raw) {
    var blocks = imageBlocks(raw);
    for (var i = 0; i < blocks.length; i += 1) {
      (function (source) {
        if (
          !/^blob:/i.test(source) ||
          blobImageCache[source] ||
          blobImageInflight[source] ||
          blobImageFailed[source]
        ) {
          return;
        }
        blobImageInflight[source] = true;
        fetch(source).then(function (response) {
          if (!response.ok) {
            throw new Error("Blob image unavailable");
          }
          return response.blob();
        }).then(function (blob) {
          if (!/^image\/(png|jpeg|gif|webp|bmp)$/i.test(blob.type) || blob.size > 12 * 1024 * 1024) {
            throw new Error("Unsupported blob image");
          }
          return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(String(reader.result || "")); };
            reader.onerror = reject;
            reader.readAsDataURL(blob);
          });
        }).then(function (dataUrl) {
          blobImageCache[source] = dataUrl;
          scheduleExtraction("blob-image-ready", true);
        }).catch(function () {
          blobImageFailed[source] = true;
        }).finally(function () {
          delete blobImageInflight[source];
        });
      }(String(blocks[i].src || "")));
    }
  }

  function runExtraction(reason) {
    clearTimeout(mutationTimer);
    mutationTimer = null;
    lastExtractionAt = Date.now();
    var raw;
    try {
      raw = extractor.extract({ recentLimit: 25 });
    } catch (error) {
      sendMessage({
        type: "extractorError",
        error: String(error && error.message || error)
      });
      return;
    }
    applyBlobImageCache(raw);
    var contentHash = extractor.hashText(JSON.stringify({
      page: raw.page,
      messages: raw.messages
    }));
    var status = statusFor(raw, contentHash);
    raw.page.status = status;
    raw.page.generation_epoch = generationEpoch;
    clientRevision += 1;
    sendMessage({
      type: "snapshot",
      snapshot: {
        client_revision: clientRevision,
        document_epoch: documentEpoch,
        page: raw.page,
        messages: raw.messages,
        diagnostics: raw.diagnostics
      },
      reason: reason || "mutation"
    });
    var recentsHash = extractor.hashText(JSON.stringify(raw.recents));
    if (recentsHash !== lastRecentsHash) {
      lastRecentsHash = recentsHash;
      sendMessage({
        type: "recents",
        recents: raw.recents,
        document_epoch: documentEpoch
      });
    }
    hydrateBlobImages(raw);
    lastContentHash = contentHash;
    clearTimeout(settlingTimer);
    if (status === "settling") {
      settlingTimer = setTimeout(function () {
        runExtraction("settled");
      }, 1900);
    }
  }

  function scheduleExtraction(reason, immediate) {
    if (immediate) {
      clearTimeout(mutationTimer);
      mutationTimer = setTimeout(function () {
        runExtraction(reason);
      }, 0);
      return;
    }
    if (mutationTimer) {
      return;
    }
    var elapsed = Date.now() - lastExtractionAt;
    var delay = Math.max(0, debounceMs - elapsed);
    mutationTimer = setTimeout(function () {
      runExtraction(reason);
    }, delay);
  }

  function heartbeat() {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      documentEpoch = String(Date.now()) + "-" + Math.random().toString(36).slice(2);
      generationEpoch = "";
      lastContentHash = "";
      scheduleExtraction("navigation", true);
    }
    sendMessage({ type: "heartbeat" });
  }

  var observedRoot = document.body || document.documentElement;
  var observer = new MutationObserver(function () {
    scheduleExtraction("mutation", false);
  });
  observer.observe(observedRoot, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["href", "aria-label", "data-message-author-role"]
  });

  chrome.runtime.onMessage.addListener(function (message, _sender, sendResponse) {
    if (message && message.type === "extractNow") {
      scheduleExtraction(message.reason || "requested", true);
      sendResponse({ ok: true });
      return;
    }
    if (message && message.type === "prepareForceSync") {
      var safety = extractor._reloadSafety();
      sendResponse({
        ok: true,
        safe: safety.safe,
        streaming: safety.streaming,
        has_draft: safety.has_draft,
        document_epoch: documentEpoch
      });
    }
  });

  window.addEventListener("pageshow", function () {
    scheduleExtraction("pageshow", true);
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) {
      scheduleExtraction("visible", true);
    }
  });
  window.addEventListener("focus", function () {
    scheduleExtraction("focus", true);
  });

  setInterval(heartbeat, 1000);
  scheduleExtraction("initial", true);
}());
