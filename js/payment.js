/* ==========================================================================
   js/payment.js — UPI bill payment to the owner's FamPay wallet
   How it works:
     1. The QR and the "Pay" button carry a UPI intent for the payee's wallet
        with the bill amount, a bill note and a transaction reference already
        filled in (`buildUpiLink`), so the payer cannot change the amount in
        the app before approving.
     2. The payer approves in their UPI app, which hands control back to the
        site (`url=` parameter, or the tab coming back to the front). The bill
        copy is issued only at that point, and stays "awaiting confirmation".
     3. A payment to a personal wallet (9363910805@fam) cannot be checked by
        this site or by any API — only the payee's FamPay app sees the credit —
        so nothing here is ever stamped "verified" on its own, and nothing is
        marked paid on the strength of a typed reference.

   The real handle lives in `PAYEE` below and stays inside the QR and the
   copied link. The page shows the business name and a masked UPI ID only.
   ========================================================================== */
(function () {
  "use strict";
  window.VP = window.VP || {};

  /* Real destination of the money. It stays in the QR and in the copied link,
     but the page shows only the business name and a masked UPI ID. */
  var PAYEE = {
    vpa: "9363910805@fam",
    name: "Rishi R"
  };

  /* What the page shows. `payeeVpa` here is a mask, never the real handle. */
  var DEFAULTS = {
    payeeVpa: "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022",
    payeeName: "VoltPredict AI",
    brandName: "TANGEDCO (TNEB)",      /* printed on the bill receipt */
    businessName: "VoltPredict AI",
    currency: "INR"
  };

  var CONFIG = {};
  (function () {
    var override = window.VP_PAYMENT_CONFIG || {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) {
        CONFIG[k] = Object.prototype.hasOwnProperty.call(override, k) ? override[k] : DEFAULTS[k];
      }
    }
  })();

  /* Which app the payer intends to use; recorded on the receipt. */
  var APPS = [
    { id: "gpay", name: "Google Pay", tint: "#1a73e8", icon: "G" },
    { id: "phonepe", name: "PhonePe", tint: "#5f259f", icon: "Pe" },
    { id: "paytm", name: "Paytm", tint: "#00baf2", icon: "P" },
    { id: "bhim", name: "BHIM", tint: "#e2711d", icon: "B" },
    { id: "fam", name: "FamPay", tint: "#0f766e", icon: "F" }
  ];

  function appById(id) {
    for (var i = 0; i < APPS.length; i++) if (APPS[i].id === id) return APPS[i];
    return APPS[APPS.length - 1];
  }

  var APOS = String.fromCharCode(39);

  function esc(v) {
    return String(v == null ? "" : v)
      .split("&").join("&amp;")
      .split("<").join("&lt;")
      .split(">").join("&gt;")
      .split('"').join("&quot;")
      .split(APOS).join("&#39;");
  }
  function money(n) {
    return "₹" + (Math.round(Number(n) * 100) / 100).toLocaleString("en-IN", {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }
  function num(n, d) {
    return Number(n).toLocaleString("en-IN", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
  }

  function newTxnRef() {
    return "VP" + Date.now().toString(36).toUpperCase() +
      Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, "0");
  }

  function receiptNumber(payment) {
    var stamp = new Date(payment.recordedAt || payment.createdAt || Date.now());
    var seq = String(payment.txnRef || "").replace(/[^A-Z0-9]/gi, "").slice(-4) || "0000";
    return "TNEB/" + stamp.getFullYear() + "/" + seq;
  }

  /**
   * UPI intent for the payee's wallet. `am` locks the amount, `tn` carries the
   * bill so both sides can reconcile the credit, `tr` is our reference.
   * A UPI note (`tn`) is capped by the network, so it is trimmed.
   */
  function buildUpiLink(payment) {
    var p = payment || {};
    var params = [
      ["pa", PAYEE.vpa],
      ["pn", PAYEE.name],
      ["am", Number(p.amount || 0).toFixed(2)],
      ["cu", CONFIG.currency],
      ["tn", String(p.note || "Electricity bill").slice(0, 50)],
      ["tr", String(p.txnRef || "")]
    ];
    /* some UPI apps hand control back to this URL once the payment screen closes */
    if (p.returnUrl) params.push(["url", p.returnUrl]);
    return "upi://pay?" + params
      .filter(function (pair) { return pair[1] !== "" && pair[1] != null; })
      .map(function (pair) { return pair[0] + "=" + encodeURIComponent(pair[1]); })
      .join("&");
  }

  /* Opens the payment in the phone's UPI app. */
  function openApp(url) {
    if (!url) return false;
    try {
      var link = document.createElement("a");
      link.href = url;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return true;
    } catch (e) {
      return false;
    }
  }

  /* ---------------------------------------------------------------- receipt */
  function kv(label, value) {
    return "<div><span>" + esc(label) + "</span><span>" + esc(value) + "</span></div>";
  }

  function receiptHTML(payment, user, tariff) {
    var b = payment.breakdown || { lines: [], energy: 0, fixed: 0, duty: 0 };
    var confirmed = payment.status === "verified";
    var paidAt = new Date(payment.recordedAt || payment.verifiedAt || payment.createdAt || Date.now());
    var body = (user && user.city) ? user.city : "—";

    var lineRows = (b.lines || []).map(function (line) {
      return "<tr><td>" + esc(line.label) + '</td><td class="r">' + num(line.units, 0) +
        '</td><td class="r">' + num(line.rate, 2) + '</td><td class="r">' + money(line.cost) + "</td></tr>";
    }).join("");

    return '<div class="receipt' + (confirmed ? "" : " is-pending") + '">' +
      '<div class="receipt-head">' +
        "<div>" +
          '<div class="receipt-brand">' + esc(CONFIG.brandName) + "</div>" +
          '<div class="receipt-sub">Electricity bill payment receipt</div>' +
        "</div>" +
        '<div class="receipt-stamp">' + (confirmed ? "PAID" : "AWAITING") + "</div>" +
      "</div>" +
      (confirmed ? "" : '<div class="receipt-demo">REFERENCE RECORDED · the payee has not confirmed this credit yet</div>') +
      '<h2 class="receipt-title">Bill copy</h2>' +
      '<div class="receipt-meta">' +
        kv("Receipt no", payment.receiptNo || "—") +
        kv("Reported on", paidAt.toLocaleString("en-IN")) +
        kv("Consumer", user ? user.name : "—") +
        kv("Consumer number", payment.consumerNumber || "—") +
        kv("City", body) +
        kv("Tariff", tariff ? tariff.label : String(payment.tariff || "—")) +
        kv("Bill period", payment.period || "—") +
        kv("Units billed", num(payment.units || 0, Number(payment.units || 0) % 1 ? 1 : 0) + " kWh") +
      "</div>" +
      '<table class="receipt-table">' +
        '<thead><tr><th scope="col">Slab</th><th scope="col" class="r">Units</th>' +
        '<th scope="col" class="r">Rate (₹)</th><th scope="col" class="r">Amount</th></tr></thead>' +
        "<tbody>" + lineRows + "</tbody>" +
        "<tfoot>" +
          '<tr><td colspan="3">Energy charges</td><td class="r">' + money(b.energy) + "</td></tr>" +
          '<tr><td colspan="3">Fixed charge</td><td class="r">' + money(b.fixed) + "</td></tr>" +
          '<tr><td colspan="3">Electricity duty</td><td class="r">' + money(b.duty) + "</td></tr>" +
          '<tr class="total"><td colspan="3">Bill total</td><td class="r">' + money(payment.amount) + "</td></tr>" +
        "</tfoot>" +
      "</table>" +
      '<div class="receipt-pay">' +
        kv("Amount", money(payment.amount)) +
        kv("Paid to", CONFIG.businessName) +
        kv("Payment mode", "UPI · " + (payment.appName || "UPI app")) +
        kv("UPI reference (UTR)", payment.utr || "—") +
        kv("Transaction ref", payment.txnRef || "—") +
        kv("Status", confirmed ? "Confirmed by payee" : "Awaiting payee confirmation") +
      "</div>" +
      '<div class="receipt-foot">' +
        "<p>Payment of " + money(payment.amount) + " towards the " + esc(payment.period || "current") +
        " bill for consumer number " + esc(payment.consumerNumber || "—") + ".</p>" +
        "<p>" + (confirmed ? "Confirmed by the payee." :
          "The reference above was reported by the payer. Confirm the credit in the FamPay wallet before treating this bill as settled.") + "</p>" +
        '<div class="receipt-sign">Generated by VoltPredict AI · ' + esc(paidAt.toLocaleString("en-IN")) + "</div>" +
      "</div>" +
    "</div>";
  }

  /* The QR card names the business only: drop the wallet theme label that used
     to sit under the QR, mask the UPI ID and keep the real handle in the code. */
  function tidyQrCard() {
    var brand = document.querySelector(".pay-qr-brand");
    if (brand && brand.parentNode) brand.parentNode.removeChild(brand);

    var name = document.querySelector(".pay-qr-payee");
    if (name) name.textContent = CONFIG.businessName;

    var vpa = document.querySelector(".pay-qr-vpa");
    if (vpa) vpa.textContent = CONFIG.payeeVpa;

    /* the static hint in the markup still names the owner */
    var hint = document.getElementById("payHint");
    if (hint) hint.textContent = "Opens your UPI app with this bill's amount already filled in.";

    /* the tooltip repeats the raw UPI link, which holds the real handle */
    var linkHost = document.getElementById("payQrLink");
    if (linkHost && window.MutationObserver) {
      new MutationObserver(function () {
        if (linkHost.getAttribute("title")) linkHost.removeAttribute("title");
      }).observe(linkHost, { attributes: true, attributeFilter: ["title"] });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", tidyQrCard);
  } else {
    tidyQrCard();
  }

  window.VP.payment = {
    CONFIG: CONFIG,
    APPS: APPS,
    appById: appById,
    buildUpiLink: buildUpiLink,
    openApp: openApp,
    newTxnRef: newTxnRef,
    receiptNumber: receiptNumber,
    receiptHTML: receiptHTML,
    money: money
  };
})();
