// ---------- Play hands: a full game dealt from a shoe, with a coach ----------
// Same rules as the chart: 6 decks, dealer stands on soft 17, dealer checks for
// blackjack, double on any two cards, double after split, split up to 4 hands,
// split Aces get one card each, blackjack pays 3:2, no surrender.

const PLAY_DECKS = 6;
const BET = 10;
const START_CHIPS = 1000;
const DEAL_MS = 380;      // pause between dealt cards
const DEALER_MS = 750;    // pause between dealer draws
const SUIT_SYMS = SUITS;  // from app.js

let playSpeed = 1;   // 0 skips the dealing pauses (used for testing)
const sleep = ms => new Promise(r => setTimeout(r, ms * playSpeed));

let play = storeGet('bj-play', null);
if (!play || typeof play.chips !== 'number') {
  play = { chips: START_CHIPS, hands: 0, decisions: 0, correct: 0 };
}
const savePlay = () => storeSet('bj-play', play);

// ----- Shoe -----
let shoe = [];
let cardId = 0;
function newShoe() {
  shoe = [];
  for (let d = 0; d < PLAY_DECKS; d++) {
    for (const suit of SUIT_SYMS) for (const rank of RANKS) shoe.push({ rank, suit });
  }
  for (let i = shoe.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shoe[i], shoe[j]] = [shoe[j], shoe[i]];
  }
}
const CUT = Math.round(PLAY_DECKS * 52 * 0.25);   // reshuffle with a quarter left
function draw() { return { ...shoe.pop(), id: ++cardId, fresh: true }; }

// ----- Focus: deal yourself only soft hands and/or pairs -----
let focus = storeGet('bj-play-focus', 'all');
const FOCUS_TYPES = { all: [], soft: ['soft'], pair: ['pair'], both: ['soft', 'pair'] };
if (!FOCUS_TYPES[focus]) focus = 'all';

// Take a random card matching test out of the shoe (null if none left)
function pull(test) {
  const idx = [];
  shoe.forEach((c, i) => { if (test(c)) idx.push(i); });
  if (!idx.length) return null;
  const [c] = shoe.splice(randomFrom(idx), 1);
  return { ...c, id: ++cardId, fresh: true };
}

// Your two starting cards for the chosen focus, or null to deal normally
function focusCards() {
  const types = FOCUS_TYPES[focus];
  if (!types.length) return null;
  const type = randomFrom(types);
  let a, b;
  if (type === 'soft') {   // Ace + 2..9 (soft 13 to soft 20, never blackjack)
    a = pull(c => c.rank === 'A');
    b = pull(c => c.rank !== 'A' && rankValue(c.rank) <= 9);
  } else {                 // any pair, every rank equally often
    const key = randomFrom(TABLES.pair.rows);
    a = pull(c => pairKey(c.rank) === key);
    b = pull(c => pairKey(c.rank) === key);
  }
  if (!a || !b) {   // shoe can't make this hand: put back what we took
    for (const c of [a, b]) if (c) shoe.splice(Math.floor(Math.random() * shoe.length), 0, { rank: c.rank, suit: c.suit });
    return null;
  }
  return Math.random() < 0.5 ? [a, b] : [b, a];
}

// ----- Hand math -----
function handTotal(cards) {
  let total = 0, aces = 0;
  for (const c of cards) { total += rankValue(c.rank); if (c.rank === 'A') aces++; }
  while (total > 21 && aces) { total -= 10; aces--; }
  return { total, soft: aces > 0 };
}
const colKey = card => (card.rank === 'A' ? 'A' : String(rankValue(card.rank)));
const isBlackjack = h => h.cards.length === 2 && !h.fromSplit && handTotal(h.cards).total === 21;

// ----- Round state -----
let round = null;
let busy = false;
let coachOn = storeGet('bj-coach', true);
let pendingMistakes = [];   // when the coach is off, shown after the hand

function canDouble(h) { return h.cards.length === 2 && !h.splitAces; }
function canSplit(h) {
  return h.cards.length === 2 && !h.splitAces && round.hands.length < 4
    && pairKey(h.cards[0].rank) === pairKey(h.cards[1].rank);
}

// What basic strategy says for this hand right now
function bestPlay(h) {
  const dealer = colKey(round.dealer[0]);
  if (canSplit(h)) {
    const pk = pairKey(h.cards[0].rank);
    const chart = PAIRS[pk][DEALER_COLS.indexOf(dealer)];
    return { code: chart === 'Ds' ? 'D' : chart, chart, type: 'pair', value: pk, dealer };
  }
  const { total, soft } = handTotal(h.cards);
  if (soft && total <= 12) return { code: 'H', chart: 'H', type: 'soft', value: total, dealer };
  const type = soft ? 'soft' : 'hard';
  const chart = getChartAction(type, total, dealer);
  let code = chart;
  if (chart === 'D') code = canDouble(h) ? 'D' : 'H';
  if (chart === 'Ds') code = canDouble(h) ? 'D' : 'S';
  return { code, chart, type, value: total, dealer };
}

function explain(bp, h) {
  if (bp.type === 'soft' && bp.value <= 12) return { rule: '<strong>Soft 12:</strong> always hit.', row: '' };
  const rowKey = rowKeyFor(bp.type, bp.value);
  const rule = ruleFor(bp.type, rowKey);
  let extra = '';
  if ((bp.chart === 'D' || bp.chart === 'Ds') && !canDouble(h)) {
    extra = `<div class="why">The chart says double, but you can only double on your first two cards, so ${bp.code === 'H' ? 'hit' : 'stand'}.</div>`;
  } else {
    const why = whyFor(bp.type, bp.value, bp.dealer, bp.code);
    if (why) extra = `<div class="why">${why}</div>`;
  }
  return {
    rule: `<strong>${rule.label}:</strong> ${rule.text}.${extra}`,
    row: miniRow(bp.type, rowKey, bp.dealer),
  };
}

function recordMiss(bp) {
  const ok = (bp.type === 'pair') || (bp.type === 'hard' && bp.value >= 5 && bp.value <= 20)
    || (bp.type === 'soft' && bp.value >= 13 && bp.value <= 20);
  if (!ok) return;
  const k = missKey(bp.type, bp.value, bp.dealer);
  stats.misses[k] = (stats.misses[k] || 0) + 1;
  storeSet('bj-stats-v2', stats);
  renderProgress();
}

// ----- Rendering -----
function cardEl(c, faceDown) {
  const el = document.createElement('div');
  if (faceDown) {
    el.className = 'card back';
  } else {
    el.className = 'card' + (c.suit.red ? ' red' : '');
    el.textContent = c.rank + c.suit.sym;
  }
  if (c.fresh) { el.classList.add('deal-in'); c.fresh = false; }
  if (c.flip) { el.classList.add('flip-in'); c.flip = false; }
  return el;
}

function totalText(cards) {
  const { total, soft } = handTotal(cards);
  if (total > 21) return `${total} · Bust`;
  return soft && total < 21 ? `Soft ${total}` : String(total);
}

function renderPlay() {
  document.getElementById('play-chips').textContent = play.chips;
  document.getElementById('play-shoe').textContent = shoe.length;
  const acc = play.decisions ? pct(play.correct / play.decisions) : '–';
  document.getElementById('play-acc').textContent = `${acc} (${play.correct}/${play.decisions})`;

  const dWrap = document.getElementById('dealer-cards');
  const dTotal = document.getElementById('dealer-total');
  dWrap.innerHTML = '';
  if (round) {
    round.dealer.forEach((c, i) => dWrap.appendChild(cardEl(c, i === 1 && !round.holeShown)));
    const shown = round.holeShown ? round.dealer : round.dealer.slice(0, 1);
    dTotal.textContent = shown.length ? totalText(shown) : '';
  } else {
    dTotal.textContent = '';
  }

  const pWrap = document.getElementById('player-hands');
  pWrap.innerHTML = '';
  if (round) {
    round.hands.forEach((h, i) => {
      const box = document.createElement('div');
      const active = round.phase === 'player' && i === round.active;
      box.className = 'p-hand' + (active ? ' active' : '') + (h.result ? ` res-${h.result.kind}` : '');
      const cards = document.createElement('div');
      cards.className = 'cards table-cards';
      h.cards.forEach(c => cards.appendChild(cardEl(c, false)));
      box.appendChild(cards);
      const info = document.createElement('div');
      info.className = 'p-info';
      const label = isBlackjack(h) ? 'Blackjack' : (h.cards.length ? totalText(h.cards) : '');
      info.innerHTML = `<span>${label}</span><span class="p-bet">Bet ${h.bet}${h.doubled ? ' (doubled)' : ''}</span>`
        + (h.result ? `<span class="p-result">${h.result.text}</span>` : '');
      box.appendChild(info);
      pWrap.appendChild(box);
    });
  }
  renderButtons();
}

function renderButtons() {
  const phase = round ? round.phase : 'idle';
  const acts = document.getElementById('play-actions');
  const ins = document.getElementById('insurance-actions');
  const deal = document.getElementById('deal-btn');
  acts.hidden = phase !== 'player';
  ins.hidden = phase !== 'insurance';
  deal.hidden = !(phase === 'idle' || phase === 'done');
  if (phase === 'player') {
    const h = round.hands[round.active];
    acts.querySelectorAll('button').forEach(b => {
      const a = b.dataset.act;
      b.disabled = busy || (a === 'D' && !canDouble(h)) || (a === 'P' && !canSplit(h));
    });
  }
  ins.querySelectorAll('button').forEach(b => { b.disabled = busy; });
}

function setMsg(html) { document.getElementById('table-msg').innerHTML = `<span>${html}</span>`; }

function showCoach(kind, title, body) {
  const c = document.getElementById('coach');
  c.className = `feedback show ${kind}`;
  document.getElementById('coach-title').textContent = title;
  document.getElementById('coach-rule').innerHTML = body ? body.rule : '';
  document.getElementById('coach-row').innerHTML = body ? body.row : '';
}
function hideCoach() { document.getElementById('coach').className = 'feedback'; }

// ----- Round flow -----
async function dealRound() {
  if (busy) return;
  busy = true;
  hideCoach();
  pendingMistakes = [];
  if (play.chips < BET) {
    play.chips = START_CHIPS;
    setMsg('Out of chips. Topped you back up to ' + START_CHIPS + '.');
    await sleep(900);
  }
  if (shoe.length < CUT) {
    newShoe();
    setMsg('Shuffling a new shoe…');
    renderPlay();
    await sleep(900);
  }
  play.chips -= BET;
  round = {
    dealer: [], hands: [{ cards: [], bet: BET }], active: 0,
    phase: 'dealing', holeShown: false, insurance: 0,
  };
  setMsg('');
  renderPlay();
  // Real dealing order: you, dealer up, you, dealer face down
  let mine = focusCards();
  if (FOCUS_TYPES[focus].length && !mine) {
    // e.g. Soft mode has used up the Aces in this shoe
    newShoe();
    setMsg('Shuffling a new shoe…');
    renderPlay();
    await sleep(900);
    setMsg('');
    mine = focusCards();
  }
  const yours = () => round.hands[0].cards.push(mine ? mine[round.hands[0].cards.length] : draw());
  const order = [yours, () => round.dealer.push(draw()), yours, () => round.dealer.push(draw())];
  for (const step of order) {
    await sleep(DEAL_MS);
    step();
    renderPlay();
  }
  busy = false;

  if (round.dealer[0].rank === 'A') {
    round.phase = 'insurance';
    setMsg(isBlackjack(round.hands[0]) ? 'Dealer shows an Ace. Even money?' : 'Dealer shows an Ace. Insurance?');
    renderPlay();
    return;
  }
  await afterInsurance();
}

async function answerInsurance(take) {
  if (busy || round.phase !== 'insurance') return;
  const firstTry = !round.insMissed;
  if (firstTry) play.decisions++;
  if (take) {
    const why = { rule: '<strong>Insurance:</strong> never take it (or even money).'
      + '<div class="why">It’s a side bet that the dealer has blackjack. It loses money over time, even when you have blackjack.</div>', row: '' };
    if (coachOn) {
      round.insMissed = true;
      savePlay();
      showCoach('bad', 'Not quite. Say no to insurance.', why);
      return;   // counted as a miss; wait for "No"
    }
    pendingMistakes.push('Took insurance (never take it).');
    round.insurance = BET / 2;
    play.chips -= round.insurance;
  } else {
    if (firstTry) play.correct++;
    hideCoach();
  }
  savePlay();
  round.phase = 'dealing';
  await afterInsurance();
}

async function afterInsurance() {
  busy = true;
  setMsg('');
  const up = round.dealer[0];
  if (up.rank === 'A' || rankValue(up.rank) === 10) {
    setMsg('Dealer checks for blackjack…');
    renderPlay();
    await sleep(900);
    if (handTotal(round.dealer).total === 21) {
      round.holeShown = true;
      round.dealer[1].flip = true;
      busy = false;
      return finishRound('Dealer has blackjack.');
    }
    setMsg('No blackjack. Your move.');
  }
  busy = false;
  if (round.insurance) {
    setMsg('No blackjack. Your insurance bet loses.');
  }
  if (isBlackjack(round.hands[0])) return finishRound('Blackjack!');
  round.phase = 'player';
  renderPlay();
  checkAutoAdvance();
}

async function playerAct(act) {
  if (busy || !round || round.phase !== 'player') return;
  const h = round.hands[round.active];
  const bp = bestPlay(h);
  const firstTry = !h.missedThisDecision;

  if (act !== bp.code) {
    if (firstTry) { play.decisions++; recordMiss(bp); }
    h.missedThisDecision = true;
    savePlay();
    if (coachOn) {
      showCoach('bad', `Not quite. The play is ${ACTION_NAMES[bp.code]}.`, explain(bp, h));
      renderPlay();
      return;
    }
    pendingMistakes.push(`${handDesc(h, bp)}: you chose ${ACTION_NAMES[act]}, the chart says ${ACTION_NAMES[bp.code]}.`);
  } else {
    if (firstTry) play.decisions++;
    if (firstTry) play.correct++;
    savePlay();
    hideCoach();
  }
  h.missedThisDecision = false;

  busy = true;
  renderButtons();
  if (act === 'H') {
    await sleep(250);
    h.cards.push(draw());
  } else if (act === 'S') {
    h.done = true;
  } else if (act === 'D') {
    play.chips -= h.bet;
    h.bet *= 2;
    h.doubled = true;
    await sleep(250);
    h.cards.push(draw());
    h.done = true;
  } else if (act === 'P') {
    play.chips -= h.bet;
    const second = h.cards.pop();
    const aces = h.cards[0].rank === 'A';
    const newHand = { cards: [second], bet: h.bet, fromSplit: true, splitAces: aces };
    h.fromSplit = true;
    h.splitAces = aces;
    round.hands.splice(round.active + 1, 0, newHand);
    renderPlay();
    await sleep(DEAL_MS);
    h.cards.push(draw());
    renderPlay();
    await sleep(DEAL_MS);
    newHand.cards.push(draw());
    if (aces) { h.done = true; newHand.done = true; }
  }
  savePlay();
  busy = false;
  renderPlay();
  checkAutoAdvance();
}

function handDesc(h, bp) {
  if (bp.type === 'pair') return `${TABLES.pair.name(bp.value)} vs ${bp.dealer}`;
  return `${bp.type === 'soft' ? 'Soft' : 'Hard'} ${bp.value} vs ${bp.dealer}`;
}

// Move past hands that are finished (bust, 21, stood, doubled, split Aces)
function checkAutoAdvance() {
  if (!round || round.phase !== 'player') return;
  while (round.active < round.hands.length) {
    const h = round.hands[round.active];
    const t = handTotal(h.cards).total;
    if (h.cards.length === 1) {   // a split hand waiting for its second card
      h.cards.push(draw());
      renderPlay();
      continue;
    }
    if (h.done || t >= 21) { h.done = true; round.active++; continue; }
    break;
  }
  if (round.active >= round.hands.length) {
    dealerTurn();
  } else {
    if (round.hands.length > 1) setMsg(`Playing hand ${round.active + 1} of ${round.hands.length}.`);
    renderPlay();
  }
}

async function dealerTurn() {
  round.phase = 'dealer';
  busy = true;
  renderPlay();
  await sleep(500);
  round.holeShown = true;
  round.dealer[1].flip = true;
  setMsg('Dealer flips the hidden card.');
  renderPlay();
  const allBust = round.hands.every(h => handTotal(h.cards).total > 21);
  if (!allBust) {
    while (true) {
      const { total } = handTotal(round.dealer);
      if (total >= 17) break;   // stands on all 17s, including soft 17
      await sleep(DEALER_MS);
      setMsg(`Dealer has ${totalText(round.dealer)}, must hit.`);
      round.dealer.push(draw());
      renderPlay();
    }
  }
  await sleep(500);
  busy = false;
  const d = handTotal(round.dealer).total;
  finishRound(d > 21 ? 'Dealer busts.' : (allBust ? '' : `Dealer stands on ${d}.`));
}

function finishRound(msg) {
  if (!round.holeShown) { round.holeShown = true; round.dealer[1].flip = true; }
  const dealerBJ = round.dealer.length === 2 && handTotal(round.dealer).total === 21;
  const d = handTotal(round.dealer).total;
  let net = -round.insurance;
  if (round.insurance && dealerBJ) net += round.insurance * 3;   // 2:1 plus the stake back
  if (round.insurance && dealerBJ) play.chips += round.insurance * 3;

  round.hands.forEach(h => {
    const p = handTotal(h.cards).total;
    let kind, text, back;
    if (isBlackjack(h) && !dealerBJ) { kind = 'win'; back = h.bet * 2.5; text = `Blackjack +${h.bet * 1.5}`; }
    else if (dealerBJ && isBlackjack(h)) { kind = 'push'; back = h.bet; text = 'Push'; }
    else if (dealerBJ) { kind = 'lose'; back = 0; text = `Lose −${h.bet}`; }
    else if (p > 21) { kind = 'lose'; back = 0; text = `Bust −${h.bet}`; }
    else if (d > 21 || p > d) { kind = 'win'; back = h.bet * 2; text = `Win +${h.bet}`; }
    else if (p === d) { kind = 'push'; back = h.bet; text = 'Push'; }
    else { kind = 'lose'; back = 0; text = `Lose −${h.bet}`; }
    play.chips += back;
    net += back - h.bet;
    h.result = { kind, text };
  });
  play.hands++;
  savePlay();
  round.phase = 'done';
  const netText = net > 0 ? `You win ${net}.` : net < 0 ? `You lose ${-net}.` : 'Push.';
  setMsg(`${msg ? msg + ' ' : ''}<strong>${netText}</strong>`);
  if (pendingMistakes.length) {
    showCoach('bad', `Mistakes this hand: ${pendingMistakes.length}`,
      { rule: pendingMistakes.map(m => `<div>• ${m}</div>`).join(''), row: '' });
  }
  renderPlay();
}

// ----- Wiring -----
document.getElementById('deal-btn').addEventListener('click', dealRound);
document.querySelectorAll('#play-actions button').forEach(b =>
  b.addEventListener('click', () => playerAct(b.dataset.act)));
document.querySelectorAll('#insurance-actions button').forEach(b =>
  b.addEventListener('click', () => answerInsurance(b.dataset.ins === 'yes')));

const coachToggle = document.getElementById('coach-toggle');
coachToggle.checked = coachOn;
coachToggle.addEventListener('change', () => { coachOn = coachToggle.checked; storeSet('bj-coach', coachOn); });

document.getElementById('play-reset').addEventListener('click', () => {
  if (busy) return;
  if (!confirm('Reset your practice chips and play stats?')) return;
  play = { chips: START_CHIPS, hands: 0, decisions: 0, correct: 0 };
  savePlay();
  round = null;
  hideCoach();
  setMsg('Tap Deal to start.');
  renderPlay();
});

function setFocus(f) {
  focus = f;
  storeSet('bj-play-focus', f);
  document.querySelectorAll('.focus-chip').forEach(c => {
    c.classList.toggle('active', c.dataset.focus === f);
    c.setAttribute('aria-checked', c.dataset.focus === f);
  });
}
document.querySelectorAll('.focus-chip').forEach(c => c.addEventListener('click', () => setFocus(c.dataset.focus)));
setFocus(focus);

// Drills / Play switch inside the Practice tab
function setPracticeView(v) {
  document.getElementById('drill-view').hidden = v !== 'drill';
  document.getElementById('play-view').hidden = v !== 'play';
  document.querySelectorAll('.view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  storeSet('bj-practice-view', v);
}
document.querySelectorAll('.view-btn').forEach(b => b.addEventListener('click', () => setPracticeView(b.dataset.view)));

newShoe();
setMsg('Tap Deal to start.');
renderPlay();
setPracticeView(storeGet('bj-practice-view', 'drill'));
