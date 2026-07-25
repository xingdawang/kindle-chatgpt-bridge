"use strict";

var fs = require("fs");
var path = require("path");
var vm = require("vm");
var assert = require("assert");

global.window = {};
global.location = {
  pathname: "/",
  href: "https://chatgpt.com/"
};
global.document = {
  querySelector: function () { return null; },
  querySelectorAll: function () { return []; },
  title: "ChatGPT"
};
var source = fs.readFileSync(
  path.join(__dirname, "..", "chrome-extension", "normalizer.js"),
  "utf8"
);
vm.runInThisContext(source, { filename: "normalizer.js" });

var normalizer = global.window.KindleNormalizer;

function citationAnchor(label, hasImage) {
  return {
    textContent: label,
    className: "",
    getAttribute: function () { return ""; },
    querySelector: function () { return hasImage ? {} : null; }
  };
}

function imageElement(options) {
  return {
    naturalWidth: options.naturalWidth || 0,
    naturalHeight: options.naturalHeight || 0,
    currentSrc: options.src || "",
    src: options.src || "",
    getAttribute: function () { return "0"; },
    getBoundingClientRect: function () {
      return {
        width: options.renderedWidth || 0,
        height: options.renderedHeight || 0
      };
    },
    closest: function (selector) {
      if (selector === "button") {
        return options.inButton ? {} : null;
      }
      if (selector === "a[href]") {
        return options.linked ? {} : null;
      }
      return null;
    }
  };
}

assert.strictEqual(
  normalizer._isCompactCitation(citationAnchor("Revenue +1", true)),
  true,
  "citation links should be compact"
);
assert.strictEqual(
  normalizer._isContentImage(imageElement({
    naturalWidth: 32,
    naturalHeight: 32,
    renderedWidth: 20,
    renderedHeight: 20,
    linked: true,
    src: "https://example.com/favicon.png"
  })),
  false,
  "small linked icons should not become content images"
);
assert.strictEqual(
  normalizer._isContentImage(imageElement({
    naturalWidth: 512,
    naturalHeight: 512,
    renderedWidth: 20,
    renderedHeight: 20,
    linked: true,
    src: "https://example.com/source-mark.png"
  })),
  false,
  "large favicon assets rendered as tiny link icons should still be ignored"
);
assert.strictEqual(
  normalizer._isContentImage(imageElement({
    naturalWidth: 1024,
    naturalHeight: 768,
    renderedWidth: 420,
    renderedHeight: 315,
    linked: true,
    src: "https://files.oaiusercontent.com/generated.png"
  })),
  true,
  "large linked images should remain content images"
);

var extractorSource = fs.readFileSync(
  path.join(__dirname, "..", "chrome-extension", "extractor.js"),
  "utf8"
);
vm.runInThisContext(extractorSource, { filename: "extractor.js" });
var extractor = global.window.KindleExtractor;

function recentItem(controlLabel) {
  var control = {
    className: "",
    getAttribute: function (name) {
      return name === "aria-label" ? controlLabel : "";
    }
  };
  return {
    className: "",
    parentElement: null,
    previousElementSibling: null,
    getAttribute: function () { return ""; },
    querySelector: function () { return null; },
    querySelectorAll: function (selector) {
      return selector.indexOf("button") !== -1 && controlLabel ? [control] : [];
    }
  };
}

var pinnedItem = recentItem("Unpin conversation");
var pinnedAnchor = {
  parentElement: pinnedItem,
  closest: function () { return pinnedItem; }
};
var regularItem = recentItem("");
var regularAnchor = {
  parentElement: regularItem,
  closest: function () { return regularItem; }
};

assert.strictEqual(
  extractor._isPinnedConversation(pinnedAnchor),
  true,
  "an Unpin control should mark the conversation as pinned"
);
assert.strictEqual(
  extractor._isPinnedConversation(regularAnchor),
  false,
  "a normal conversation should not be marked as pinned"
);

assert.deepStrictEqual(
  extractor._reloadSafety(),
  { safe: true, streaming: false, has_draft: false },
  "an idle page without a draft should be safe to reload"
);

document.querySelector = function (selector) {
  return selector.indexOf("stop-button") !== -1 ? {} : null;
};
document.querySelectorAll = function () { return []; };
assert.strictEqual(
  extractor._reloadSafety().streaming,
  true,
  "a visible stop button should block force sync"
);

document.querySelector = function () { return null; };
document.querySelectorAll = function (selector) {
  if (selector.indexOf("prompt-textarea") !== -1) {
    return [{ value: "unsent draft" }];
  }
  return [];
};
assert.strictEqual(
  extractor._reloadSafety().has_draft,
  true,
  "an unsent composer draft should block force sync"
);

process.stdout.write("normalizer, extractor, and reload safety heuristics: ok\n");
