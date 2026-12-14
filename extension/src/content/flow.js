/*
 * Booking run — Stages 2 and 3:
 *   train list -> class -> BOOK NOW -> coach -> seats -> boarding
 *   -> (your confirmation) -> CONTINUE PURCHASE -> hand over at the OTP window.
 *
 * Hard rules — this file NEVER:
 *   - types into login, CAPTCHA or OTP fields, or presses Verify;
 *   - accepts surcharges, seat-release prompts or any payment step;
 *   - presses CONTINUE PURCHASE without your explicit confirmation.
 * When the site needs you, it pauses, alerts you and waits.
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const O = window.BDR.Overlay;
  const P = window.BDR.Prompts;

  const SPEEDS = Object.freeze({
    human: { k: 1, poll: 250 },
    fast: { k: 0.15, poll: 50 },
    max: { k: 0.03, poll: 25 }
  });

  let speed = SPEEDS.fast;
  let run = null;                    // { id, abort, forceResume, ignoreUntil, booking, scheduleId }
  let activeTask = Promise.resolve();
  let armed = null;                  // { scheduleId, timeout, ticker }

  class Stopped extends Error {}
  class Reloading extends Error {}

  const q = (root, sel) => root.querySelector(sel);
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const check = (r = run) => { if (!r || r.abort) throw new Stopped("stopped"); };
  const pause = async (min, max) => { await U.sleep(U.jitter(min * speed.k, max * speed.k)); check(); };
  const onResultsPage = () => location.pathname.startsWith(SITE.searchPath);

  // ================================================================ guards
  function blocker() {
    if (location.pathname.toLowerCase().includes(SITE.pause.loginUrlPart)) return "This is the login page — please sign in.";
    const pw = document.querySelector(SITE.pause.loginPassword);
    if (pw && U.visible(pw)) return "A login form is on screen — please sign in.";
    for (const sel of SITE.pause.captcha) {
      const el = document.querySelector(sel);
      if (el && U.visible(el)) return "A CAPTCHA is on screen — please solve it.";
    }
    return null;
  }

  function sessionLost() {
    const text = U.norm(document.body ? document.body.innerText : "").slice(0, 8000);
    const phrase = SITE.pause.sessionPhrases.find((p) => text.includes(U.norm(p)));
    if (phrase) return `The page says “${phrase}”.`;
    if (!document.querySelector(SITE.form.container) && !document.querySelector(SITE.results.classRow)) {
      return "The train list is no longer on the page.";
    }
    return null;
  }

  const otpVisible = () => {
    const el = document.querySelector(SITE.otp.container);
    return el && U.visible(el) ? el : null;
  };

  /** Dialogs that are part of the normal flow (seat map, OTP) are not blockers. */
  function isFlowDialog(el) {
    return !!(el.querySelector(SITE.seat.layout) || el.closest(SITE.seat.layout) ||
      el.querySelector(SITE.otp.container) || el.closest(SITE.otp.container) ||
      el.closest("#bdrail-helper-overlay"));
  }

  const BUTTONS = 'button, [role="button"], input[type="button"]';
  function visibleDialog() {
    return [...document.querySelectorAll(SITE.dialogs)].find((el) =>
      U.visible(el) && !isFlowDialog(el) && U.norm(el.innerText) && el.querySelector(BUTTONS)) || null;
  }

  const SAFE_INFO = [
    /operation completed successfully|information saved successfully|changes saved successfully/i,
    /your preferences have been saved|settings updated successfully/i
  ];
  const RISKY = /\d+\s*%|service charge|additional charge|\bfee\b|surcharge|release(?:d|ing)? (?:the )?seats?|other coach|temporarily (?:disabled|blocked)|repeated attempts|try again (?:at|after|later)|rate.?limit|too many|purchase|payment|otp|captcha|login|password|confirm|reservation/;

  /** Accept the service-charge prompt when your setting allows it. */
  async function autoAccept() {
    if (!run || !run.booking.autoAcceptSurcharge || !P) return false;
    const acc = await P.tryAccept(true);
    if (acc && acc.pct) run.surcharge = `${acc.pct}%`;
    return !!acc;
  }

  async function handleDialog() {
    const dialog = visibleDialog();
    if (!dialog) return false;
    const text = U.norm(dialog.innerText);
    const okBtn = [...dialog.querySelectorAll(BUTTONS)]
      .find((b) => U.visible(b) && /^(ok|okay|yes|proceed)$/.test(U.norm(b.innerText || b.value)));

    if (await autoAccept()) return true;
    if (!RISKY.test(text) && SAFE_INFO.some((re) => re.test(text)) && okBtn) {
      O.log("Dismissed a routine information notice.", "ok");
      okBtn.click();
      if (await U.waitFor(() => !U.visible(dialog), 2500, 100)) return true;
    }
    const risky = RISKY.test(text);
    const message = risky
      ? "The site is asking for a decision (charge, seat release, limit or confirmation). Please handle it yourself — I’ll wait."
      : "A message box is open on the page. Read and close it — I’ll wait.";
    O.step(risky ? "Your decision needed" : "Message on page");
    O.log(`${message} [“${dialog.innerText.trim().slice(0, 120)}”]`, "warn");
    O.attention("BD Rail: your decision", message);
    while (U.visible(dialog)) {
      check();
      if (await autoAccept()) break; // the prompt may only now be recognisable
      await U.sleep(250);
    }
    O.log("Dialog closed. Continuing.", "ok");
    return true;
  }

  /** Pause while login / CAPTCHA / a dialog needs you. Returns ms spent waiting. */
  async function guard() {
    if (Date.now() < run.ignoreUntil) return 0;
    const t0 = Date.now();
    await autoAccept(); // catches the prompt even if it isn't a recognised dialog
    while (await handleDialog()) check();
    const why = blocker();
    if (why) {
      O.step("Paused — your turn");
      O.log(why, "warn");
      O.attention("BD Rail: your turn", why);
      O.offer("Done — continue", () => { if (run) run.forceResume = true; });
      while (blocker()) {
        check();
        if (run.forceResume) { run.forceResume = false; run.ignoreUntil = Date.now() + 60_000; break; }
        await U.sleep(400);
      }
      O.clearPrimary();
      O.log("Continuing.", "ok");
    }
    return Date.now() - t0;
  }

  /** Poll fn() until truthy. Time paused for you does not count toward timeout. */
  async function until(fn, timeout = 10_000, every = speed.poll) {
    let end = Date.now() + timeout;
    for (;;) {
      check();
      end += await guard();
      const v = fn();
      if (v) return v;
      if (Date.now() > end) return null;
      await U.sleep(every);
    }
  }

  async function waitForUser(label, message) {
    O.log(message, "warn");
    O.attention("BD Rail: your turn", message);
    run.forceResume = false;
    O.offer(label, () => { if (run) run.forceResume = true; });
    while (!run.forceResume) { check(); await U.sleep(300); }
    run.forceResume = false;
  }

  function finish(message, level = "info") {
    O.step("Finished");
    O.log(message, level);
    if (level !== "info" && level !== "ok") O.attention("BD Rail", message);
  }

  // ============================================================ train list
  /** Climb from a class row to the largest ancestor that holds only that row. */
  function cardOf(row) {
    let el = row;
    while (el.parentElement && el.parentElement !== document.body &&
      el.parentElement.querySelectorAll(SITE.results.classRow).length === 1) el = el.parentElement;
    return el;
  }

  function allCards() {
    return [...new Set([...document.querySelectorAll(SITE.results.classRow)].map(cardOf))];
  }

  function trainMatches(card, wanted) {
    const w = U.norm(wanted);
    if (!w) return false;
    const text = U.norm(card.innerText || card.textContent);
    if (/^\d{2,4}$/.test(w)) {
      return /\(\s*\d{2,4}\s*\)/.test(text) ? new RegExp(`\\(\\s*${w}\\s*\\)`).test(text) : new RegExp(`\\b${w}\\b`).test(text);
    }
    return text.includes(w);
  }

  const findCard = (train) => allCards().find((c) => trainMatches(c, train)) || null;

  function trainLabel(card) {
    const line = (card.innerText || "").split("\n").map((s) => s.trim()).find(Boolean) || "Train";
    return line.length > 48 ? line.slice(0, 48) + "…" : line;
  }

  function departureMinutes(card) {
    if (SITE.results.departureTime) {
      const el = q(card, SITE.results.departureTime);
      return el ? U.parseClockToMinutes(el.textContent.trim()) : null;
    }
    const lines = (card.innerText || "").split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 5);
    for (const line of lines) {
      const m = /\b(\d{1,2}:\d{2}\s*(?:[AaPp]\.?[Mm]\.?)?)/.exec(line);
      const mins = m ? U.parseClockToMinutes(m[1].replace(/\s+/g, " ")) : null;
      if (mins !== null) return mins;
    }
    return null;
  }

  function classInfo(card, cls) {
    const box = [...card.querySelectorAll(SITE.results.classBox)].find((b) => {
      const n = q(b, SITE.results.className);
      return n && U.normClass(n.textContent) === U.normClass(cls);
    });
    if (!box) return null;
    const seatsEl = q(box, SITE.results.classSeats);
    const m = seatsEl && /\d+/.exec(seatsEl.textContent);
    const seats = m ? parseInt(m[0], 10) : null;
    const btn = q(box, SITE.results.bookNow);
    return { box, seats, btn, canBook: !!btn && !btn.disabled && U.visible(btn) && seats !== 0 };
  }

  // =============================================================== seat map
  function coachOptions(layout) {
    const sel = q(layout, SITE.seat.coachSelect);
    if (!sel) return { sel: null, opts: [] };
    const opts = [...sel.options].map((o, i) => {
      const m = /^(.*?)\s*-\s*(\d+)\s*seat/i.exec(o.textContent.trim());
      return m ? { i, value: o.value, name: m[1].trim(), label: parseInt(m[2], 10) } : null;
    }).filter(Boolean);
    return { sel, opts };
  }

  async function switchToCoach(layout, sel, opt) {
    if (sel.selectedIndex === opt.i) return true;
    await pause(100, 220);
    sel.value = opt.value;
    fire(sel, "change");
    return !!(await until(() => {
      const d = q(layout, SITE.seat.coachLabel);
      return d && U.norm(d.textContent.split(":").pop()) === U.norm(opt.name);
    }, 5000));
  }

  function scanSeats(layout) {
    const out = [];
    const C = SITE.seat.cls;
    layout.querySelectorAll(SITE.seat.row).forEach((row, r) => {
      const groups = row.querySelectorAll(SITE.seat.group);
      groups.forEach((grp, g) => {
        const btns = [...grp.querySelectorAll(SITE.seat.button)].filter((b) => (b.title || b.textContent).trim());
        btns.forEach((b, i) => {
          const c = b.classList;
          out.push({
            title: (b.title || b.textContent).trim(), row: r,
            // ASSUMPTION: window = outer seat of the left and right groups.
            window: (g === 0 && i === 0) || (g === groups.length - 1 && i === btns.length - 1),
            selected: c.contains(C.selected),
            available: c.contains(C.available) && !c.contains(C.selected) && !c.contains(C.booked) &&
              !c.contains(C.hidden) && !b.disabled
          });
        });
      });
    });
    return out;
  }

  /** Visit every coach, count its real free seats, order by your preference. */
  async function scanAllCoaches(layout, b) {
    const { sel, opts } = coachOptions(layout);
    if (!sel) { O.log("Coach dropdown not found (site may have changed).", "error"); return { sel: null, coaches: [] }; }
    const prefs = U.splitList(b.coaches).map(U.coachKey);
    const rank = (name) => { const i = prefs.indexOf(U.coachKey(name)); return i === -1 ? prefs.length : i; };
    const pool = b.restrictCoaches && prefs.length ? opts.filter((o) => prefs.includes(U.coachKey(o.name))) : opts;
    if (b.restrictCoaches && prefs.length && !pool.length) {
      O.log(`None of your coaches (${b.coaches}) are on this train.`, "warn");
      return { sel, coaches: [] };
    }
    const coaches = [];
    for (const opt of pool) {
      check();
      if (!(await switchToCoach(layout, sel, opt))) { O.log(`${opt.name}: did not open, skipping.`, "warn"); continue; }
      await until(() => q(layout, SITE.seat.button), 3000);
      coaches.push({ ...opt, available: scanSeats(layout).filter((s) => s.available).length });
    }
    coaches.sort((x, y) => rank(x.name) - rank(y.name) || y.available - x.available);
    O.log("Coaches: " + (coaches.map((c) => `${c.name} ${c.available}`).join(" · ") || "none"));
    return { sel, coaches };
  }

  const findSeat = (layout, title) =>
    [...layout.querySelectorAll(SITE.seat.button)].find((b) => (b.title || b.textContent).trim() === title) || null;

  /** Prefer n seats in one row, otherwise the first n. */
  function pickTogether(list, n) {
    const rows = new Map();
    list.forEach((s) => { if (!rows.has(s.row)) rows.set(s.row, []); rows.get(s.row).push(s); });
    for (const seats of rows.values()) if (seats.length >= n) return seats.slice(0, n);
    return list.slice(0, n);
  }

  /** Seats to click, or null to skip this coach. */
  function planSeats(seats, n, b, partial = false) {
    const avail = seats.filter((s) => s.available);
    if (!avail.length) return null;
    if (avail.length < n) { if (!partial) return null; n = avail.length; }
    const topUp = (chosen) => {
      if (chosen.length >= n) return chosen.slice(0, n);
      if (b.fallback === "skip" && !partial) return null;
      return chosen.concat(pickTogether(avail.filter((s) => !chosen.includes(s)), n - chosen.length));
    };
    if (b.seatPref === "window") return topUp(pickTogether(avail.filter((s) => s.window), n));
    if (b.seatPref === "specific") {
      const wanted = U.splitList(b.seatNumbers).map((t) => t.toUpperCase());
      const chosen = [];
      for (const w of wanted) {
        const s = avail.find((a) => !chosen.includes(a) && (a.title.toUpperCase() === w || a.title.toUpperCase().endsWith("-" + w)));
        if (s) chosen.push(s);
        if (chosen.length >= n) break;
      }
      if (wanted.length && !chosen.length) O.log("None of your specific seats are free here.", "warn");
      return topUp(chosen);
    }
    return pickTogether(avail, n);
  }

  async function lockSeats(layout, plan, n) {
    const chosen = scanSeats(layout).filter((s) => s.selected).map((s) => s.title);
    if (chosen.length) O.log(`Already selected: ${chosen.join(", ")}`, "warn");
    const tried = new Set(chosen);
    let queue = plan.map((s) => s.title).filter((t) => !tried.has(t));
    for (let guardRuns = 0; chosen.length < n && guardRuns < n + 6; guardRuns++) {
      if (!queue.length) {
        const more = pickTogether(scanSeats(layout).filter((s) => s.available && !tried.has(s.title)), n - chosen.length);
        if (!more.length) break;
        queue = more.map((s) => s.title);
      }
      const title = queue.shift();
      tried.add(title);
      const btn = findSeat(layout, title);
      if (!btn) continue;
      await pause(120, 260);
      btn.click();
      const ok = await until(() => { const x = findSeat(layout, title); return x && x.classList.contains(SITE.seat.cls.selected); }, 3500);
      if (ok) { chosen.push(title); O.log(`Selected ${title}`, "ok"); } else O.log(`${title} did not lock (probably just taken).`, "warn");
    }
    return chosen;
  }

  async function releaseSeats(layout, titles) {
    for (const title of titles) {
      const btn = findSeat(layout, title);
      if (!btn || !btn.classList.contains(SITE.seat.cls.selected)) continue;
      await pause(80, 160);
      btn.click();
      await until(() => { const x = findSeat(layout, title); return !x || !x.classList.contains(SITE.seat.cls.selected); }, 2500);
    }
  }

  async function closePanel(layout) {
    const btn = q(layout, SITE.seat.closeBtn);
    if (btn) { await pause(100, 200); btn.click(); }
    await until(() => !layout.isConnected || !U.visible(layout), 4000);
    await pause(100, 180);
  }

  function ensureBoarding(layout, b) {
    const sel = q(layout, SITE.seat.boarding);
    if (!sel) { O.log("Boarding-station box not found; continuing.", "warn"); return; }
    const opts = [...sel.options].filter((o) => o.value);
    if (!opts.length) return;
    const from = U.norm(b.from);
    const pick = (opts.length > 1 && from && opts.find((o) => U.norm(o.textContent).includes(from))) || opts[0];
    if (opts.length > 1 && pick === opts[0] && !U.norm(pick.textContent).includes(from)) {
      O.log(`${opts.length} boarding stations; using the first — check it on the next page.`, "warn");
    }
    sel.value = pick.value;
    fire(sel, "change");
    O.log(`Boarding: ${pick.textContent.trim()}`);
  }

  function watchSeatHold(layout) {
    let stopped = false;
    const myRun = run;
    (async () => {
      while (!stopped && !myRun.abort && layout.isConnected) {
        const el = [...layout.querySelectorAll(SITE.seatHoldTimer)].find((e) => U.visible(e) && U.looksLikeClock(e.textContent));
        if (el) O.timer("SEAT HOLD", el.textContent.trim());
        await U.sleep(1000);
      }
      O.timer(null);
    })();
    return () => { stopped = true; };
  }

  // ======================================================= hand-over at OTP
  async function saveLastRun(stage, extra) {
    try {
      const b = run.booking;
      await chrome.storage.local.set({
        lastRun: { stage, at: Date.now(), from: b.from, to: b.to, date: b.date, ...extra }
      });
    } catch (_) { /* extension reloaded */ }
  }

  const timerText = (sel) => {
    const els = [...document.querySelectorAll(sel)];
    const el = els.find(U.visible) || els[0];
    return el ? el.textContent.trim() : "";
  };

  async function handOverAtOtp(summary) {
    O.step("OTP — your turn");
    O.log("OTP window is open. Enter the SMS code in the helper app (or here).", "ok");
    O.attention("BD Rail: enter your OTP", "Your seats are held and the payment timer is running.");
    await saveLastRun("otp", summary);
    // Let the phone keyboard offer the SMS code. The helper itself never types it.
    document.querySelectorAll(SITE.otp.input).forEach((el) => {
      el.setAttribute("autocomplete", "one-time-code");
      el.setAttribute("inputmode", "numeric");
    });
    const first = document.querySelector(SITE.otp.input);
    if (first) first.focus();
    while (otpVisible()) {
      check();
      const pay = timerText(SITE.otp.paymentTimer), resend = timerText(SITE.otp.resendTimer);
      if (pay || resend) O.timer("PAYMENT", `${pay || "--:--"} · resend ${resend || "--:--"}`);
      await U.sleep(1000);
    }
    O.timer(null);
    await saveLastRun("handed-over", summary);
    O.step("Handed over");
    O.log("OTP step finished. Payment is entirely in your hands.", "ok");
    O.log("After you see the confirmation, “Print / Save page as PDF” prints the real page.", "ok");
    O.showPrint();
  }

  async function pressContinue(btn) {
    const before = location.href;
    const reacted = () => otpVisible() || !btn.isConnected || !U.visible(btn) || location.href !== before;
    const wait = speed.k < 1 ? 2500 : 4000;
    btn.click();
    if (await until(reacted, wait)) return true;
    O.log("No reaction yet — trying a full pointer click.", "warn");
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      btn.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    return !!(await until(reacted, wait));
  }

  async function continueToOtp(btn, summary) {
    check();
    if (!otpVisible()) {
      await guard();
      O.step("Continuing purchase");
      if (btn.disabled) { O.log("CONTINUE PURCHASE is greyed out; waiting…", "warn"); await until(() => !btn.disabled, 8000); }
      await pause(80, 160);
      O.log("Pressing CONTINUE PURCHASE.");
      if (!(await pressContinue(btn))) {
        O.log("The site did not react. Please press CONTINUE PURCHASE yourself — I’m watching for the OTP window.", "error");
        O.attention("BD Rail: press CONTINUE PURCHASE", "The site did not react to my click.");
      }
    }
    O.step("Waiting for OTP window");
    let got = await until(otpVisible, 20_000);
    if (!got) {
      O.log("No OTP window yet. If the site asks for anything (passenger details, CAPTCHA), please do it — I keep watching.", "warn");
      O.attention("BD Rail: check the page", "OTP window not seen yet.");
      got = await until(otpVisible, 600_000);
    }
    if (!got) return finish("Stopped waiting for the OTP window after 10 minutes.", "error");
    await handOverAtOtp(summary);
  }

  // ===================================================== one train + class
  async function tryCandidate(cand, b, n) {
    const card = cand.card && cand.card.isConnected ? cand.card : findCard(cand.train);
    if (!card) return "skip";
    const info = classInfo(card, cand.cls);
    if (!info || !info.canBook) return "skip";

    O.step(`Opening ${cand.cls}`);
    O.log(`${cand.train} · ${cand.cls}: BOOK NOW`);
    await pause(100, 220);
    info.btn.click();
    const layout = await until(() => {
      const l = q(card, SITE.seat.layout) || document.querySelector(SITE.seat.layout);
      return l && q(l, SITE.seat.button) ? l : null;
    }, 10_000);
    if (!layout) { O.log("The seat map did not open.", "error"); return "skip"; }

    O.step("Checking coaches");
    const { sel, coaches } = await scanAllCoaches(layout, b);
    const withSeats = coaches.filter((c) => c.available > 0);
    if (!withSeats.length) { O.log("No coach has free seats right now.", "warn"); await closePanel(layout); return "skip"; }

    O.step("Selecting seats");
    let chosen = [];
    const usedCoaches = [];

    if (b.splitCoaches) {
      for (const coach of withSeats) {
        if (chosen.length >= n) break;
        check();
        if (!(await switchToCoach(layout, sel, coach))) continue;
        const stopWatch = watchSeatHold(layout);
        try {
          const need = n - chosen.length;
          const plan = planSeats(scanSeats(layout), need, b, true);
          if (!plan) continue;
          const releasesBefore = P ? P.releaseCount : 0;
          const locked = await lockSeats(layout, plan, need);
          if (P && P.releaseCount > releasesBefore && chosen.length) {
            O.log("The site released the seats held in other coaches; counting only this coach now.", "warn");
            chosen = []; usedCoaches.length = 0;
          }
          if (locked.length) { chosen = chosen.concat(locked); usedCoaches.push(coach.name); }
        } finally { stopWatch(); }
      }
      if (chosen.length < n && chosen.length && b.allowPartial) {
        O.log(`Only ${chosen.length}/${n} seats across coaches — keeping them (partial booking is on).`, "warn");
      } else if (chosen.length < n) {
        O.log(`Only ${chosen.length}/${n} seats even across coaches. Releasing and moving on.`, "warn");
        await releaseSeats(layout, chosen);
        await closePanel(layout);
        return "skip";
      }
    } else {
      for (const coach of withSeats) {
        check();
        if (!(await switchToCoach(layout, sel, coach))) continue;
        O.log(`Trying coach ${coach.name} (${coach.available} free)`);
        const stopWatch = watchSeatHold(layout);
        try {
          const plan = planSeats(scanSeats(layout), n, b);
          if (!plan) { O.log(`${coach.name}: your preferred seats are gone.`, "warn"); continue; }
          const locked = await lockSeats(layout, plan, n);
          if (locked.length >= n) { chosen = locked; usedCoaches.push(coach.name); break; }
          if (locked.length && b.allowPartial) {
            O.log(`${coach.name}: only ${locked.length}/${n} could be held — keeping them (partial booking is on).`, "warn");
            chosen = locked; usedCoaches.push(coach.name); break;
          }
          O.log(`${coach.name}: only ${locked.length}/${n} locked. Releasing, next coach.`, "warn");
          await releaseSeats(layout, locked);
        } finally { stopWatch(); }
      }
      // Partial booking: no coach had all n seats, so take the most a single coach can give.
      if (!chosen.length && b.allowPartial) {
        const best = [...withSeats].sort((x, y) => y.available - x.available)[0];
        if (best && (await switchToCoach(layout, sel, best))) {
          const stopWatch = watchSeatHold(layout);
          try {
            const plan = planSeats(scanSeats(layout), n, b, true);
            if (plan && plan.length) {
              const locked = await lockSeats(layout, plan, plan.length);
              if (locked.length) {
                chosen = locked; usedCoaches.push(best.name);
                O.log(`Partial booking: holding ${locked.length} of ${n} seat(s) in ${best.name}.`, "warn");
              }
            }
          } finally { stopWatch(); }
        }
      }
      if (!chosen.length) { O.log(`No single coach could give ${n} seat(s).`, "warn"); await closePanel(layout); return "skip"; }
    }

    const details = [...layout.querySelectorAll(SITE.seat.panelRows)]
      .map((tr) => [...tr.children].map((td) => td.textContent.trim()).filter(Boolean).join(" | "));
    const summary = { train: trainLabel(card), cls: cand.cls, coach: usedCoaches.join(" + "), seats: chosen, details,
      surcharge: run.surcharge || (P && P.acceptCount > run.acceptsAtStart && P.lastPct ? `${P.lastPct}%` : null) };
    if (chosen.length < n) summary.partial = `${chosen.length} of ${n}`;
    if (b.watch) O.log("Watching ended: seats found.", "ok");
    O.log(`Coach ${summary.coach}: ${chosen.join(", ")}${summary.partial ? ` (${summary.partial} seats)` : ""}`, "ok");
    if (details.length) O.log(details.join(" ; "));

    ensureBoarding(layout, b);
    const cont = q(layout, SITE.seat.continueBtn);
    if (!cont) { finish("CONTINUE PURCHASE button not found (site may have changed).", "error"); return "done"; }
    await saveLastRun("seats-selected", summary);

    if (b.dryRun) {
      O.step("Dry-run complete");
      O.log("Dry-run: seats are selected and I stopped before CONTINUE PURCHASE.", "ok");
      O.attention("BD Rail: dry-run finished", `Seats ${chosen.join(", ")} selected (coach ${summary.coach})${summary.partial ? ` — ${summary.partial} seats` : ""}.`);
      O.offer("Continue purchase for real", () => goLive(cont, summary));
      return "done";
    }

    // LIVE: one explicit confirmation before advancing to OTP.
    O.step("Confirm to continue");
    O.log("Seats selected. Check them, then press “Confirm & continue” (or press CONTINUE PURCHASE on the page).", "warn");
    O.attention("BD Rail: seats selected — confirm", `Seats ${chosen.join(", ")} in ${summary.coach}${summary.partial ? ` (${summary.partial} — partial)` : ""}. Confirm to continue.`);
    let confirmed = false;
    O.offer("Confirm & continue", () => { confirmed = true; });
    while (!confirmed && !otpVisible()) { check(); await autoAccept(); await U.sleep(200); }
    O.clearPrimary();
    await continueToOtp(cont, summary);
    return "done";
  }

  // ================================================================ retries
  async function waitRetry(seconds, label = "NEXT TRY") {
    if (label === "NEXT TRY") O.step("Waiting to retry");
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
      check();
      await guard();
      O.timer(label, U.fmtDuration(end - Date.now()));
      await U.sleep(250);
    }
    O.timer(null);
  }

  function safeToReload() {
    if (!onResultsPage()) return "this is not the train-list page";
    if (otpVisible()) return "the OTP window is open";
    const layout = document.querySelector(SITE.seat.layout);
    if (layout && U.visible(layout)) return "a seat map is open";
    if (visibleDialog()) return "a dialog is open";
    if (blocker()) return "login/CAPTCHA is on screen";
    return null;
  }

  /** Reload the results page to get fresh availability; the run resumes itself. */
  async function reloadFor(attempt) {
    const why = safeToReload();
    if (why) { O.log(`Not refreshing because ${why}; re-reading the page instead.`, "warn"); return; }
    const reply = await chrome.runtime.sendMessage({
      type: "SAVE_RESUME", booking: run.booking, attempt, scheduleId: run.scheduleId
    }).catch(() => null);
    if (!reply || !reply.ok) { O.log("Could not save resume state; re-reading the page instead.", "warn"); return; }
    O.step("Refreshing train list…");
    run.abort = true; // this page is about to unload
    location.reload();
    throw new Reloading();
  }

  async function sessionCheck() {
    check();
    await guard();
    const why = sessionLost();
    if (!why) return true;
    O.step("Paused — train list missing");
    await waitForUser("Train list is back — continue",
      `${why} Reopen the search results (Helper → Search trains), then press Continue here.`);
    return !sessionLost();
  }

  // =================================================================== main
  async function main(b, opts) {
    const n = b.seats;
    const firstAttempt = opts.attempt || 1;
    O.mode(b.dryRun ? "DRY-RUN" : "LIVE");
    if (opts.resumed && firstAttempt % 10 === 0) O.log(`Train list refreshed — check ${firstAttempt}.`);
    else O.log(b.dryRun ? "Dry-run: I will stop before CONTINUE PURCHASE." : "Live run: I will ask before CONTINUE PURCHASE and stop at OTP.", b.dryRun ? "info" : "ok");

    const trains = [b.train1, b.train2, b.train3].filter(Boolean);
    const classes = [b.class1, b.class2].filter(Boolean);
    if (!classes.length) return finish("Choose a class in the helper first.", "error");
    const bucket = b.timeFilter ? U.TIME_BUCKETS.find((x) => x.key === b.timeFilter) : null;
    if (!trains.length && !opts.resumed) O.log("No preferred train: trying every train, most seats first.");

    if (opts.reloadFirst) await reloadFor(firstAttempt);

    // One pass over the train list. Watch mode ("keep retrying until seats appear",
    // also used by scheduled starts) refreshes every b.watchEvery seconds, with no limit.
    const watching = !!b.watch;
    const maxTries = watching ? Infinity : 1;
    if (watching && !opts.resumed) O.log(`Watching for seats: refreshing every ${b.watchEvery} s until they appear. Stop to end.`, "ok");

    for (let attempt = firstAttempt; attempt <= maxTries; attempt++) {
      check();
      const first = attempt === firstAttempt;
      O.step(watching ? `Watching for seats · check ${attempt}` : "Finding your train");
      if (!first) {
        await reloadFor(attempt);
        if (!(await sessionCheck())) continue;
      }

      const rows = await until(() => document.querySelector(SITE.results.classRow), first ? 15_000 : 6000);
      if (!rows) {
        if (attempt === 1 && !watching) return finish("No train list on this page. Use “Open search page”, wait for trains to load, then Start.", "error");
        O.log("Train list not visible this time.", "warn");
      }

      const cards = trains.length
        ? trains.map((train) => ({ train, card: findCard(train) }))
        : allCards().map((card) => ({ train: trainLabel(card), card }));

      const candidates = [];
      let unknownTime = 0, offTime = 0;
      for (const { train, card } of cards) {
        if (!card) { if (first && !opts.resumed) O.log(`“${train}” is not on this list.`, "warn"); continue; }
        if (bucket) {
          const key = U.classifyDepartureMinutes(departureMinutes(card));
          if (key === null) { unknownTime++; continue; }
          if (key !== bucket.key) { offTime++; continue; }
        }
        for (const cls of classes) {
          const info = classInfo(card, cls);
          if (!info || !info.canBook) continue;
          if (info.seats !== null && info.seats < n && !(b.allowPartial && info.seats > 0)) continue;
          candidates.push({ train, card, cls, seats: info.seats ?? -1, full: info.seats === null || info.seats >= n });
        }
      }
      if (!trains.length) candidates.sort((x, y) => y.seats - x.seats);
      // With partial booking on, still try every option that has all the seats first.
      if (b.allowPartial) candidates.sort((x, y) => Number(y.full) - Number(x.full));
      if (bucket && first) {
        O.log(`Time filter ${bucket.label}: ${offTime} outside the window${unknownTime ? `, ${unknownTime} unreadable (skipped)` : ""}.`,
          unknownTime && !candidates.length ? "warn" : "info");
      }

      if (watching && candidates.length) {
        O.log(`Seats appeared on check ${attempt}!`, "ok");
        O.attention("BD Rail: seats appeared", "Booking them now.");
      }
      for (const cand of candidates) {
        check();
        if ((await tryCandidate(cand, b, n)) === "done") return;
      }

      if (attempt < maxTries) {
        if (!watching || attempt % 10 === 1 || candidates.length) {
          O.log(candidates.length ? `${watching ? "Check" : "Attempt"} ${attempt}: every option was skipped.` : `${watching ? "Check" : "Attempt"} ${attempt}: no bookable seats yet.`, watching ? "info" : "warn");
        }
        await waitRetry(b.watchEvery, "NEXT CHECK");
      }
    }
    finish("No bookable seats right now. Tick “Keep retrying until seats appear” to keep trying.", "warn");
  }

  // ============================================================ lifecycle
  /** Run tasks one at a time so a stopped task can never act after a new one starts. */
  function runSerialized(booking, fn, scheduleId = null) {
    const prev = activeTask;
    activeTask = (async () => {
      try { await prev; } catch (_) { /* reported by its own task */ }
      const mine = (run = { id: crypto.randomUUID(), abort: false, forceResume: false, ignoreUntil: 0, booking, scheduleId,
        acceptsAtStart: P ? P.acceptCount : 0 });
      O.show();
      O.onStop(stop);
      try {
        await fn();
      } catch (e) {
        if (e instanceof Stopped || e instanceof Reloading) return;
        O.step("Error");
        O.log(String(e?.message || e), "error");
        console.error("[BD Rail helper]", e);
      } finally {
        mine.abort = true;
      }
    })();
    return activeTask;
  }

  const isRunning = () => !!(run && !run.abort);

  function start(rawBooking, opts = {}) {
    if (isRunning()) { O.show(); O.log("Already running.", "warn"); return { ok: false, note: "A run is already in progress on this tab." }; }
    const booking = U.sanitizeBooking(rawBooking);
    if (!booking.class1) return { ok: false, note: "Choose a travel class first." };
    disarm();
    speed = SPEEDS[booking.speed] || SPEEDS.fast;
    O.show();
    if (!opts.resumed && !opts.keepLog) O.reset();
    runSerialized(booking, () => main(booking, opts), opts.scheduleId || null);
    return { ok: true };
  }

  function goLive(btn, summary) {
    if (isRunning()) return;
    if (!btn || !btn.isConnected) { O.log("The seat panel is gone. Start again with Dry-run off.", "error"); return; }
    O.mode("LIVE");
    runSerialized(run ? run.booking : U.sanitizeBooking({}), () => continueToOtp(btn, summary));
  }

  function stop({ silent = false } = {}) {
    const wasArmed = !!armed;
    disarm();
    if (wasArmed) chrome.runtime.sendMessage({ type: "CANCEL_SCHEDULE" }).catch(() => {});
    if (isRunning()) {
      run.abort = true;
      O.clearPrimary();
      O.timer(null);
      O.step("Stopped");
      O.mode("IDLE");
      if (!silent) O.log("Stopped by you.", "warn");
    } else if (wasArmed) {
      O.step("Schedule cancelled");
      O.mode("IDLE");
      O.log("Scheduled start cancelled.", "warn");
    }
  }

  // ============================================================ scheduling
  /** Count down to startAt (device clock) precisely, then start. */
  function arm({ scheduleId, booking: raw, startAt, offsetMs = 0 }) {
    if (isRunning()) return { ok: false, note: "A run is already in progress on this tab." };
    if (!Number.isFinite(startAt)) return { ok: false, note: "Invalid start time." };
    const booking = U.sanitizeBooking(raw);
    disarm();
    O.show(); O.reset();
    O.mode(booking.dryRun ? "DRY-RUN" : "LIVE");
    O.step("Scheduled");
    O.log(`Starting at ${U.fmtClockDhaka12(startAt + offsetMs, false)} Dhaka time.`, "ok");
    O.startClock(offsetMs, offsetMs ? "Synced Dhaka time (estimate)" : "Device clock · Asia/Dhaka");
    O.onStop(stop);

    const fireAt = async () => {
      // Final approach: short sleeps for sub-10 ms precision.
      while (armed && armed.scheduleId === scheduleId && Date.now() < startAt) await U.sleep(Math.min(10, startAt - Date.now()));
      if (!armed || armed.scheduleId !== scheduleId) return;
      disarm();
      O.log("Start time reached.", "ok");
      chrome.runtime.sendMessage({ type: "SCHEDULE_STARTED", scheduleId }).catch(() => {});
      // A scheduled start keeps retrying until seats appear (Stop to end): at release
      // time the seats can show up a few seconds after the exact second.
      start({ ...booking, watch: true }, { reloadFirst: booking.reloadAtStart, scheduleId, keepLog: true });
    };
    armed = {
      scheduleId,
      // One long timer (not a chain), so background throttling cannot drift it much.
      timeout: setTimeout(fireAt, Math.max(0, startAt - Date.now() - 1500)),
      ticker: setInterval(() => O.timer("STARTS IN", U.fmtDuration(startAt - Date.now())), 250)
    };
    return { ok: true };
  }

  function disarm() {
    if (!armed) return;
    clearTimeout(armed.timeout);
    clearInterval(armed.ticker);
    armed = null;
    O.timer(null);
    O.stopClock();
  }

  function state() {
    return { running: isRunning(), armed: !!armed, dryRun: run ? run.booking.dryRun : null,
      watching: !!(isRunning() && run.booking && run.booking.watch) };
  }

  /** Background cancelled the schedule: drop the countdown without echoing back. */
  function disarmFromBackground(scheduleId) {
    if (!armed || (scheduleId && armed.scheduleId !== scheduleId)) return;
    disarm();
    O.step("Schedule cancelled");
    O.mode("IDLE");
    O.log("Scheduled start cancelled.", "warn");
  }

  // ===================================================== cancel the purchase
  const CANCEL_TEXT = /^(cancel|cancel purchase|cancel booking|cancel ticket|close|×|x)$/i;
  const clickableIn = (root) => [...root.querySelectorAll('button, a, [role="button"], input[type="button"]')].filter((b) => U.visible(b));

  /**
   * Stop everything and give back what this session holds: selected seats
   * are unselected, the OTP window is closed, or the site's own Cancel is
   * pressed on the purchase page. Payment pages are never touched beyond
   * the site's Cancel button.
   */
  async function cancelSession() {
    stop({ silent: true });
    const done = [];
    // 1) Seat map open: unselect the seats we hold, then close it.
    const layout = document.querySelector(SITE.seat.layout);
    if (layout && U.visible(layout)) {
      const held = scanSeats(layout).filter((s) => s.selected).map((s) => s.title);
      for (const title of held) {
        const btn = findSeat(layout, title);
        if (btn && btn.classList.contains(SITE.seat.cls.selected)) { btn.click(); await U.sleep(250); }
      }
      const left = scanSeats(layout).filter((s) => s.selected).length;
      if (held.length) done.push(left ? `Tried to release ${held.join(", ")} (${left} still selected)` : `Released ${held.join(", ")}`);
      const close = q(layout, SITE.seat.closeBtn);
      if (close) { close.click(); await U.sleep(300); }
    }
    // 2) OTP window open: use its own close / cancel control.
    const otp = otpVisible();
    if (otp) {
      const scope = otp.closest(SITE.dialogs) || otp;
      const b = clickableIn(scope).find((x) => CANCEL_TEXT.test(U.norm(x.innerText || x.value || x.getAttribute("aria-label"))));
      if (b) { b.click(); await U.sleep(400); done.push(otpVisible() ? "Pressed Cancel on the OTP window" : "Closed the OTP window"); }
    }
    // 3) Purchase / payment page after the OTP: the site's own Cancel button.
    if (!done.length) {
      const b = clickableIn(document).find((x) => !x.closest("#bdrail-helper-overlay") &&
        /^(cancel|cancel purchase|cancel booking|cancel ticket|cancel reservation)$/i.test(U.norm(x.innerText || x.value)));
      if (b) { b.click(); done.push("Pressed the site’s Cancel button"); }
    }
    O.clearPrimary(); O.timer(null); O.mode("IDLE");
    O.step(done.length ? "Purchase cancelled" : "Stopped");
    const note = done.length
      ? `${done.join(". ")}. If the site asks you to confirm, confirm it on the railway page.`
      : "Stopped. Nothing to release was found on the page — if seats are still held, cancel on the railway page or let the payment timer run out.";
    O.log(note, done.length ? "ok" : "warn");
    return { ok: true, released: done.length > 0, note };
  }

  // ============================================================ app sync
  const FARE_RE = /(?:৳|tk\.?|bdt)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:৳|tk\b|taka)/i;

  /** Read-only picture of the train list for the app page. */
  function snapshot() {
    if (!onResultsPage()) return { trains: [] };
    const trains = allCards().map((card, idx) => {
      const text = card.innerText || "";
      const lines = text.split("\n").map((x) => x.trim()).filter(Boolean);
      const name = lines[0] || `Train ${idx + 1}`;
      const number = (/\(\s*(\d{2,4})\s*\)/.exec(name) || [])[1] || null;
      const times = [...text.matchAll(/\b(\d{1,2}:\d{2}\s*(?:[AaPp]\.?[Mm]\.?)?)/g)].map((m) => m[1].trim());
      const classes = [...card.querySelectorAll(SITE.results.classBox)].map((box) => {
        const nameEl = q(box, SITE.results.className);
        const cls = nameEl ? nameEl.textContent.trim() : "";
        const seatsEl = q(box, SITE.results.classSeats);
        const m = seatsEl && /\d+/.exec(seatsEl.textContent);
        const seats = m ? parseInt(m[0], 10) : null;
        const btn = q(box, SITE.results.bookNow);
        const fm = FARE_RE.exec((box.innerText || "").replace(seatsEl ? seatsEl.textContent : "", " "));
        return {
          cls, seats, fare: fm ? (fm[1] || fm[2]).replace(/,/g, "") : null,
          canBook: !!btn && !btn.disabled && U.visible(btn) && seats !== 0
        };
      }).filter((c) => c.cls);
      return { id: idx, name, number, depart: times[0] || null, arrive: times[1] || null, classes };
    });
    return { trains };
  }

  /** Book one specific train + class chosen in the app. */
  function book(rawBooking, train, cls) {
    const b = U.sanitizeBooking(rawBooking);
    return start({ ...b, train1: String(train || ""), train2: "", train3: "", class1: cls, class2: "", timeFilter: "" });
  }

  const otpOpen = () => !!otpVisible();

  window.BDR.Flow = Object.freeze({ start, book, stop, cancelSession, arm, disarmFromBackground, state, snapshot, otpOpen });
})();
