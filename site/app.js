/* Player for site/replay.json. It shows what the repository's pipeline recorded; it decides nothing itself.
   No route, override, message or owner-decision result is computed here. */
(() => {
  "use strict";

  const REPO = "https://github.com/shanelabountyai/g4-intake-desk";
  const VIEWS = [
    ["walkthrough", "Walk-through"], ["board", "Call board"], ["queue", "Approval queue"],
    ["outbox", "Outbox"], ["scorecard", "Scorecard"], ["how", "How it's built"],
  ];
  const ROUTE = { book: "Book", follow_up: "Follow up", escalate: "Escalate" };
  const KIND = { follow_up: "Follow-up", booking_confirmation: "Booking confirmation", owner_alert: "Internal alert" };
  const STATUS = { logged_not_sent: "logged, not sent", blocked_consent: "blocked: no consent",
    blocked_brand: "blocked: tone rules", suppressed_duplicate: "suppressed duplicate" };
  const G0 = { audience_consent: "audience.consent", brand_policy: "brand.policy", evaluation: "evaluation",
    health: "health", measurement: "measurement", observability: "observability" };
  const G0_WHAT = {
    audience_consent: "May this person be texted or emailed? Asked before every customer message; fails closed.",
    brand_policy: "Tone rules for customer messages: no prices, no arrival promises, short texts. Two policy versions per message.",
    evaluation: "Scores each routed intake against the labeled answer with a fixed rubric.",
    health: "Checked first. A degraded layer stops the run before any routing.",
    measurement: "One event per routed intake, with no personal data.",
    observability: "One row per router call: route, confidence, tokens and cost.",
  };

  let D = null;
  const byId = {};
  const S = { ti: 0, view: "walkthrough", stop: 0, sel: null, filter: "all", decisions: {} };

  /* ---------- tiny DOM helper: text only, never HTML strings ---------- */
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const svg = (tag, attrs, ...kids) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    for (const kid of kids) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const chip = (route) => h("span", { class: `chip ${route}` }, ROUTE[route]);
  const words = (s) => String(s).replace(/_/g, " ");
  const pct = (a, n) => `${(100 * a / n).toFixed(1)}%`;
  const fx = (x) => Number(x).toFixed(2);
  const run = () => D.runs[S.ti];
  const thr = () => run().threshold;
  const decided = () => (S.decisions[S.ti] ||= {});
  const who = (to) => to === "owner" ? "the owner" : to === "on_call_tech" ? "the on-call tech"
    : to === "unknown_caller" ? "an unknown caller" : `contact ${to}`;
  const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function go(view, extra) {
    Object.assign(S, extra || {});
    S.view = view;
    if (location.hash !== `#${view}`) history.replaceState(null, "", `#${view}`);
    render();
    window.scrollTo({ top: 0 });
  }

  /* ---------- chrome ---------- */
  function renderChrome() {
    const pending = run().queue.length - Object.keys(decided()).length;
    const tabs = document.getElementById("tabs");
    tabs.replaceChildren(...VIEWS.map(([key, label]) =>
      h("button", { type: "button", "aria-current": S.view === key ? "page" : null, onclick: () => go(key) },
        label, key === "queue" ? h("span", { class: "count", title: "items waiting for a decision" }, pending) : null)));
    const seg = document.getElementById("thresholds");
    seg.replaceChildren(...D.runs.map((r, i) =>
      h("button", { type: "button", "aria-pressed": String(i === S.ti), title: `Replay the run recorded at threshold ${fx(r.threshold)}`,
        onclick: () => { S.ti = i; render(); } }, fx(r.threshold))));
  }

  function head(title, ...paras) {
    return h("div", { class: "view-head" }, h("h2", {}, title), paras.map((p) => h("p", {}, p)));
  }

  /* ---------- the work order ---------- */
  function message(o, note) {
    return h("div", { class: "msg" },
      h("div", { class: "line" }, `${KIND[o.kind]} to ${who(o.to)} · ${o.channel} `, h("span", { class: `pill ${o.status}` }, STATUS[o.status]),
        note ? ` · ${note}` : ""),
      o.body ? h("div", { class: "body" }, o.body) : null,
      o.detail ? h("div", { class: "why" }, o.detail) : null);
  }

  function stage(name, sub, over, ...what) {
    return h("li", { class: `stage${over ? " over" : ""}` },
      h("div", { class: "who" }, h("span", { class: "label" }, name), sub ? h("small", {}, sub) : null),
      h("div", { class: "what" }, what));
  }

  function order(id) {
    const it = byId[id], r = run().intakes[id], t = thr(), ov = r.overrides, rt = it.router;
    const afterGuard = rt.route === "escalate" || ov.includes("emergency_guard");
    const signals = it.guard_signals.map(words).join(", ");

    const meter = h("div", { class: "meter", role: "img", "aria-label": `confidence ${fx(rt.confidence)}, threshold ${fx(t)}` },
      h("i", { class: rt.confidence < t ? "low" : "" }), h("b", {}));
    meter.firstChild.style.width = `${rt.confidence * 100}%`;
    meter.lastChild.style.left = `calc(${t * 100}% - 1px)`;

    const guard = !it.guard_signals.length ? h("p", {}, "No hazard words found in the message.")
      : ov.includes("emergency_guard")
        ? h("p", {}, h("strong", {}, `Found: ${signals}. `), `This overrides the router's route (${ROUTE[rt.route].toLowerCase()}) and escalates.`)
        : h("p", {}, h("strong", {}, `Found: ${signals}. `), "Agrees with the router.");

    const gate = ov.includes("below_threshold")
      ? h("p", {}, h("strong", {}, `${fx(rt.confidence)} is below ${fx(t)}. `), `This goes to a person instead of ${ROUTE[rt.route].toLowerCase()}.`)
      : afterGuard ? h("p", {}, "Already escalated. The threshold only holds back low-confidence bookings and follow-ups.")
        : h("p", {}, `${fx(rt.confidence)} clears ${fx(t)}.`);

    const hours = ov.includes("after_hours")
      ? h("p", {}, h("strong", {}, "Received after hours. "), "A booking becomes a follow-up to confirm a time.")
      : !it.after_hours ? h("p", {}, "Received in business hours.")
        : r.final_route === "escalate" ? h("p", {}, "Received after hours. The alert goes to the on-call tech instead of the owner.")
          : h("p", {}, "Received after hours. The rule only changes bookings.");

    const did = [];
    if (r.status === "suppressed_duplicate") did.push(h("p", {}, `Same caller as ${r.duplicate_of} inside 24 hours. Nothing new is booked or drafted.`));
    else if (r.duplicate_of) did.push(h("p", {}, `Same caller as ${r.duplicate_of} inside 24 hours. A repeat like this is still acted on.`));
    if (r.booking_slot) did.push(h("p", {}, "Held a slot on the synthetic calendar: ", h("strong", {}, r.booking_slot), "."));
    if (r.queued) did.push(h("p", {}, "Added to the owner's queue, where it waits for approve or reject. ",
      h("button", { type: "button", class: "linkish", onclick: () => go("queue") }, "Open the queue")));
    r.outbound.forEach((o) => did.push(message(o)));

    const match = r.final_route === it.label.route;
    const el = h("article", { class: `order ${r.final_route}`, "aria-label": `Work order ${id}` },
      h("header", { class: "order-head" },
        h("span", { class: "no" }, "Work order ", h("span", {}, id)),
        h("span", { class: "meta" }, `${it.source === "form" ? "Web form" : "Missed call"} · ${it.received_local}`),
        h("span", { class: "tags" },
          it.after_hours ? h("span", { class: "chip plain" }, "After hours") : null,
          r.contact ? null : h("span", { class: "chip plain" }, "Unknown caller"),
          it.label.emergency ? h("span", { class: "chip escalate" }, "Labeled emergency") : null)),
      h("div", { class: "said" }, h("span", { class: "label" }, it.source === "form" ? "The form said" : "The voicemail said"),
        h("blockquote", {}, it.text)),
      h("ol", { class: "stages" },
        stage("Router agent", "recorded answer", false,
          h("div", { class: "line" }, chip(rt.route), h("span", { class: "meter-cap" }, `confidence ${fx(rt.confidence)}`)),
          meter, h("ul", { class: "reasons" }, rt.reasons.map((x) => h("li", {}, x)))),
        stage("Emergency guard", "plain code, not the model", ov.includes("emergency_guard"), guard),
        stage("Threshold", `set to ${fx(t)}`, ov.includes("below_threshold"), gate),
        stage("Business hours", it.after_hours ? "closed" : "open", ov.includes("after_hours"), hours),
        stage("Final route", ov.length ? "changed by code" : "as the router said", false,
          h("div", { class: "boxes" }, Object.keys(ROUTE).map((k) => h("span", { class: `box${k === r.final_route ? " on" : ""}` }, ROUTE[k])))),
        stage("What the desk did", "nothing leaves the desk", false, did)),
      h("footer", { class: "verdict" },
        h("span", {}, "Hand label: ", chip(it.label.route)), h("span", {}, "Desk: ", chip(r.final_route)),
        h("span", { class: `chip ${match ? "ok" : "plain"}` }, match ? "Matches the label" : "Differs from the label"),
        h("button", { type: "button", class: "btn small replay", onclick: () => play(el, true) }, "Replay step by step")));
    return el;
  }

  function play(el, force) {
    if (reduced() && !force) return;
    const stages = [...el.querySelectorAll(".stage")];
    stages.forEach((s) => s.classList.add("wait"));
    stages.forEach((s, i) => setTimeout(() => s.classList.remove("wait"), 350 * (i + 1)));
  }

  /* ---------- views ---------- */
  function viewWalkthrough(animate) {
    const tour = D.tour, stop = tour[S.stop];
    const card = order(stop.id);
    const setStop = (i) => { S.stop = i; render(true); document.getElementById("view").scrollIntoView({ block: "start" }); };
    const list = h("ol", { class: "stops" }, tour.map((t, i) =>
      h("li", {}, h("button", { type: "button", "aria-current": i === S.stop ? "step" : null, onclick: () => setStop(i) },
        h("span", {}, h("span", { class: "t" }, t.title), h("span", { class: "s" }, `${t.id} · ${ROUTE[run().intakes[t.id].final_route].toLowerCase()}`))))));
    const last = S.stop === tour.length - 1;
    if (animate) play(card);
    return [
      head("Seven calls, in the order they arrived", "Each stop is one real pass through the desk. Read the work order top to bottom: what came in, what the router said, what the code checked, and what was logged."),
      h("div", { class: "desk" }, list,
        h("div", {},
          h("div", { class: "point" }, h("h3", {}, stop.title), h("p", {}, stop.point)),
          card,
          h("div", { class: "pager" },
            h("button", { type: "button", class: "btn", disabled: S.stop === 0, onclick: () => setStop(S.stop - 1) }, "Previous"),
            last ? h("button", { type: "button", class: "btn primary", onclick: () => go("board") }, "See all 40 on the call board")
              : h("button", { type: "button", class: "btn primary", onclick: () => setStop(S.stop + 1) }, "Next call"),
            h("span", { class: "where" }, `Stop ${S.stop + 1} of ${tour.length}`)))),
    ];
  }

  const FILTERS = [
    ["all", "All", () => true],
    ["book", "Booked", (it, r) => r.final_route === "book"],
    ["follow_up", "Follow-up", (it, r) => r.final_route === "follow_up"],
    ["escalate", "Escalated", (it, r) => r.final_route === "escalate"],
    ["override", "Code overrode the router", (it, r) => r.overrides.length > 0],
    ["emergency", "Labeled emergencies", (it) => it.label.emergency],
    ["miss", "Differs from label", (it, r) => r.final_route !== it.label.route],
  ];

  function viewBoard() {
    const R = run().intakes;
    const test = FILTERS.find((f) => f[0] === S.filter)[2];
    const shown = D.intakes.filter((it) => test(it, R[it.id]));
    if (!shown.some((it) => it.id === S.sel)) S.sel = shown.length ? shown[0].id : null;
    const filters = h("div", { class: "filters", role: "group", "aria-label": "Filter the call board" }, FILTERS.map(([key, label, fn]) =>
      h("button", { type: "button", "aria-pressed": String(S.filter === key), onclick: () => { S.filter = key; render(); } },
        label, h("span", { class: "n" }, D.intakes.filter((it) => fn(it, R[it.id])).length))));
    const list = shown.length ? h("ol", { class: "board" }, shown.map((it) => {
      const r = R[it.id];
      return h("li", {}, h("button", { type: "button", "aria-current": it.id === S.sel ? "true" : null,
        onclick: () => { S.sel = it.id; render(); if (window.innerWidth < 960) document.getElementById("detail").scrollIntoView({ block: "start" }); } },
        h("span", { class: "row1" }, h("span", { class: "id" }, it.id), h("span", {}, it.received_local), h("span", {}, it.source === "form" ? "form" : "missed call")),
        h("span", { class: "snip" }, it.text),
        h("span", { class: "row2" }, chip(it.router.route), h("span", { class: "arrow" }, "→"), chip(r.final_route),
          r.overrides.length ? h("span", { class: "chip plain" }, r.overrides.map(words).join(", ")) : null)));
    })) : h("p", { class: "board empty" }, "No intake matches this filter at this threshold.");
    return [
      head("The call board", "All 40 synthetic intakes in arrival order. Each row shows the router's route, then the route the desk acted on. Pick one to open its work order."),
      h("div", { class: "desk" }, h("div", {}, filters, list), h("div", { id: "detail" }, S.sel ? order(S.sel) : null)),
    ];
  }

  function result(item, a, onUndo) {
    const quiet = !a.booking_slot && !a.outbound.length;
    return h("div", { class: "qres" },
      h("div", { class: "head" }, a.decision === "rejected" ? "Rejected" : `Approved: ${a.label.toLowerCase()}`,
        h("button", { type: "button", class: "btn small", onclick: onUndo }, "Undo")),
      quiet ? h("p", {}, a.decision === "rejected" ? "Closed. Nothing is booked or drafted." : "Marked as handled by a person. Nothing is drafted for the customer.") : null,
      a.booking_slot ? h("p", {}, "Held a slot on the synthetic calendar: ", h("strong", {}, a.booking_slot), ".") : null,
      a.outbound.map((o) => message(o)));
  }

  function viewQueue() {
    const q = run().queue, dec = decided();
    const card = (item) => {
      const it = byId[item.intake_id], key = dec[item.intake_id];
      const act = (a) => () => { dec[item.intake_id] = a.key; render(); };
      const proposed = item.actions.find((a) => a.proposed);
      return h("li", { class: `qcard${key ? " done" : ""}` },
        h("div", { class: "qtop" }, h("span", { class: "id" }, it.id), h("span", {}, it.received_local), it.label.emergency ? h("span", { class: "chip escalate" }, "Labeled emergency") : null,
          h("button", { type: "button", class: "linkish open", onclick: () => go("board", { sel: it.id, filter: "all" }) }, "Work order")),
        h("div", { class: "qtext" }, it.text),
        h("div", { class: "qwhy" }, h("span", { class: "label" }, "Why it is here"), h("span", {}, words(item.why)),
          h("span", { class: "label" }, "Proposed"), h("span", {}, proposed.label)),
        key ? result(item, item.actions.find((a) => a.key === key), () => { delete dec[item.intake_id]; render(); })
          : h("div", { class: "qacts" },
            h("button", { type: "button", class: "btn primary small", onclick: act(proposed) }, `Approve: ${proposed.label.toLowerCase()}`),
            item.actions.filter((a) => a.decision === "approved" && !a.proposed).map((a) =>
              h("button", { type: "button", class: "btn small", onclick: act(a) }, `Instead: ${a.label.toLowerCase()}`)),
            h("button", { type: "button", class: "btn danger small", onclick: act(item.actions.find((a) => a.key === "reject")) }, "Reject")));
    };
    const waiting = q.filter((x) => !dec[x.intake_id]), done = q.filter((x) => dec[x.intake_id]);
    return [
      head("The owner's approval queue", `At threshold ${fx(thr())} the desk would not decide ${q.length} of ${D.intakes.length} intakes on its own. You are the owner: approve the proposed action, pick another, or reject.`),
      h("p", { class: "notice" }, h("strong", {}, "A recording, not a live system. "), "Each button plays back what the repository's approve and reject code did for that item, run on its own against the desk as it stood at the end of the run. Nothing you click leaves this page."),
      h("div", { class: "qtools" }, h("span", { class: "tally" }, `${waiting.length} waiting · ${done.length} decided`),
        h("button", { type: "button", class: "btn small", disabled: !done.length, onclick: () => { S.decisions[S.ti] = {}; render(); } }, "Reset the queue")),
      waiting.length ? h("ul", { class: "qgrid" }, waiting.map(card)) : h("p", { class: "notice" }, "The queue is empty. Every item has a decision."),
      done.length ? [h("h3", { class: "sub" }, "Decided"), h("ul", { class: "qgrid" }, done.map(card))] : null,
    ];
  }

  function viewOutbox() {
    const dec = decided();
    const rows = run().outbox.map((o) => ({ o, mine: false }));
    run().queue.forEach((item) => {
      const a = item.actions.find((x) => x.key === dec[item.intake_id]);
      if (a) a.outbound.forEach((o) => rows.push({ o: { intake_id: item.intake_id, ...o }, mine: true }));
    });
    const counts = {};
    rows.forEach(({ o }) => { counts[o.status] = (counts[o.status] || 0) + 1; });
    const tile = (label, v, d, good) => h("div", { class: `tile${good ? " good" : ""}` }, h("span", { class: "label" }, label), h("span", { class: "v" }, v), h("span", { class: "d" }, d));
    return [
      head("The outbox", "Every text, email, alert and confirmation the desk wrote. The outbox is the only place a message can go, and no row can hold a sent status."),
      h("div", { class: "tiles" },
        tile("Actually sent", 0, "No code in the package can reach a phone, an inbox or a calendar. A test scans the imports.", true),
        tile("Logged, not sent", counts.logged_not_sent || 0, "Passed the consent and tone checks, or an internal alert."),
        tile("Blocked", (counts.blocked_consent || 0) + (counts.blocked_brand || 0), "Stopped by the consent check or the tone rules."),
        tile("Suppressed", counts.suppressed_duplicate || 0, "A duplicate request. Nothing new drafted.")),
      rows.some((x) => x.mine) ? h("p", { class: "notice" }, "Rows marked “your decision” come from choices you made in the approval queue.") : null,
      h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Intake", "Kind", "To", "Status", "Message"].map((x) => h("th", { scope: "col" }, x)))),
        h("tbody", {}, rows.map(({ o, mine }) => h("tr", {},
          h("td", {}, h("button", { type: "button", class: "linkish mono", onclick: () => go("board", { sel: o.intake_id, filter: "all" }) }, o.intake_id),
            mine ? h("div", {}, h("span", { class: "chip plain" }, "your decision")) : null),
          h("td", {}, KIND[o.kind]), h("td", {}, `${who(o.to)} (${o.channel})`),
          h("td", {}, h("span", { class: `pill ${o.status}` }, STATUS[o.status])),
          h("td", {}, h("div", { class: "body" }, o.body || o.detail))))))),
    ];
  }

  function sweepChart() {
    const W = 520, H = 250, L = 44, Rr = 14, T = 14, B = 34, n = D.runs.length;
    const x = (i) => L + (W - L - Rr) * i / (n - 1), y = (v) => T + (H - T - B) * (1 - v);
    const g = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Routing accuracy and escalation rate at each recorded threshold" });
    [0, 0.25, 0.5, 0.75, 1].forEach((v) => {
      g.append(svg("line", { class: "grid", x1: L, x2: W - Rr, y1: y(v), y2: y(v) }));
      g.append(svg("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, `${v * 100}%`));
    });
    g.append(svg("line", { class: "now", x1: x(S.ti), x2: x(S.ti), y1: T, y2: H - B }));
    const series = [["acc", (m) => m.correct / m.n], ["esc", (m) => m.escalated / m.n]];
    series.forEach(([cls, f]) => {
      g.append(svg("polyline", { class: cls, "stroke-width": 2.5, points: D.runs.map((r, i) => `${x(i)},${y(f(r.metrics))}`).join(" ") }));
      D.runs.forEach((r, i) => g.append(svg("circle", { class: cls, cx: x(i), cy: y(f(r.metrics)), r: i === S.ti ? 5.5 : 3.5 })));
    });
    D.runs.forEach((r, i) => {
      g.append(svg("text", { x: x(i), y: H - 12, "text-anchor": "middle" }, fx(r.threshold)));
      const hit = svg("rect", { class: "hit", x: x(i) - 24, y: T, width: 48, height: H - T });
      hit.addEventListener("click", () => { S.ti = i; render(); });
      g.append(hit);
    });
    return h("figure", { class: "chart" }, g, h("figcaption", { class: "legend" },
      h("span", {}, h("i", { class: "a" }), "Routing accuracy"), h("span", {}, h("i", { class: "e" }), "Sent to a person"),
      h("span", {}, "Click a threshold to replay that run")));
  }

  function viewScorecard() {
    const m = run().metrics, n = m.n;
    const tile = (label, v, small, d, good) => h("div", { class: `tile${good ? " good" : ""}` }, h("span", { class: "label" }, label),
      h("span", { class: "v" }, v, small ? h("small", {}, small) : null), h("span", { class: "d" }, d));
    const routes = Object.keys(ROUTE);
    return [
      head("The scorecard", `How the desk did against the hand labels at threshold ${fx(thr())}. Move the threshold in the bar above and every number, the queue and the outbox change to the run recorded at that setting.`),
      h("p", { class: "notice" }, h("strong", {}, "These numbers describe hand-written recorded router answers, not a model. "), "Several answers are wrong or unsure on purpose so the guard and the threshold have something to catch. Real router accuracy, escalation rate and cost are not measured."),
      h("div", { class: "tiles" },
        tile("Routing accuracy", `${m.correct}/${n}`, pct(m.correct, n), "The route the desk acted on equals the hand label. Scored through the shared layer's evaluation rubric."),
        tile("Router alone", `${m.router_correct}/${n}`, pct(m.router_correct, n), "The raw recorded router answer equals the label, before any code."),
        tile("Sent to a person", `${m.escalated}/${n}`, pct(m.escalated, n), "Escalation rate. The price of not guessing."),
        tile("Missed emergencies", m.missed_emergencies.length, `of ${m.emergencies}`, `The recorded router alone missed ${m.missed_router_only.length} (${m.missed_router_only.join(", ")}). Code caught them.`, m.missed_emergencies.length === 0),
        tile("Booked below threshold", m.booked_below_threshold.length, null, "Low-confidence answers are never booked automatically.", m.booked_below_threshold.length === 0),
        tile("Live model calls", D.meta.live_model_calls, null, `$${m.run_total.cost_usd.toFixed(2)} across ${m.run_total.calls} recorded router calls.`)),
      h("div", { class: "cols" },
        h("div", {}, h("h3", { class: "sub" }, "What the threshold trades"), sweepChart()),
        h("div", {}, h("h3", { class: "sub" }, "Each recorded threshold"), h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Threshold"), ["Accuracy", "To a person", "Missed emerg.", "In queue"].map((x) => h("th", { scope: "col", class: "n" }, x)))),
          h("tbody", {}, D.runs.map((r, i) => h("tr", { class: i === S.ti ? "cur" : "" },
            h("td", {}, h("button", { type: "button", class: "linkish mono", onclick: () => { S.ti = i; render(); } }, fx(r.threshold))),
            h("td", { class: "n" }, pct(r.metrics.correct, n)), h("td", { class: "n" }, pct(r.metrics.escalated, n)),
            h("td", { class: "n" }, r.metrics.missed_emergencies.length), h("td", { class: "n" }, r.metrics.queue_pending)))))))),
      h("div", { class: "cols" },
        h("div", {}, h("h3", { class: "sub" }, "Label against route"), h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Labeled"), routes.map((c) => h("th", { scope: "col", class: "n" }, `Routed ${ROUTE[c].toLowerCase()}`)))),
          h("tbody", {}, routes.map((row) => h("tr", {}, h("th", { scope: "row" }, chip(row)),
            routes.map((c) => h("td", { class: `n${row === c ? " diag" : ""}` }, m.confusion[row][c])))))))),
        h("div", {}, h("h3", { class: "sub" }, "Where it differs from the label"),
          m.misroutes.length ? h("ul", { class: "prose" }, m.misroutes.map((line) => {
            const id = line.split(":")[0], it = byId[id], r = run().intakes[id];
            return h("li", {}, h("button", { type: "button", class: "linkish mono", onclick: () => go("board", { sel: id, filter: "all" }) }, id),
              " labeled ", chip(it.label.route), " routed ", chip(r.final_route), r.overrides.length ? ` (${r.overrides.map(words).join(", ")})` : "");
          })) : h("p", {}, "Nothing differs at this threshold."))),
    ];
  }

  function viewHow() {
    const calls = run().g0_calls, g0 = D.meta.g0;
    const file = (path, label) => h("a", { href: `${REPO}/blob/main/${path}` }, label || path);
    const steps = [
      ["An intake arrives", "A web form or a missed-call transcript hits a webhook. Text only; there is no audio."],
      ["The router agent answers", "One call returns a route, a confidence from 0 to 1 and up to five reasons. Its prompt holds no business rules. In this demo the answer is a hand-written recording."],
      ["The emergency guard reads the same text", "Plain pattern matching for gas, carbon monoxide, burning smells, no heat, active leaks and outages with a vulnerable person. Any hit escalates, whatever the router said."],
      ["The threshold check", "Confidence below the threshold goes to a person, whatever the route."],
      ["The business-hours rule", "After hours, a booking that survived both checks becomes a follow-up to confirm a time."],
      ["The desk acts", "Book: first free slot on a synthetic calendar and a confirmation draft. Follow up: a fixed template. Escalate: an internal alert and a queue item that waits for a person."],
      ["Consent and tone, from the shared layer", "Before any customer message, the shared capability layer answers two questions: may we contact this person, and does the text pass the tone rules."],
      ["Everything lands in the outbox", "A row per message, logged and never sent."],
    ];
    return [
      head("How it's built", "The idea under test: an agent that knows when not to decide. Each rule lives in exactly one place, and none of them is in the prompt."),
      h("div", { class: "cols" },
        h("div", {}, h("h3", { class: "sub" }, "One intake, start to finish"),
          h("ol", { class: "flow" }, steps.map(([t, p]) => h("li", {}, h("h3", {}, t), h("p", {}, p))))),
        h("div", {},
          h("h3", { class: "sub" }, "Where each rule lives"),
          h("div", { class: "scroll" }, h("table", {}, h("tbody", {},
            h("tr", {}, h("th", { scope: "row" }, "Emergency guard, threshold, decision order"), h("td", {}, file("src/intake_desk/safety.py", "safety.py"))),
            h("tr", {}, h("th", { scope: "row" }, "Consent before any message"), h("td", {}, "Shared layer G0, ", h("code", {}, "audience.consent"))),
            h("tr", {}, h("th", { scope: "row" }, "Tone of customer messages"), h("td", {}, "Shared layer G0, ", h("code", {}, "brand.policy"), ` versions ${g0.brand_versions.join(" and ")}`)),
            h("tr", {}, h("th", { scope: "row" }, "Scoring against the labels"), h("td", {}, "Shared layer G0, ", h("code", {}, "evaluation"), ` rubric ${g0.rubric}`)),
            h("tr", {}, h("th", { scope: "row" }, "Router prompt"), h("td", {}, "Pointers only. A test fails if rule text leaks into it."))))),
          h("h3", { class: "sub" }, `Shared-layer calls in this run (threshold ${fx(thr())})`),
          h("div", { class: "scroll" }, h("table", {},
            h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Capability"), h("th", { scope: "col", class: "n" }, "Calls"), h("th", { scope: "col" }, "What it answers"))),
            h("tbody", {}, Object.keys(calls).map((k) => h("tr", {}, h("td", {}, h("code", {}, G0[k] || k)), h("td", { class: "n" }, calls[k]), h("td", {}, G0_WHAT[k] || "")))))),
          h("p", { class: "fine" }, "The layer is a separate repository, ", h("a", { href: `https://github.com/${g0.repo}` }, g0.repo),
            `, pinned at commit ${g0.pin.slice(0, 7)}. Other agents in the same track call the same capabilities.`))),
      h("div", { class: "cols" },
        h("div", {}, h("h3", { class: "sub" }, "What this demo is not"), h("ul", { class: "prose" },
          h("li", {}, "Not a live system. This page plays a recording; there is no server behind it."),
          h("li", {}, "Not a model benchmark. No live model call has been made, so real router accuracy, escalation rate, latency and cost are unmeasured."),
          h("li", {}, "Not real data. The 40 intakes, the callers and the business are synthetic."),
          h("li", {}, "The emergency guard is tuned on these synthetic messages, not on real calls."),
          h("li", {}, "The webhook API in the repository has no auth and has only run on a developer machine."))),
        h("div", {}, h("h3", { class: "sub" }, "Read the source"), h("ul", { class: "prose" },
          h("li", {}, file("README.md", "README"), ": what it is and how to run it."),
          h("li", {}, file("docs/DECISIONS.md", "Decisions log"), ": every call made in the build, numbered."),
          h("li", {}, file("docs/eval-report.md", "Eval report"), ": the same numbers as the scorecard, per intake."),
          h("li", {}, file("src/intake_desk/replay.py", "replay.py"), ": the code that recorded what this page plays."),
          h("li", {}, file("fixtures/recorded.json", "recorded.json"), ": the hand-written router answers.")))),
    ];
  }

  const RENDER = { walkthrough: viewWalkthrough, board: viewBoard, queue: viewQueue, outbox: viewOutbox, scorecard: viewScorecard, how: viewHow };

  function render(animate) {
    renderChrome();
    const view = document.getElementById("view");
    view.replaceChildren(...RENDER[S.view](animate === true).flat(3).filter(Boolean));
  }

  function fromHash() {
    const key = location.hash.slice(1);
    return VIEWS.some(([k]) => k === key) ? key : "walkthrough";
  }

  async function start() {
    try {
      const res = await fetch("replay.json");
      if (!res.ok) throw new Error(`replay.json returned ${res.status}`);
      D = await res.json();
    } catch (e) {
      document.getElementById("loading").textContent = `The recorded run did not load (${e.message}). Serve this folder over HTTP, for example: python3 -m http.server -d site`;
      return;
    }
    D.intakes.forEach((it) => { byId[it.id] = it; });
    S.ti = Math.max(0, D.meta.thresholds.indexOf(D.meta.default_threshold));
    S.view = fromHash();
    window.addEventListener("hashchange", () => { S.view = fromHash(); render(); });
    render();
  }

  start();
})();
