/*
 * BD Rail Booking Helper — site map.
 *
 * Every selector, URL and text pattern that depends on eticket.railway.gov.bd
 * lives here. If the website changes, this is the only file that should need
 * editing.
 *
 *   VERIFIED   = taken from real page HTML.
 *   UNVERIFIED = a best guess; it fails safe (the helper pauses or skips).
 */
(function (global) {
  "use strict";
  const BDR = (global.BDR = global.BDR || {});

  BDR.SITE = Object.freeze({
    origin: "https://eticket.railway.gov.bd",
    // VERIFIED: query names are fromcity, tocity, doj, class.
    searchPath: "/booking/train/search",
    dateFormatInUrl: "DD-MMM-YYYY",
    // UNVERIFIED: format written into the Date of Journey box.
    dateFormatInBox: "DD-MMM-YYYY",

    // Class codes, as used by the site's own <select id="choose_class">.
    classes: Object.freeze([
      { value: "S_CHAIR", label: "Shovan Chair" },
      { value: "SHOVAN", label: "Shovan" },
      { value: "SNIGDHA", label: "Snigdha" },
      { value: "F_SEAT", label: "First Seat" },
      { value: "F_CHAIR", label: "First Chair" },
      { value: "F_BERTH", label: "First Berth" },
      { value: "AC_S", label: "AC Seat" },
      { value: "AC_CHAIR", label: "AC Chair" },
      { value: "AC_B", label: "AC Berth" },
      { value: "SHULOV", label: "Shulov" }
    ]),

    // VERIFIED: search form.
    form: Object.freeze({
      container: "app-modify-search",
      from: "#dest_from",
      to: "#dest_to",
      date: "#doj",
      seatClass: "#choose_class"
    }),
    // UNVERIFIED: suggestion list under the From/To boxes (jQuery UI).
    autocompleteItems: "ul.ui-autocomplete li.ui-menu-item",

    // VERIFIED: train results. Train name/number is matched by text.
    results: Object.freeze({
      classRow: "div.seat-classes-row",
      classBox: ".single-seat-class",
      className: ".seat-class-name",
      classSeats: ".all-seats",
      bookNow: "button.book-now-btn",
      // UNVERIFIED: set a selector here once confirmed; a text scan is used otherwise.
      departureTime: null
    }),

    // VERIFIED: seat map.
    seat: Object.freeze({
      layout: "app-seat-layout",
      coachSelect: "#select-bogie",
      coachLabel: ".deck-text",
      row: ".seat-row",
      group: ".seat-in-row",
      button: "button.btn-seat",
      cls: Object.freeze({
        available: "seat-available",
        selected: "seat-selected",
        booked: "seat-booked",
        hidden: "seat-hidden"
      }),
      panelRows: "#tbl_seat_list tr.seat-info-row-last",
      boarding: "#boardingpoint",
      continueBtn: "button.continue-btn",
      closeBtn: "button.btn-close-seat-layout"
    }),

    // VERIFIED: OTP window. The helper only READS these.
    otp: Object.freeze({
      container: "#confirm-booking-otp-verification",
      input: "input.rec-otp",
      paymentTimer: ".countdown-clock",
      resendTimer: ".resend-otp-div .timer",
      // UNVERIFIED: found by text inside the OTP window.
      verifyText: /^(verify|verify otp|confirm|submit|proceed|continue)$/i,
      resendText: /resend/i,
      errorText: /invalid|incorrect|wrong|expired|mismatch|not match|try again/i
    }),

    // UNVERIFIED: login page. Used only when YOU press "Sign in" in the app.
    // Fields are found by type/label when these selectors don't match.
    login: Object.freeze({
      path: "/login",
      username: 'input[type="tel"], input[name*="mobile" i], input[id*="mobile" i], input[formcontrolname*="mobile" i], input[name*="phone" i], input[type="email"], input[name*="user" i]',
      password: 'input[type="password"]',
      submitText: /^(log ?in|sign ?in|login now)$/i,
      errorText: /invalid|incorrect|wrong|not match|not found|doesn.?t exist|does not exist|failed|blocked|try again/i,
      // VERIFIED (Dec 2026): a Cloudflare Turnstile "Verify you are human" box
      // appears under the password once you start typing. YOU tick it; the
      // helper only notices when Cloudflare has accepted it.
      turnstile: Object.freeze({
        widget: 'iframe[src*="challenges.cloudflare.com"], iframe[title*="cloudflare" i], .cf-turnstile, [id^="cf-chl-widget"], [class*="turnstile" i]',
        token: 'input[name="cf-turnstile-response"], input[name*="turnstile" i]'
      })
    }),

    // UNVERIFIED, used only to PAUSE. The helper never touches CAPTCHA.
    pause: Object.freeze({
      loginUrlPart: "/login",
      loginPassword: 'input[type="password"]',
      captcha: Object.freeze([
        'iframe[src*="recaptcha"]',
        'iframe[src*="hcaptcha"]',
        'iframe[title*="challenge" i]',
        'iframe[src*="challenges.cloudflare.com"]',
        'img[src*="captcha" i]',
        'input[name*="captcha" i]'
      ]),
      sessionPhrases: Object.freeze([
        "session has expired",
        "session expired",
        "session timed out",
        "please login again",
        "please log in again"
      ])
    }),

    // Generic modal containers. Dialogs that contain the seat map or the OTP
    // window are part of the booking flow and are never treated as blockers.
    dialogs: '[role="dialog"], [aria-modal="true"], .modal.show, .modal.in, .swal2-popup, .cdk-overlay-pane, .sweet-alert, .alertify',

    // UNVERIFIED heuristic for a seat-hold countdown near the seat panel.
    seatHoldTimer: '[class*="timer" i], [class*="countdown" i], [class*="remaining" i]'
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
