(function () {
  "use strict";

  if (globalThis.SocialMediaCommentModeration) return;

  const SETTINGS_KEY = "commentModerationSettings";
  const MAX_TERMS = 200;
  const MAX_TERM_LENGTH = 60;
  const MAX_TEXT_LENGTH = 4000;
  const FLAG_CLASS = "smb-comment-flag";
  const FLAG_ATTR = "data-smb-comment-flag";
  const LABELS = {
    insult: "Beleidigung",
    threat: "Bedrohung",
    hate: "Hassrede",
    spam: "Spam-Verdacht",
    custom: "Eigenes Wort",
  };

  const STRONG_INSULTS = new Set([
    "arschloch", "arschlocher", "arsch",
    "scheisse", "scheisskerl", "scheisskopf", "scheiss",
    "mistkerl", "hurensohn", "schlampe", "fotze", "wichser", "wichsern",
    "vollidiot", "vollidioten", "depp", "blodmann", "blodmanner",
    "idiot", "idioten", "idiots",
    "trottel", "dummkopf", "dummkopfe",
    "fuck", "fck", "fucking", "fucker", "fuckers", "motherfucker", "motherfuckers", "fuckyou",
    "shit", "bullshit", "asshole", "assholes", "bitch", "bitches", "bastard", "bastards",
    "dickhead", "dickheads", "cunt", "cunts", "whore", "whores", "slut", "sluts", "piss",
  ]);

  const HATE_TERMS = new Set([
    "kanake", "kanaken",
    "nigger", "niggers", "nigga", "niggas",
    "spic", "spics",
    "faggot", "faggots", "fagot", "fagots",
    "tranny", "trannies",
    "chink", "chinks", "gook", "gooks",
    "zigeuner", "judensau", "judensauen",
    "retard", "retards",
  ]);

  const MILD_INSULTS = new Set([
    "dumm", "dumme", "dummer", "dummes", "blod", "blode", "bloder",
    "stupid", "dumb", "hasslich", "haesslich", "eklig", "ekelhaft",
    "loser", "versager", "spinner", "spasti", "spastis",
  ]);

  const TARGET_MARKERS = new Set(["du", "dich", "dir", "dein", "deine", "deiner", "deinem", "you", "your", "yourself", "u"]);

  const PHRASES = [
    { tokens: ["kill", "yourself"], category: "threat", score: 4 },
    { tokens: ["kys"], category: "threat", score: 4 },
    { tokens: ["go", "die"], category: "threat", score: 3 },
    { tokens: ["i", "will", "kill", "you"], category: "threat", score: 4 },
    { tokens: ["i", "will", "shoot", "you"], category: "threat", score: 4 },
    { tokens: ["ich", "bringe", "dich", "um"], category: "threat", score: 4 },
    { tokens: ["ich", "werde", "dich", "umbringen"], category: "threat", score: 4 },
    { tokens: ["bring", "dich", "um"], category: "threat", score: 4 },
    { tokens: ["ich", "erschies", "dich"], category: "threat", score: 4 },
    { tokens: ["fuck", "you"], category: "insult", score: 3 },
    { tokens: ["fuck", "off"], category: "insult", score: 3 },
    { tokens: ["fick", "dich"], category: "insult", score: 3 },
    { tokens: ["halt", "die", "fresse"], category: "insult", score: 3 },
    { tokens: ["halt", "deine", "fresse"], category: "insult", score: 3 },
    { tokens: ["shut", "up"], category: "insult", score: 2 },
    { tokens: ["ich", "hasse", "dich"], category: "insult", score: 2 },
  ];

  const SPAM_STRONG_PHRASES = [
    ["free", "money"], ["earn", "money"], ["geld", "verdienen"], ["gratis", "geld"],
    ["crypto", "giveaway"], ["buy", "followers"], ["cheap", "followers"],
    ["followers", "cheap"], ["cash", "app"], ["dm", "me", "for"], ["text", "me", "for"],
    ["buy", "coins"], ["coins", "free"],
  ];
  const SPAM_WEAK_PHRASES = [
    ["dm", "me"], ["text", "me"], ["check", "my", "page"], ["visit", "my", "page"],
    ["free", "gift"], ["limited", "offer"], ["act", "now"],
  ];
  const CONTACT_TERMS = new Set(["whatsapp", "telegram", "signal", "discord"]);

  const badgeByElement = new WeakMap();

  function stripDiacritics(value) {
    return value
      .replace(/ß/g, "ss")
      .replace(/æ/g, "ae")
      .replace(/ø/g, "o")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function normalizeText(text) {
    let value = stripDiacritics(String(text == null ? "" : text).slice(0, MAX_TEXT_LENGTH).toLowerCase());
    const leet = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s" };
    value = value.replace(/[013457@$]/g, (ch) => leet[ch] || ch);
    return value;
  }

  function tokenize(text) {
    const normalized = normalizeText(text);
    const tokens = normalized.match(/[a-z0-9]+/g) || [];
    return { normalized, tokens };
  }

  function squeezed(token, removeAllRepeated) {
    if (removeAllRepeated) return token.replace(/(.)\1+/g, "$1");
    return token.replace(/(.)\1{2,}/g, "$1$1");
  }

  function candidateTokens(tokens) {
    const candidates = new Set();
    for (const token of tokens) {
      candidates.add(token);
      const squeezedSoft = squeezed(token, false);
      if (squeezedSoft !== token) candidates.add(squeezedSoft);
      const squeezedHard = squeezed(token, true);
      if (squeezedHard !== token) candidates.add(squeezedHard);
    }
    // Catch spellings split by separators such as f.u.c.k or f*ck while
    // keeping ordinary words intact through exact-token checks above.
    let run = "";
    const flushRun = () => {
      if (run.length >= 4 && run.length <= 18) candidates.add(run);
      run = "";
    };
    for (const token of tokens) {
      if (token.length <= 2) {
        run += token;
        if (run.length > 18) flushRun();
      } else {
        // A longer fragment can be the tail of a separator-split word.
        // Add every short prefix of the joined run so a following ordinary
        // word does not hide the joined dictionary word.
        if (run) {
          const joinedRun = run + token;
          for (let end = 4; end <= Math.min(joinedRun.length, 18); end += 1) {
            const prefix = joinedRun.slice(0, end);
            candidates.add(prefix);
            candidates.add(squeezed(prefix, false));
            candidates.add(squeezed(prefix, true));
          }
          // f*ck splits as f + ck, so the dictionary word also needs the
          // run without the following ordinary word.
          if (run.length >= 4) {
            candidates.add(run);
            candidates.add(squeezed(run, false));
            candidates.add(squeezed(run, true));
          }
          // The separator can also sit after the first letters, as in fu*k or fu.ck.
          if (token.length >= 2) {
            for (let end = 1; end <= token.length; end += 1) {
              const prefix = run + token.slice(0, end);
              if (prefix.length < 3 || prefix.length > 18) continue;
              candidates.add(prefix);
              candidates.add(squeezed(prefix, false));
              candidates.add(squeezed(prefix, true));
            }
          }
          // Also keep the short run itself, for spellings such as f*ck
          // where the next token is already an ordinary word.
          if (run.length >= 3) {
            candidates.add(run);
            candidates.add(squeezed(run, false));
            candidates.add(squeezed(run, true));
          }
        }
        flushRun();
      }
    }
    flushRun();
    return candidates;
  }

  function containsPhrase(tokens, phraseTokens) {
    if (!phraseTokens.length || tokens.length < phraseTokens.length) return false;
    const padded = " " + tokens.join(" ") + " ";
    return padded.includes(" " + phraseTokens.join(" ") + " ");
  }

  function parseTerms(input) {
    const rawList = Array.isArray(input)
      ? input
      : String(input == null ? "" : input).split(/[\n,;]+/);
    const seen = new Set();
    const terms = [];
    for (const raw of rawList) {
      const term = String(raw == null ? "" : raw).trim().slice(0, MAX_TERM_LENGTH);
      if (!term || !/[a-zA-Z0-9]/.test(term)) continue;
      const key = normalizeText(term).trim().replace(/\s+/g, " ");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      terms.push(term);
      if (terms.length >= MAX_TERMS) break;
    }
    return terms;
  }

  function parseSettings(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      enabled: source.enabled === true,
      terms: parseTerms(source.terms != null ? source.terms : source.customTerms),
    };
  }

  async function loadSettings() {
    try {
      const stored = await browser.storage.local.get({
        [SETTINGS_KEY]: { enabled: false, terms: [] },
      });
      return parseSettings(stored && stored[SETTINGS_KEY]);
    } catch {
      return parseSettings(null);
    }
  }

  function classify(text, settings) {
    const parsed = parseSettings(settings || {});
    if (!parsed.enabled) return null;
    const { tokens } = tokenize(text);
    if (!tokens.length) return null;
    const candidates = candidateTokens(tokens);
    const scores = { insult: 0, threat: 0, hate: 0, spam: 0, custom: 0 };

    for (const candidate of candidates) {
      if (STRONG_INSULTS.has(candidate)) scores.insult = Math.max(scores.insult, 3);
      if (HATE_TERMS.has(candidate)) scores.hate = Math.max(scores.hate, 4);
    }

    const hasTargetMarker = tokens.some((token) => TARGET_MARKERS.has(token));
    const hasMildInsult = tokens.some((token) => MILD_INSULTS.has(token) || candidates.has(token) && MILD_INSULTS.has(token));
    if (hasMildInsult && hasTargetMarker) scores.insult = Math.max(scores.insult, 2);

    for (const phrase of PHRASES) {
      if (containsPhrase(tokens, phrase.tokens)) {
        scores[phrase.category] = Math.max(scores[phrase.category], phrase.score);
      }
    }

    let spamScore = 0;
    const normalized = normalizeText(text);
    const hasUrl = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|xyz|top|click|shop|store|info|ru)\b/.test(normalized);
    if (hasUrl) spamScore += 2;
    const hasContactApp = tokens.some((token) => CONTACT_TERMS.has(token));
    if (hasContactApp) spamScore += 2;
    if (/\+?\d[\d\s()/-]{6,}\d/.test(normalized) && (hasContactApp || hasUrl)) spamScore += 1;
    for (const phrase of SPAM_STRONG_PHRASES) {
      if (containsPhrase(tokens, phrase)) spamScore = Math.max(spamScore + 2, 3);
    }
    for (const phrase of SPAM_WEAK_PHRASES) {
      if (containsPhrase(tokens, phrase)) spamScore += 1;
    }
    if (hasUrl && (hasContactApp || spamScore >= 3)) spamScore += 1;
    scores.spam = spamScore;

    for (const term of parsed.terms) {
      const termTokens = tokenize(term).tokens;
      if (!termTokens.length) continue;
      const phrase = termTokens.join(" ");
      const joined = termTokens.join("");
      if (containsPhrase(tokens, termTokens) || candidates.has(joined)) {
        void phrase;
        scores.custom = Math.max(scores.custom, 3);
        break;
      }
    }

    const categories = Object.keys(scores).filter((key) => {
      if (key === "spam") return scores[key] >= 3;
      return scores[key] >= 2;
    });
    if (!categories.length) return null;
    const maxScore = Math.max(...categories.map((key) => scores[key]));
    return {
      level: maxScore >= 3 ? "strong" : "risk",
      categories,
      labels: categories.map((key) => LABELS[key]),
      score: maxScore,
    };
  }

  function badgeText(result) {
    const labels = result && Array.isArray(result.labels) && result.labels.length
      ? result.labels
      : (result && result.categories || []).map((key) => LABELS[key] || key);
    return "⚠ " + labels.join(" · ");
  }

  function badgeTitle(result) {
    const labels = result && Array.isArray(result.labels) && result.labels.length
      ? result.labels.join(", ")
      : "verdächtiger Inhalt";
    return "Mögliche " + labels + ". Bitte den Kommentar prüfen. Es wurde nichts automatisch blockiert oder gemeldet.";
  }

  function markElement(element, result, badgeParent) {
    if (!element || !result) return null;
    const parent = badgeParent && typeof badgeParent.appendChild === "function" ? badgeParent : element;
    if (!parent || typeof parent.appendChild !== "function") return null;
    const signature = String(result.level || "") + ":" + (result.categories || []).join(",");
    let badge = badgeByElement.get(element);
    if (!badge || !badge.isConnected) {
      badge = document.createElement("span");
      badge.className = FLAG_CLASS;
      badge.setAttribute("role", "note");
      parent.appendChild(badge);
      badgeByElement.set(element, badge);
      try { element.setAttribute(FLAG_ATTR, "1"); } catch { /* marker is decorative */ }
    } else if (badge.parentElement !== parent) {
      parent.appendChild(badge);
    }
    if (badge.getAttribute && badge.getAttribute("data-signature") === signature) return badge;
    badge.setAttribute("data-signature", signature);
    badge.setAttribute("data-level", String(result.level || "risk"));
    badge.setAttribute("title", badgeTitle(result));
    badge.textContent = badgeText(result);
    return badge;
  }

  function unmarkElement(element) {
    if (!element) return;
    const badge = badgeByElement.get(element);
    if (badge) badge.remove();
    badgeByElement.delete(element);
    try { element.removeAttribute(FLAG_ATTR); } catch { /* ignore */ }
  }

  function clearMarks(root) {
    const scope = root && typeof root.querySelectorAll === "function" ? root : document;
    try {
      scope.querySelectorAll("." + FLAG_CLASS).forEach((badge) => badge.remove());
    } catch { /* ignore */ }
    try {
      scope.querySelectorAll("[" + FLAG_ATTR + "]").forEach((element) => {
        try { element.removeAttribute(FLAG_ATTR); } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
  }

  globalThis.SocialMediaCommentModeration = {
    SETTINGS_KEY,
    FLAG_CLASS,
    FLAG_ATTR,
    LABELS,
    parseTerms,
    parseSettings,
    loadSettings,
    classify,
    normalizeText,
    tokenize,
    markElement,
    unmarkElement,
    clearMarks,
  };
})();
