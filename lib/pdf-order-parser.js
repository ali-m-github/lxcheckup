/* pdf-order-parser.js — Najdi Group Delivery "Paid Orders" PDF reader.
 *
 * READ-ONLY parsing helpers shared by the dashboard (browser global
 * `PdfOrderParser`) and the node test script (module.exports).
 *
 * The report is a text-based PDF printed from systemtunes.com/najdi.
 * Each order row is laid out on a fixed x-grid (PDF points). The tricky
 * part: pdf.js merges neighbouring cells into single text items when they
 * sit close together, so phone digits can run directly into the money
 * columns (e.g. "961 7871741502.500-2.50Delivered"). We therefore work
 * from the raw text items (x, y, str) instead of concatenated lines.
 *
 * Column x-boundaries (derived from the header row of the real report and
 * verified against the footer "Orders Sum:" + header "USD:" totals):
 *
 *   [ 53,  75)  Order ID            (45243)
 *   [ 75, 110)  Ref. ID             (may wrap onto a second line!)
 *   [110, 163)  Cust. Name          (often "== =" garbage + Arabic)
 *   [163, 292)  Address             (English + Arabic, may wrap)
 *   [292, 325)  Date + time         (date on the row line, time below)
 *   [325, 380)  Phone #             ("961 78717415" — 961 = country code)
 *   [380, 420)  Amount USD          (order amount; == Libanex `amount`)
 *   [420, 453)  Fees USD            (delivery fee)
 *   [453, 476)  Paid LBP
 *   [476, 508)  Paid USD            (= Amount − Fees; may be negative)
 *   [508,  ∞ )  Status              (Delivered / Cancel)
 *
 * Row anchoring: the phone cell is the most reliable per-row marker, so
 * every text item matching /^961[\s]?\d/ inside the phone zone starts an
 * order row. Money/status cells are collected on the same visual line
 * (y within a few points). The date sits slightly above the phone line;
 * the time slightly below. Ref. IDs like "43825 3075- 1796235057" wrap
 * across lines — we only need the Order ID (left of x=75), which stays
 * on the row line.
 */
(function (root, factory){
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.PdfOrderParser = factory();
})(typeof self !== "undefined" ? self : this, function (){
  "use strict";

  var X = {
    refId: 75,      // end of Order ID column
    phone: 325,     // start of Phone column
    money: 380,     // start of Amount USD column
    fees: 420,      // start of Fees USD column
    lbp: 453,       // start of Paid LBP column
    paid: 476,      // start of Paid USD column
    status: 508     // start of Status column
  };

  function colOf(x){
    if (x < X.refId) return "id";
    if (x < X.phone) return "mid";
    if (x < X.money) return "phone";
    if (x < X.fees) return "amount";
    if (x < X.lbp) return "fees";
    if (x < X.paid) return "lbp";
    if (x < X.status) return "paid";
    return "status";
  }

  function toNum(s){
    s = String(s).trim().replace(/,/g, "");
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }

  /* Extract text items from a pdf.js document → flat array. */
  function collectItems(doc){
    var out = [];
    var pPromise = Promise.resolve();
    for (var p = 1; p <= doc.numPages; p++){
      pPromise = pPromise.then(function (pageNo){
        return doc.getPage(pageNo).then(function (page){
          return page.getTextContent().then(function (tc){
            for (var i = 0; i < tc.items.length; i++){
              var it = tc.items[i];
              if (!it.str || !it.str.trim()) continue;
              out.push({
                page: pageNo,
                x: it.transform[4],
                y: it.transform[5],
                s: it.str
              });
            }
          });
        });
      }.bind(null, p));
    }
    return pPromise.then(function (){ return out; });
  }

  /* items → order rows. Pure function of the collected text items. */
  function buildRows(items){
    // Order rows are anchored on the phone cell: "961 …" inside the phone zone.
    var phoneRe = /^961[\s]?\d[\d\s]*$/;
    var phoneRows = items
      .filter(function (it){ return it.x >= X.phone && it.x < X.money && phoneRe.test(it.s.trim()); })
      .sort(function (a,b){ return a.page - b.page || b.y - a.y; });
    var dateItems = items.filter(function (it){
      return it.x >= 290 && it.x < X.phone && /^\d{4}-\d{2}-\d{2}$/.test(it.s.trim());
    });
    var timeItems = items.filter(function (it){
      return it.x >= 290 && it.x < X.phone && /^\d{2}:\d{2}:\d{2}$/.test(it.s.trim());
    });

    var rows = [];
    for (var i = 0; i < phoneRows.length; i++){
      var pr = phoneRows[i];
      // money/status cells sharing the phone's visual line (± a few points)
      var cols = {};
      var cells = items.filter(function (it){
        return it.page === pr.page && it.y >= pr.y - 3 && it.y <= pr.y + 9 &&
               it !== pr && it.x >= X.money;
      });
      for (var c = 0; c < cells.length; c++){
        var col = colOf(cells[c].x);
        (cols[col] = cols[col] || []).push(cells[c].s.trim());
      }
      // date: nearest date cell at or slightly above the phone line
      var date = "", best = null;
      for (var d = 0; d < dateItems.length; d++){
        var di = dateItems[d];
        if (di.page !== pr.page) continue;
        if (di.y >= pr.y - 4 && di.y <= pr.y + 40 && (best === null || di.y > best.y)) best = di;
      }
      if (best) date = best.s.trim();
      // time: on the line just below the phone line
      var time = "";
      for (var t = 0; t < timeItems.length; t++){
        var ti = timeItems[t];
        if (ti.page === pr.page && ti.y >= pr.y - 14 && ti.y < pr.y){ time = ti.s.trim(); break; }
      }
      // Order ID: numeric cell left of x=75 on the same line
      var oid = "", oidBest = null;
      for (var o = 0; o < items.length; o++){
        var oi = items[o];
        if (oi.page !== pr.page || oi.x >= X.refId) continue;
        if (!/^\d+$/.test(oi.s.trim())) continue;
        if (oi.y >= pr.y - 2 && oi.y <= pr.y + 14 && (oidBest === null || oi.y > oidBest.y)) oidBest = oi;
      }
      if (oidBest) oid = oidBest.s.trim();

      var phoneRaw = pr.s.trim();
      var allDigits = phoneRaw.replace(/\D/g, "");           // 961 + significant digits
      var sig = allDigits.replace(/^961/, "");               // strip country code

      rows.push({
        order_id_pdf: oid,
        date: date,
        time: time,
        phone_raw: phoneRaw,
        phone_sig: sig,                       // significant digits, no 961
        amount: toNum((cols.amount || []).join("")),   // Amount USD  (== Libanex amount)
        fees: toNum((cols.fees || []).join("")),       // Fees USD
        paid_lbp: toNum((cols.lbp || []).join("")),
        paid_usd: toNum((cols.paid || []).join("")),   // Paid USD = amount − fees
        status: (cols.status || []).join(" "),
        raw_cells: cells.map(function (cc){ return cc.x.toFixed(0) + ":" + cc.s.trim(); }).join(" ")
      });
    }
    return rows;
  }

  /* Parse the "Total Orders: N", header "USD: …" and footer "Orders Sum:"
     lines from the raw text, for cross-validation of the extracted rows. */
  function parseTotals(items){
    var text = items.map(function (it){ return it.s; }).join(" ");
    var totalOrders = null, headerUsd = null, sumLine = null;
    var m = text.match(/Total Orders:\s*([\d,]+)/);
    if (m) totalOrders = Number(m[1].replace(/,/g, ""));
    m = text.match(/USD:\s*([\d,]+\.?\d*)/);
    if (m) headerUsd = Number(m[1].replace(/,/g, ""));
    // footer: "Orders Sum: <amount> <fees> <lbp> <paid>" — numbers may be split
    // across items; grab the four numeric tokens following "Orders Sum:"
    m = text.match(/Orders\s+Sum:\s*((?:[\d,]+\.?\d*|-?\d+)(?:\s+(?:[\d,]+\.?\d*|-?\d+)){3})/);
    if (m) sumLine = m[1].split(/\s+/).map(function (s){ return Number(s.replace(/,/g, "")); });
    return { total_orders: totalOrders, header_usd: headerUsd, sum_line: sumLine };
  }

  /* Full pipeline: pdf.js document → { rows, totals }. */
  function parseDocument(doc){
    return collectItems(doc).then(function (items){
      return { rows: buildRows(items), totals: parseTotals(items) };
    });
  }

  return {
    X: X,
    colOf: colOf,
    toNum: toNum,
    collectItems: collectItems,
    buildRows: buildRows,
    parseTotals: parseTotals,
    parseDocument: parseDocument
  };
});