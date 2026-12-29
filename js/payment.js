/* ==========================================================================
   js/payment.js — bill estimate section helper

   The Pay Bill section now estimates the tariff only. The site takes no
   payment, so it shows no UPI controls, QR code or payee details.

   The markup in index.html still carries the old payment block, so this script
   removes it before the app draws the section. It also gives js/app.js a small
   stub for the payment helpers that code still calls while drawing the
   estimate.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  var TEXT_FIXES = {
    title: [["Pay Bill (UPI)", "Bill Estimate"]],
    summary: [
      ["Amount payable", "Estimated bill amount"],
      ["Amount for this day", "Estimated amount for this day"]
    ],
    strip: [
      ["Pay this bill", "Estimate this bill"],
      ["set the amount charged on the Pay Bill page", "set the amount in the bill estimate"]
    ],
    toast: [["Bill on the Pay Bill page is now", "The bill estimate is now"]]
  };

  function drop(selector) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), function (node) {
      if (node && node.parentNode) node.parentNode.removeChild(node);
    });
  }

  function fixText(node, pairs) {
    if (!node) return;
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null);
    var text;
    while ((text = walker.nextNode())) {
      for (var i = 0; i < pairs.length; i++) {
        if (text.nodeValue.indexOf(pairs[i][0]) !== -1) {
          text.nodeValue = text.nodeValue.split(pairs[i][0]).join(pairs[i][1]);
        }
      }
    }
  }

  /* Rewrites the few payment words js/app.js still prints. */
  function watchText(node, pairs) {
    if (!node || typeof MutationObserver === "undefined") return;
    fixText(node, pairs);
    var observer = new MutationObserver(function () { fixText(node, pairs); });
    observer.observe(node, { childList: true, subtree: true, characterData: true });
  }

  function tidyEstimate() {
    var section = document.getElementById("sec-payment");
    if (!section) return;

    var navBtn = document.querySelector('.nav-btn[data-sec="payment"]');
    if (navBtn) navBtn.textContent = "Bill Estimate";

    var heading = section.querySelector(".card-head .card-title");
    if (heading) heading.textContent = "Estimate your electricity bill";

    /* drop the id so js/app.js leaves the static badge text alone */
    var badge = document.getElementById("payModeBadge");
    if (badge) {
      badge.removeAttribute("id");
      badge.className = "badge badge-green";
      badge.textContent = "Tariff estimate";
    }

    var seg = section.querySelector(".seg");
    if (seg) seg.setAttribute("aria-label", "What to estimate");

    /* remove the UPI controls: app picker, pay buttons, hint, QR and status */
    Array.prototype.forEach.call(section.querySelectorAll("h4.card-subtitle"), function (h) {
      if (/UPI/i.test(h.textContent) && h.parentNode) h.parentNode.removeChild(h);
    });
    drop("#payApps");
    drop(".pay-actions");
    drop("#payHint");
    drop("#payQrBlock");
    drop("#payStatus");

    /* remove the payment history card and the bill copy / receipt card */
    var countBadge = document.getElementById("payCountBadge");
    if (countBadge && countBadge.closest) {
      var historyCard = countBadge.closest(".card");
      if (historyCard && historyCard.parentNode) historyCard.parentNode.removeChild(historyCard);
    }
    drop("#receiptCard");
    drop("#receiptSheet");

    /* the forecast link in the summary jumps to the prediction section */
    var summary = document.getElementById("payBillSummary");
    if (summary && summary.parentNode) {
      if (!document.getElementById("payEstimateNote")) {
        var note = document.createElement("p");
        note.className = "hint";
        note.id = "payEstimateNote";
        note.textContent = "Estimate only — this page does not take payments. Pay your bill through your electricity board.";
        summary.parentNode.insertBefore(note, summary.nextSibling);
      }
      summary.addEventListener("click", function (evt) {
        if (!evt.target.closest("[data-pay-action='forecast']")) return;
        var btn = document.querySelector('.nav-btn[data-sec="prediction"]');
        if (btn) btn.click();
      });
    }

    watchText(document.querySelector("title"), TEXT_FIXES.title);
    watchText(document.getElementById("pageTitle"), TEXT_FIXES.title);
    watchText(document.getElementById("payBillSummary"), TEXT_FIXES.summary);
    watchText(document.getElementById("predBillStrip"), TEXT_FIXES.strip);
    watchText(document.getElementById("toastBox"), TEXT_FIXES.toast);
  }

  /* Stub for the payment helpers in js/app.js. It never builds a payment. */
  window.VP.payment = {
    CONFIG: { payeeName: "", payeeVpa: "", brandName: "", businessName: "", currency: "INR" },
    APPS: [],
    appById: function () { return { id: "none", name: "" }; },
    buildUpiLink: function () { return ""; },
    openApp: function () { return false; },
    newTxnRef: function () { return "EST" + Date.now().toString(36).toUpperCase(); },
    receiptNumber: function () { return ""; },
    receiptHTML: function () { return ""; },
    money: function (n) { return "₹" + (Math.round(Number(n) * 100) / 100).toFixed(2); }
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", tidyEstimate);
  } else {
    tidyEstimate();
  }
})();
