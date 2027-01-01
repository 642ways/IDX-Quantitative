const DASH = "—";
const app = document.getElementById("app");
const banner = document.getElementById("banner");
const dataDate = document.getElementById("data-date");
const refreshButton = document.getElementById("refresh");
// The static site on Vercel reads daily JSON files instead of asking a running server
const STATIC_SITE = document.querySelector('meta[name="idx-mode"]')?.content === "static";
const KINDS = { long: "Long term", short: "Short term", pair: "Pair trade" };
const PLAY_HELP = { long: "Long-term play", short: "Short-term play", pair: "Pair trade rules" };
const ENDINGS = "Hits target, hits stop, neither in time";
const MARKET_TYPES = ["Rally", "Quiet", "Weakening", "Panic", "Rebound"];
let filter = "all";
let polling = false;
let chartPlays = [];
let regimeData = null;
let marketTypeData = null;
let equityData = null;
let showAllRecord = false;
let lastDataDate = null;
const RECORD_ROWS = 6;
const LOADING_DELAY = 150; // Fast loads skip the placeholder, so the page doesn't flash
let settings = null;
let helpTopics = [];
let helpTimer;
const HELP_HIDE_DELAY = 200;
const helpBox = document.getElementById("helpbox");

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const missing = (value) => value === null || value === undefined;
const price = (value) => (missing(value) ? DASH : Math.round(value).toLocaleString("en-US"));
const times = (value) => (missing(value) ? DASH : `${value.toFixed(1)}x`);
const rupiah = (value) =>
  missing(value) ? DASH : `Rp ${value.toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 100 ? 1 : 0 })}`;
const money = (value) => {
  if (missing(value)) return DASH;
  const size = Math.abs(value);
  return size >= 1e12 ? `Rp ${(value / 1e12).toFixed(1)} tn` : `Rp ${(value / 1e9).toFixed(0)} bn`;
};
const pct = (value, digits = 1) => (missing(value) ? DASH : `${(value * 100).toFixed(digits)}%`);
const signedPct = (value) => (missing(value) ? DASH : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`);
const help = (key, label = key) =>
  `<button type="button" class="help" data-help="${esc(key)}" aria-label="Explain ${esc(label)}">?</button>`;
const topicHelp = (topic, label) => help(`topic:${topic}`, label);
const tag = (kind) => `<span class="tag ${esc(kind)}">${esc(KINDS[kind] || kind)}</span>`;

async function getJson(url) {
  const response = await fetch(STATIC_SITE ? `${url}.json` : url);
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function showStatus(today) {
  dataDate.textContent = today.data_date ? `Data as of ${today.data_date}` : "No data yet";
  banner.hidden = !today.warnings.length;
  banner.textContent = today.warnings.join(" ");
  if (STATIC_SITE) {
    refreshButton.hidden = true;
    if (today.data_date) dataDate.textContent += ". Updates on weekdays from about 16:30 WIB";
    return;
  }
  refreshButton.disabled = today.refreshing;
  refreshButton.textContent = today.refreshing ? "Refreshing…" : "Refresh";
  if (today.refreshing) pollRefresh();
}

function setNav(active) {
  document.querySelectorAll("[data-nav]").forEach((link) => {
    link.classList.toggle("active", link.dataset.nav === active);
  });
}

function pollRefresh() {
  if (polling) return;
  polling = true;
  const timer = setInterval(async () => {
    const { running } = await getJson("/api/refresh/status");
    if (running) return;
    clearInterval(timer);
    polling = false;
    route();
  }, 2000);
}

// Stop on the left, target on the right, the buy zone as a dark mark: lengths show downside and upside
function planBar(p) {
  const low = p.stop;
  const span = p.target - low || 1;
  const at = (value) => Math.max(0, Math.min(100, ((value - low) / span) * 100));
  const label = `Stop ${price(p.stop)}, buy ${price(p.entry_low)} to ${price(p.entry_high)}, target ${price(p.target)}`;
  return `<div class="plan" title="${label}" role="img" aria-label="${label}">
      <div class="plan-track">
        <span class="plan-risk" style="left:0;width:${at(p.entry_low).toFixed(1)}%"></span>
        <span class="plan-reward" style="left:${at(p.entry_high).toFixed(1)}%;right:0"></span>
        <span class="plan-entry" style="left:${at(p.entry_low).toFixed(1)}%;width:max(3px, ${(at(p.entry_high) - at(p.entry_low)).toFixed(1)}%)"></span>
      </div>
      <div class="plan-ends"><span>${signedPct(-p.downside)}</span><span>${signedPct(p.upside)}</span></div>
    </div>`;
}

function chanceBar(mc) {
  if (!mc) return DASH;
  const share = pct(mc.target_prob, 0);
  return `<div class="chance" title="Hits target ${share}, hits stop ${pct(mc.stop_prob, 0)}, neither ${pct(mc.neither_prob, 0)}">
      <div class="track"><div class="fill" style="width:${(mc.target_prob * 100).toFixed(1)}%"></div></div><span>${share}</span>
    </div>`;
}

const DCF_WORDS = { below: "price is below the range", inside: "price is inside the range", above: "price is above the range" };
const dcfGap = (upside) => `value ${pct(Math.abs(upside), 0)} ${upside >= 0 ? "above" : "below"} the price`;

// Whether the DCF sees the same thing as the pick, in a line under the reason
function dcfLine(summary) {
  if (!summary) return "";
  const d = summary.dcf;
  if (!d) return `<small class="dcfline">DCF: no value for this stock</small>`;
  const words = d.position ? `${DCF_WORDS[d.position]}, ` : "";
  return `<small class="dcfline">DCF: ${words}${dcfGap(d.upside)}${d.weak ? ". Weak estimate" : ""}</small>`;
}

// The short-term rule stays on show, so what testing found about it has to sit beside it
function losingRule(backtest) {
  const short = backtest && backtest.short;
  return short && !missing(short.avg_return) && short.avg_return <= 0 ? short : null;
}

function anyDayWords(short) {
  const any = short.any_day;
  if (!any || missing(any.avg_return)) return "";
  const better = short.avg_return > any.avg_return;
  return `${better ? "Better than" : "No better than"} buying on any day with the same stop and target, which averaged ${signedPct(any.avg_return)}.`;
}

function losingRuleNote(today) {
  const short = losingRule(today.backtest);
  const tickers = today.picks.filter((p) => p.kind === "short").map((p) => p.ticker);
  if (!short || !tickers.length) return "";
  return `<div class="overlapnote" role="note"><b>The short-term rule has lost money in testing</b>${help("Any-day check")}
      <p>${signedPct(short.avg_return)} a trade after fees, over ${short.trades.toLocaleString("en-US")} past trades. ${anyDayWords(short)}
      Today that covers ${tickers.map(esc).join(", ")}.</p>
      <a href="#/pnl">See how the real ones did</a></div>`;
}

function pickRows(picks, stocks) {
  return picks
    .map(
      (p) => `<tr data-href="#/stock/${esc(p.ticker)}">
        <td class="n">${p.rank}</td>
        <td><a class="tk" href="#/stock/${esc(p.ticker)}">${esc(p.ticker)}</a><span class="nm">${esc(p.name)}</span>${p.event ? `<span class="flag">${esc(p.event)}</span>` : ""}</td>
        <td>${tag(p.kind)}</td>
        <td>${planBar(p)}</td>
        <td class="n">${chanceBar(p.monte_carlo)}</td>
        <td>${esc(p.reason)}${dcfLine(stocks[p.ticker])}</td>
      </tr>`,
    )
    .join("");
}

const change = (logValue) => (missing(logValue) ? null : Math.exp(logValue) - 1);
const RECENT_WEEKS = 26;

// A line through 0-to-1 values, stretched to its box. The dashed line marks the threshold.
function sparkArea(values, threshold, label) {
  const last = values.length - 1 || 1;
  const points = values.map((value, i) => `${((i / last) * 100).toFixed(2)},${((1 - value) * 30).toFixed(2)}`);
  const mark = ((1 - threshold) * 30).toFixed(2);
  return `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label="${esc(label)}">
      <path class="spark-area" d="M0,30 L${points.join(" L")} L100,30 Z"></path>
      <line class="spark-mark" x1="0" x2="100" y1="${mark}" y2="${mark}"></line>
      <path class="spark-line" d="M${points.join(" L")}"></path>
    </svg>`;
}

function marketPanel(regime, type) {
  if (!regime && !type) return "";
  const typeRow = type
    ? `<div class="mrow">
        <span class="mlabel">Market type${help("Market type")}</span>
        <div class="weeks">${type.history
          .slice(-RECENT_WEEKS)
          .map(([day, label]) => `<i class="mt-${esc(label.toLowerCase())}" title="Week of ${esc(day)}: ${esc(label)}"></i>`)
          .join("")}</div>
        <b><i class="swatch box mt-${esc(type.label.toLowerCase())}"></i>${esc(type.label)}</b>
      </div>`
    : "";
  const recent = regime ? regime.history.slice(-RECENT_WEEKS) : [];
  const regimeRow = regime
    ? `<div class="mrow" title="${recent.map(([day, , stress]) => `${day}: ${pct(stress, 0)}`).join("&#10;")}">
        <span class="mlabel">Stress${help("Stress probability")}</span>
        ${sparkArea(recent.map(([, , stress]) => stress), regime.threshold, `Stress probability over the last ${recent.length} weeks, now ${pct(regime.stress_prob, 0)}`)}
        <b>${pct(regime.stress_prob, 0)}, ${esc(regime.label.toLowerCase())}</b>
      </div>`
    : "";
  const since = type ? `${esc(type.label)} since ${esc(type.since)}. ` : "";
  return `<div class="market">${typeRow}${regimeRow}
      <p class="note">Last ${RECENT_WEEKS} weeks, oldest on the left. ${since}<a href="#/results">Full history</a></p>
    </div>`;
}

// The one sentence the Today screen answers, read before the table
function finding(today) {
  if (!today.data_date || !today.picks.length) return "";
  const counts = Object.keys(KINDS)
    .map((kind) => [kind, today.picks.filter((p) => p.kind === kind).length])
    .filter(([, count]) => count);
  const stocks = `${today.picks.length} ${today.picks.length === 1 ? "pick" : "picks"}`;
  const split =
    counts.length === 1
      ? `${stocks}, all ${KINDS[counts[0][0]].toLowerCase()}.`
      : `${stocks}: ${counts.map(([kind, count]) => `${count} ${KINDS[kind].toLowerCase()}`).join(", ")}.`;
  const missingKinds = Object.keys(KINDS).filter((kind) => !counts.some(([k]) => k === kind));
  const market = today.market_type ? today.market_type.label : today.regime && today.regime.label;
  const quiet =
    missingKinds.length && market
      ? ` No ${missingKinds.map((kind) => KINDS[kind].toLowerCase()).join(" or ")} setups while the market is in ${esc(market)}.`
      : "";
  return `<p class="finding">${split}${quiet}</p>`;
}

// ---- Information diffusion: a sector's busiest stocks move first, its quieter ones follow

const points1 = (value) => `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)} pts`;

// What the weekly price history says about followers that didn't move with their leaders, from the live test numbers
function sliceSentence(check, direction) {
  const slice = check && (direction > 0 ? check.up : check.down);
  if (!slice || missing(slice.excess)) return "";
  const t = slice.t_stat;
  const moved = direction > 0 ? "rose" : "fell";
  const base = `After a sector's leaders ${moved} ${pct(check.move, 0)} or more, followers that hadn't moved with them did ${points1(slice.excess)} against the average follower the next week (t = ${missing(t) ? DASH : t.toFixed(1)}).`;
  let meaning = "That could be luck.";
  if (!missing(t) && Math.abs(t) >= 2) {
    if (direction < 0) meaning = slice.excess < 0 ? "They tended to catch the fall, as slowly spreading news predicts." : "They tended to hold up rather than catch the fall.";
    else meaning = slice.excess > 0 ? "They tended to catch up, as slowly spreading news predicts." : "They tended to keep lagging, so there's no catch-up to count on.";
  }
  return `${base} ${meaning}`;
}

function diffusionVerdict(check) {
  if (!check || !check.up || missing(check.up.excess)) return "Not enough history to test this yet.";
  const small = [check.up, check.down].every((s) => missing(s.excess) || Math.abs(s.excess) < check.costs);
  const costs = small ? ` Both are smaller than the ${pct(check.costs)} cost of a round trip, so this is context before buying, not a trade.` : "";
  return `${sliceSentence(check, -1)} ${sliceSentence(check, 1)}${costs}`;
}

function catchUpRows(rows) {
  if (!rows.length) return `<p class="note">None this week.</p>`;
  return `<ul class="flowlist">${rows
    .map(
      (row) => `<li><a class="tk" href="#/stock/${esc(row.ticker)}">${esc(row.ticker)}</a><span class="nm">${esc(row.sector)}</span>
        <span class="flowmove">Leaders ${signedPct(row.leaders_ret)}, this stock ${signedPct(row.own_ret)}</span></li>`,
    )
    .join("")}</ul>`;
}

function catchUpPanel(flow) {
  if (!flow || (!flow.candidates.length && !flow.warnings.length && !flow.check)) return "";
  const move = flow.check ? pct(flow.check.move, 0) : "3%";
  return `<section class="panel catchup"><h2>Sector leaders and laggards${topicHelp("diffusion", "information diffusion")}</h2>
      <p class="note chartnote">Sectors whose busiest stocks moved ${move} or more over the last 5 trading days, and the quieter stocks that haven't moved with them yet.</p>
      <div class="flowgrid">
        <div><h3>Missed a fall: leaders fell, these haven't yet</h3>${catchUpRows(flow.warnings)}</div>
        <div><h3>Missed a rise: leaders rose, these didn't follow</h3>${catchUpRows(flow.candidates)}</div>
      </div>
      <p class="note">${diffusionVerdict(flow.check)}</p>
    </section>`;
}

function leadersPanel(stock, today) {
  const flow = stock.diffusion;
  const check = today && today.diffusion && today.diffusion.check;
  if (!flow) return "";
  const link = (t) => (t === stock.ticker ? esc(t) : `<a href="#/stock/${esc(t)}">${esc(t)}</a>`);
  const names = flow.leaders.map(link).join(", ");
  const role =
    flow.role === "leader"
      ? `${esc(stock.ticker)} is one of the ${esc(flow.sector)} sector's leaders${flow.leaders.length > 1 ? `, with ${flow.leaders.filter((t) => t !== stock.ticker).map(link).join(", ")}` : ""}. Its quieter peers have tended to follow its moves.`
      : `${esc(stock.ticker)} is a follower in the ${esc(flow.sector)} sector. Its leaders are ${names}.`;
  const missedFall = flow.status === "missed a fall";
  const status = flow.status
    ? `<p class="flowstatus"><span class="tag">${missedFall ? "Missed a fall" : "Missed a rise"}</span>
        Leaders ${signedPct(flow.leaders_ret)} over the last 5 trading days, ${esc(stock.ticker)} ${signedPct(flow.own_ret)}.
        ${sliceSentence(check, missedFall ? -1 : 1)}</p>`
    : flow.role === "follower" && !missing(flow.leaders_ret)
      ? `<p class="note">Last 5 trading days: leaders ${signedPct(flow.leaders_ret)}, ${esc(stock.ticker)} ${signedPct(flow.own_ret)}.</p>`
      : "";
  const key = (name, kind) => `<span class="key"><i class="swatch ${kind}"></i>${name}</span>`;
  return `<section class="panel full"><h2>Leaders and followers${help("Leaders and followers")}</h2>
      <p class="note chartnote">${role}</p>${status}
      <div class="legend">${key(esc(stock.ticker), "s-price")}${key(esc(flow.path.group_label), "s-ma50")}</div>
      <div class="mc-chart flow-chart"></div>
      <p class="note">Growth over the last ${flow.path.weeks.length} weeks. Leaders are the busiest quarter of the sector by traded value.</p>
    </section>`;
}

function drawFlowChart(holder, flow) {
  const { weeks, stock: own, group } = flow.path;
  const width = holder.clientWidth;
  const height = 200;
  const margin = { top: 10, right: 16, bottom: 26, left: 52 };
  const plotRight = width - margin.right;
  const plotBottom = height - margin.bottom;
  const values = [0, ...own, ...group];
  const pad = (Math.max(...values) - Math.min(...values)) * 0.08 || 0.01;
  const low = Math.min(...values) - pad;
  const high = Math.max(...values) + pad;
  const x = (i) => margin.left + (i / Math.max(weeks.length - 1, 1)) * (plotRight - margin.left);
  const y = (value) => margin.top + ((high - value) / (high - low)) * (plotBottom - margin.top);
  const grid = niceTicks(low, high, 4)
    .map((tick) => `<line class="grid${Math.abs(tick) < 1e-9 ? " base" : ""}" x1="${margin.left}" x2="${plotRight}" y1="${y(tick)}" y2="${y(tick)}"></line>
      <text class="axis" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${pct(tick, 0)}</text>`)
    .join("");
  const labels = weeks
    .map((week, i) => (i % 4 === 0 || i === weeks.length - 1 ? `<text class="axis" x="${x(i)}" y="${plotBottom + 18}" text-anchor="middle">${shortDate(week)}</text>` : ""))
    .join("");
  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="Growth of this stock against its ${esc(flow.path.group_label.toLowerCase())} over ${weeks.length} weeks">
      ${grid}<path class="ma50" d="${linePath(group, x, y)}"></path><path class="price-line" d="${linePath(own, x, y)}"></path>${labels}
    </svg>`;
}

function diffusionCheckPanel(flow) {
  if (!flow) return "";
  const check = flow.check;
  const row = (label, slice) =>
    !slice || missing(slice.excess)
      ? `<tr><td>${label}</td><td colspan="4">Not enough cases</td></tr>`
      : `<tr><td>${label}</td><td class="n">${slice.rows.toLocaleString("en-US")}</td><td class="n">${slice.weeks}</td>
          <td class="n">${points1(slice.excess)}</td><td class="n">${missing(slice.t_stat) ? DASH : slice.t_stat.toFixed(1)}</td></tr>`;
  const table = check
    ? `<table><thead><tr><th>After a sector's leaders moved ${pct(check.move, 0)} or more</th><th class="n">Cases</th><th class="n">Weeks</th>
        <th class="n">Next week vs average follower</th><th class="n">t-stat</th></tr></thead>
        <tbody>${row("Leaders fell, follower hadn't yet", check.down)}${row("Leaders rose, follower didn't follow", check.up)}</tbody></table>
        <p class="note pad">${diffusionVerdict(check)} Tested ${check.years[0]} to ${check.years[1]}. The comparison is with the same week's average follower, so a market-wide move doesn't count.</p>`
    : `<p class="note pad">Not enough history to test the lead-lag pattern yet.</p>`;
  const drift = flow.news;
  const driftText = !drift
    ? ""
    : drift.status === "collecting"
      ? `Collecting: ${drift.days} ${drift.days === 1 ? "day" : "days"} of saved news so far, with ${drift.events.positive} turns to positive and ${drift.events.negative} to negative.
          The test needs ${drift.needed} of each with ${drift.horizon} trading days after them, which takes a few months of daily runs.`
      : ["positive", "negative"]
          .map((name) => {
            const r = drift[name];
            const share = missing(r.share_after) ? "" : `, ${pct(r.share_after, 0)} of it after the news day`;
            return `When news turned ${name} (${r.events} times), the stock moved ${points1(r.day0)} against its sector that day and ${points1(r.after)} over the next ${drift.horizon} trading days${share}.`;
          })
          .join(" ");
  return `<section class="panel flat full"><h2>Information diffusion, tested${topicHelp("diffusion", "information diffusion")}</h2>${table}
      <h3 class="subhead">News drift${help("News drift")}</h3><p class="note pad">${driftText}</p>
    </section>`;
}

// Read before the table: buying several picks that move together is close to one large bet
function overlapWarning(overlap) {
  if (!overlap || !overlap.warnings.length) return "";
  return `<div class="overlapnote" role="note"><b>Before buying several picks</b>${help("Overlap between picks")}
      <ul>${overlap.warnings.map((warning) => `<li>${esc(warning)}</li>`).join("")}</ul>
      <a href="#overlap" data-jump="overlap">See how the picks overlap</a></div>`;
}

// Correlation deepens one hue up to HEAT_TOP; below 0 stays neutral, since it's rare and small between IDX stocks.
// Daily correlations between stocks seldom pass 0.8, so a 0-to-1 scale would leave most squares looking alike.
const HEAT_TOP = 0.8;

function heatCell(value, a, b) {
  if (a === b) return `<td class="self" title="${esc(a)}"></td>`;
  const label = missing(value) ? `${a} and ${b}: not enough shared days` : `${a} and ${b}: ${value.toFixed(2)}`;
  const strength = missing(value) ? 0 : Math.max(0, Math.min(1, value / HEAT_TOP));
  return `<td title="${esc(label)}" style="--heat:${(strength * 100).toFixed(0)}%"></td>`;
}

function overlapPanel(overlap) {
  if (!overlap) return "";
  const { tickers, matrix } = overlap;
  const head = tickers.map((t) => `<th scope="col"><span>${esc(t)}</span></th>`).join("");
  const rows = tickers
    .map((a, i) => `<tr><th scope="row">${esc(a)}</th>${tickers.map((b, j) => heatCell(matrix[i][j], a, b)).join("")}</tr>`)
    .join("");
  const most = Math.max(...overlap.sectors.map((row) => row.count));
  const sectors = overlap.sectors
    .map(
      (row) => `<div class="bar" title="${esc(row.tickers.join(", "))}"><span>${esc(row.sector)}</span>
        <div class="track"><div class="fill" style="width:${((row.count / most) * 100).toFixed(0)}%"></div></div><span>${row.count}</span></div>`,
    )
    .join("");
  const pairs = overlap.close_pairs.length
    ? `<p class="note">Closest pairs: ${overlap.close_pairs.map((p) => `${esc(p.a)} and ${esc(p.b)} (${p.corr.toFixed(2)})`).join(", ")}.</p>`
    : "";
  const left = overlap.unmeasured.length ? ` ${overlap.unmeasured.map(esc).join(", ")} ${overlap.unmeasured.length === 1 ? "has" : "have"} too little history to measure.` : "";
  return `<section class="panel overlap" id="overlap"><h2>How much the picks overlap${help("Overlap between picks")}</h2>
      <div class="metrics">
        ${metric("Independent bets", `${overlap.effective_bets.toFixed(1)} <small>of ${tickers.length}</small>`, "Independent bets", true)}
        ${metric("Average correlation", overlap.avg_corr.toFixed(2), "Overlap between picks")}
      </div>
      <div class="overlapgrid">
        <div><h3>Daily correlation, last ${overlap.window_days} trading days</h3>
          <div class="heatwrap"><table class="heat" aria-label="Correlation between each pair of picks. Hover a square for its value.">
            <thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
          <div class="heatscale"><span>0, unrelated</span><i></i><span>${HEAT_TOP} or more, move together</span></div>
        </div>
        <div><h3>Picks by sector</h3>${sectors}${pairs}</div>
      </div>
      <p class="note">Stocks that move together sit next to each other, so a block of deep colour is a group to treat as one bet. Hover a square for its value.${left}</p>
    </section>`;
}

function renderToday(today) {
  const picks = today.picks.filter((p) => filter === "all" || p.kind === filter);
  const buttons = [["all", "All"], ...Object.entries(KINDS)]
    .map(([key, label]) => `<button type="button" data-filter="${key}" aria-pressed="${key === filter}">${label}</button>`)
    .join("");
  const noData = today.refreshing
    ? "Fetching market data for the first time. This takes a few minutes."
    : "No data yet. Press Refresh to fetch it.";
  const quiet = today.picks.length ? "No picks of this type today." : "No stock qualifies today. A quiet day is a valid result.";
  const body = picks.length
    ? `<div class="tablewrap picks"><table>
        <thead><tr><th class="n">#</th><th>Stock</th><th>Play</th><th>Stop, buy zone, target</th>
        <th class="n">Chance of target${help(ENDINGS, "chance of target")}</th><th>Why today</th></tr></thead>
        <tbody>${pickRows(picks, today.stocks)}</tbody></table></div>`
    : `<div class="empty">${today.data_date ? quiet : noData}</div>`;

  app.innerHTML = `<h1>Today's picks</h1>
    <p class="sub">Ranked by reward to risk after costs${help("Ranking", "ranking")}. Click a row for the full playbook.</p>
    ${finding(today)}
    ${marketPanel(today.regime, today.market_type)}
    ${losingRuleNote(today)}
    ${overlapWarning(today.concentration)}
    <div class="filters">${buttons}</div>${body}
    ${catchUpPanel(today.diffusion)}
    ${overlapPanel(today.concentration)}`;

  app.querySelectorAll("[data-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      filter = button.dataset.filter;
      renderToday(today);
    });
  });
  app.querySelectorAll("tr[data-href]").forEach((row) => {
    row.addEventListener("click", () => {
      location.hash = row.dataset.href;
    });
  });
  // The app routes on the hash, so this link scrolls instead of navigating
  app.querySelector("[data-jump]")?.addEventListener("click", (event) => {
    event.preventDefault();
    document.getElementById(event.currentTarget.dataset.jump)?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function timeLimit(play) {
  if (play.kind === "long") return "Review after each annual report, and leave after 12 months at most";
  if (play.kind === "short") return "Walk away after 2 weeks";
  return `Walk away after ${play.days} trading days`;
}

function accuracyNote(kind, backtest) {
  const check = backtest && backtest.calibration && backtest.calibration[kind];
  if (kind === "pair" || !check || !check.samples) {
    return "These odds haven't been checked against past data.";
  }
  const scope = kind === "long" ? "the same price levels, without the factor score" : "past signals";
  return `Accuracy check on ${scope}: ${pct(check.mean_predicted, 0)} predicted, ${pct(check.mean_actual, 0)} happened, across ${check.samples.toLocaleString("en-US")} cases.`;
}

function oddsBlock(play, backtest) {
  const mc = play.monte_carlo;
  if (!mc) return "";
  const width = (value) => (value * 100).toFixed(1);
  return `<div class="odds">
    <h3>Monte Carlo odds${topicHelp("montecarlo", "Monte Carlo")}</h3>
    <div class="oddsbar" role="img" aria-label="Target ${pct(mc.target_prob, 0)}, neither ${pct(mc.neither_prob, 0)}, stop ${pct(mc.stop_prob, 0)}">
      <span class="o-target" style="width:${width(mc.target_prob)}%"></span>
      <span class="o-neither" style="width:${width(mc.neither_prob)}%"></span>
      <span class="o-stop" style="width:${width(mc.stop_prob)}%"></span>
    </div>
    <div class="metrics">
      ${metric("Hits target", pct(mc.target_prob, 0), ENDINGS, true)}
      ${metric("Hits stop", pct(mc.stop_prob, 0), ENDINGS)}
      ${metric("Neither in time", pct(mc.neither_prob, 0), ENDINGS)}
      ${metric("Average outcome", signedPct(mc.expected_return), "Average outcome and range")}
    </div>
    <p class="note">Most paths end between ${signedPct(mc.return_p10)} and ${signedPct(mc.return_p90)} after costs.
      Based on ${mc.paths.toLocaleString("en-US")} simulated paths over ${mc.days} trading days of this stock's past volatility, with its past trend removed.
      It shows how far the stock tends to move, not whether the signal works.</p>
    <p class="note">${accuracyNote(play.kind, backtest)}</p>
  </div>`;
}

function playBlock(play, backtest) {
  const pairNote =
    play.kind === "pair"
      ? `<p class="note">Only the cheap stock is bought, so this trade still carries market risk.</p>`
      : "";
  return `<div class="play">
    ${tag(play.kind)}${help(PLAY_HELP[play.kind])} <span class="note">${esc(play.reason)}</span>
    <ol class="steps">
      <li>Buy between ${price(play.entry_low)} and ${price(play.entry_high)}</li>
      <li>Take profit at ${price(play.target)} (${signedPct(play.upside)} after costs)</li>
      <li>Exit below ${price(play.stop)} (${signedPct(-play.downside)} after costs)</li>
      <li>${timeLimit(play)}</li>
    </ol>${pairNote}${oddsBlock(play, backtest)}</div>`;
}

function chartSection(play, index) {
  const mc = play.monte_carlo;
  if (!mc || !mc.chart) return "";
  const entry = (name, kind) => `<span class="key"><i class="swatch ${kind}"></i>${name}</span>`;
  return `<section class="panel full">
    <h2>${esc(KINDS[play.kind])}: simulated paths${help("The chart", "the chart")}</h2>
    <p class="note chartnote">${mc.chart.paths.length} of ${mc.paths.toLocaleString("en-US")} paths shown. Each line stops when the trade ends.
      The shaded band covers the middle 80% of all paths. For illustration only.</p>
    <div class="legend">
      ${entry("Reached target", "s-target")}${entry("Reached stop or ran out of time", "s-time")}
      ${entry("Middle 80%", "s-band")}${entry("Median", "s-median")}
    </div>
    <div class="mc-chart" data-index="${index}"></div>
  </section>`;
}

function niceTicks(low, high, count = 5) {
  const rough = (high - low) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough);
  const ticks = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick);
  return ticks;
}

function drawChart(holder, play) {
  const { chart } = play.monte_carlo;
  const width = holder.clientWidth;
  const height = 300;
  const margin = { top: 12, right: 104, bottom: 34, left: 58 };
  const plotRight = width - margin.right;
  const plotBottom = height - margin.bottom;
  const lastDay = chart.days[chart.days.length - 1];
  const entry = play.entry_high;
  const values = [play.stop, play.target, entry, ...chart.p10, ...chart.p90];
  const pad = (Math.max(...values) - Math.min(...values)) * 0.06;
  const low = Math.min(...values) - pad;
  const high = Math.max(...values) + pad;
  const x = (day) => margin.left + (day / lastDay) * (plotRight - margin.left);
  const y = (value) => margin.top + ((high - value) / (high - low)) * (plotBottom - margin.top);
  const line = (points) => points.map(([day, value], i) => `${i ? "L" : "M"}${x(day).toFixed(1)} ${y(value).toFixed(1)}`).join("");

  const upper = chart.days.map((day, i) => [day, chart.p90[i]]);
  const lower = chart.days.map((day, i) => [day, chart.p10[i]]).reverse();
  const grid = niceTicks(low, high)
    .map((tick) => `<line class="grid" x1="${margin.left}" x2="${plotRight}" y1="${y(tick)}" y2="${y(tick)}"></line>
      <text class="axis" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${price(tick)}</text>`)
    .join("");
  const days = niceTicks(0, lastDay, 4)
    .map((tick) => `<text class="axis" x="${x(tick)}" y="${plotBottom + 18}" text-anchor="middle">${tick}</text>`)
    .join("");
  const level = (name, value, kind) => `<line class="level ${kind}" x1="${margin.left}" x2="${plotRight}" y1="${y(value)}" y2="${y(value)}"></line>
    <text class="levelname" x="${plotRight + 8}" y="${y(value) + 4}">${name} ${price(value)}</text>`;
  const paths = chart.paths.map((path) => `<path class="path p-${path.outcome}" d="${line(path.points)}"></path>`).join("");
  const label = `Simulated price paths from ${price(entry)}, with a target of ${price(play.target)} and a stop of ${price(play.stop)}.`;

  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="${label}">
      ${grid}
      <path class="band" d="${line(upper)}${line(lower).replace("M", "L")}Z"></path>
      ${paths}
      <path class="median" d="${line(chart.days.map((day, i) => [day, chart.p50[i]]))}"></path>
      ${level("Target", play.target, "l-target")}${level("Entry", entry, "l-entry")}${level("Stop", play.stop, "l-stop")}
      ${days}
      <text class="axis" x="${(margin.left + plotRight) / 2}" y="${height - 2}" text-anchor="middle">Trading days after entry</text>
      <line class="cross" y1="${margin.top}" y2="${plotBottom}" visibility="hidden"></line>
      <rect class="hit" x="${margin.left}" y="${margin.top}" width="${Math.max(plotRight - margin.left, 0)}" height="${plotBottom - margin.top}"></rect>
    </svg><div class="tip" hidden></div>`;

  const cross = holder.querySelector(".cross");
  const tip = holder.querySelector(".tip");
  const hit = holder.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => {
    const box = holder.getBoundingClientRect();
    const day = ((event.clientX - box.left - margin.left) / (plotRight - margin.left)) * lastDay;
    const nearest = chart.days.reduce((best, value, i) => (Math.abs(value - day) < Math.abs(chart.days[best] - day) ? i : best), 0);
    const left = x(chart.days[nearest]);
    cross.setAttribute("x1", left);
    cross.setAttribute("x2", left);
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>Day ${chart.days[nearest]}</b><br>Median ${price(chart.p50[nearest])}<br>
      Middle 80%: ${price(chart.p10[nearest])} to ${price(chart.p90[nearest])}`;
    tip.style.left = `${Math.min(left + 10, Math.max(width - 180, 0))}px`;
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });
}

function drawRegimeChart(holder, regime) {
  const points = regime.history;
  const width = holder.clientWidth;
  const height = 260;
  const margin = { top: 12, right: 16, bottom: 28, left: 58 };
  const plotRight = width - margin.right;
  const plotBottom = height - margin.bottom;
  const closes = points.map((point) => point[1]);
  const pad = (Math.max(...closes) - Math.min(...closes)) * 0.06;
  const low = Math.min(...closes) - pad;
  const high = Math.max(...closes) + pad;
  const x = (i) => margin.left + (i / (points.length - 1)) * (plotRight - margin.left);
  const y = (value) => margin.top + ((high - value) / (high - low)) * (plotBottom - margin.top);

  const bands = points
    .map((point, i) => {
      if (point[2] <= regime.threshold) return "";
      const left = x(Math.max(i - 0.5, 0));
      const right = x(Math.min(i + 0.5, points.length - 1));
      return `<rect class="stress" x="${left}" y="${margin.top}" width="${right - left}" height="${plotBottom - margin.top}"></rect>`;
    })
    .join("");
  const grid = niceTicks(low, high, 4)
    .map((tick) => `<line class="grid" x1="${margin.left}" x2="${plotRight}" y1="${y(tick)}" y2="${y(tick)}"></line>
      <text class="axis" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${price(tick)}</text>`)
    .join("");
  const yearStep = width < 520 ? 2 : 1;
  const firstOfYear = points.flatMap((point, i) =>
    i && point[0].slice(0, 4) !== points[i - 1][0].slice(0, 4) ? [i] : [],
  );
  const years = firstOfYear
    .filter((_, i) => i % yearStep === 0)
    .map((i) => `<text class="axis" x="${x(i)}" y="${plotBottom + 18}" text-anchor="middle">${points[i][0].slice(0, 4)}</text>`)
    .join("");
  const line = points.map((point, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(point[1]).toFixed(1)}`).join("");

  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="IHSG index over time with stressed periods shaded">
      ${bands}${grid}<path class="ihsg" d="${line}"></path>${years}
      <line class="cross" y1="${margin.top}" y2="${plotBottom}" visibility="hidden"></line>
      <rect class="hit" x="${margin.left}" y="${margin.top}" width="${Math.max(plotRight - margin.left, 0)}" height="${plotBottom - margin.top}"></rect>
    </svg><div class="tip" hidden></div>`;

  const cross = holder.querySelector(".cross");
  const tip = holder.querySelector(".tip");
  const hit = holder.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => {
    const box = holder.getBoundingClientRect();
    const share = (event.clientX - box.left - margin.left) / (plotRight - margin.left);
    const nearest = Math.max(0, Math.min(points.length - 1, Math.round(share * (points.length - 1))));
    const left = x(nearest);
    cross.setAttribute("x1", left);
    cross.setAttribute("x2", left);
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${points[nearest][0]}</b><br>IHSG ${price(points[nearest][1])}<br>Stress ${pct(points[nearest][2], 0)}`;
    tip.style.left = `${Math.min(left + 10, Math.max(width - 130, 0))}px`;
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });
}

function drawTypeStrip(holder, type) {
  const weeks = type.history;
  const width = holder.clientWidth;
  const height = 70;
  const stripHeight = 36;
  const cell = width / weeks.length;
  const cells = weeks
    .map(([, label], i) => `<rect class="mt-${label.toLowerCase()}" x="${(i * cell).toFixed(2)}" y="0" width="${(cell + 0.5).toFixed(2)}" height="${stripHeight}"></rect>`)
    .join("");
  const yearStep = width < 520 ? 2 : 1;
  const starts = weeks.flatMap(([day], i) => (i && day.slice(0, 4) !== weeks[i - 1][0].slice(0, 4) ? [i] : []));
  const years = starts
    .filter((_, i) => i % yearStep === 0)
    .map((i) => `<text class="axis" x="${i * cell}" y="${stripHeight + 18}" text-anchor="middle">${weeks[i][0].slice(0, 4)}</text>`)
    .join("");
  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="Market type for each week. The table below lists them.">
      ${cells}${years}
      <line class="cross" y1="0" y2="${stripHeight}" visibility="hidden"></line>
      <rect class="hit" x="0" y="0" width="${width}" height="${stripHeight}"></rect>
    </svg><div class="tip" hidden></div>`;

  const cross = holder.querySelector(".cross");
  const tip = holder.querySelector(".tip");
  const hit = holder.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => {
    const box = holder.getBoundingClientRect();
    const nearest = Math.max(0, Math.min(weeks.length - 1, Math.floor((event.clientX - box.left) / cell)));
    const left = (nearest + 0.5) * cell;
    cross.setAttribute("x1", left);
    cross.setAttribute("x2", left);
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${weeks[nearest][0]}</b><br>${esc(weeks[nearest][1])}`;
    tip.style.left = `${Math.min(left + 10, Math.max(width - 110, 0))}px`;
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });
}

function drawCharts() {
  app.querySelectorAll(".mc-chart[data-index]").forEach((holder) => drawChart(holder, chartPlays[holder.dataset.index]));
  const holder = app.querySelector(".regime-chart");
  if (holder && regimeData) drawRegimeChart(holder, regimeData);
  const strip = app.querySelector(".type-chart");
  if (strip && marketTypeData) drawTypeStrip(strip, marketTypeData);
  const equity = app.querySelector(".equity-chart");
  if (equity && equityData) drawEquityChart(equity, equityData);
  const prices = app.querySelector(".price-chart");
  if (prices && priceStock) drawPriceChart(prices, priceStock);
  const flow = app.querySelector(".flow-chart");
  if (flow && priceStock && priceStock.diffusion) drawFlowChart(flow, priceStock.diffusion);
}

// Grey label above its figure; the answer figure is drawn larger than its siblings
function metric(label, value, helpKey, answer = false) {
  return `<div class="metric${answer ? " answer" : ""}"><span>${label}${helpKey ? help(helpKey, label) : ""}</span><b>${value}</b></div>`;
}

function bar(label, value) {
  const width = missing(value) ? 0 : value;
  return `<div class="bar"><span>${label}${help(label)}</span><div class="track"><div class="fill" style="width:${width}%"></div></div>
    <span>${missing(value) ? DASH : Math.round(value)}</span></div>`;
}

function performance(kinds, backtest) {
  if (!backtest) return `<p class="note">No backtest yet.</p>`;
  const lines = [...new Set(kinds)].map((kind) => {
    if (kind === "long") {
      return `<p class="note">Long term: not backtested. Free data has too little financial history to test value and quality.</p>`;
    }
    const result = backtest[kind];
    return `<p class="note">${KINDS[kind]}: ${result.trades} past trades, ${pct(result.win_rate, 0)} winners,
      ${signedPct(result.avg_return)} average after costs.${kind === "short" ? ` ${anyDayWords(result)}` : ""}</p>`;
  });
  return lines.join("");
}

const GAP_LIMIT = 4;

// The gap over recent days, clipped to ±4σ, with the entry level dashed on both sides
function gapSpark(history) {
  if (!history || history.length < 2) return DASH;
  const entry = Math.abs(settings ? settings.z_active : 2);
  const y = (gap) => (((GAP_LIMIT - Math.max(-GAP_LIMIT, Math.min(GAP_LIMIT, gap))) / (2 * GAP_LIMIT)) * 30).toFixed(2);
  const last = history.length - 1;
  const points = history.map((gap, i) => `${((i / last) * 100).toFixed(2)},${y(gap)}`).join(" L");
  const label = `Gap over the last ${history.length} trading days, from ${history[0].toFixed(1)}σ to ${history[last].toFixed(1)}σ`;
  return `<svg class="spark gap" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label="${label}">
      <title>${label}</title>
      <line class="spark-zero" x1="0" x2="100" y1="15" y2="15"></line>
      <line class="spark-mark" x1="0" x2="100" y1="${y(entry)}" y2="${y(entry)}"></line>
      <line class="spark-mark" x1="0" x2="100" y1="${y(-entry)}" y2="${y(-entry)}"></line>
      <path class="spark-line" d="M${points}"></path>
    </svg>`;
}

function pairRows(pairs) {
  return pairs
    .map(
      (p) => `<tr>
        <td><a class="tk" href="#/stock/${esc(p.with)}">${esc(p.with)}</a></td>
        <td class="sparkcell">${gapSpark(p.gap_history)}</td>
        <td class="n">${p.gap.toFixed(1)}σ ${p.gap < 0 ? "cheap" : "rich"}</td>
        <td class="n">~${Math.round(p.half_life)} days</td>
        <td>${esc(p.status)}</td>
      </tr>`,
    )
    .join("");
}

const longDate = (iso) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : DASH;
const splitRatio = (ratio) => (ratio >= 1 ? `${+ratio.toFixed(2)}-for-1 split` : `1-for-${+(1 / ratio).toFixed(2)} reverse split`);

function eventsPanel(stock) {
  const found = stock.events;
  const width = " full";
  const heading = `<h2>Earnings and dividends${help("Earnings and dividends")}</h2>`;
  if (!found) return `<section class="panel${width}">${heading}<p class="note">Yahoo has no report or dividend dates for this stock.</p></section>`;
  const earnings = found.earnings;
  const dividend = found.dividend;
  const nextReport = earnings && earnings.next
    ? tile("Next earnings report", `${earnings.estimated ? "About " : ""}${longDate(earnings.next)}`,
        earnings.estimated ? "Estimated from last year's date" : `Announced, in ${earnings.days} days`)
    : tile("Next earnings report", "Not known", "Yahoo has no date yet");
  const lastReport = tile("Last report", earnings && earnings.last ? longDate(earnings.last) : DASH, "The latest one Yahoo has on record");
  const lastDividend = dividend
    ? tile("Last dividend", rupiah(dividend.last.amount), `Ex-date ${longDate(dividend.last.date)}`)
    : tile("Last dividend", "None", "No dividend on record");
  const months = dividend ? dividend.usual_months : [];
  const habit = months.length
    ? tile(months.length === 1 ? "Usual dividend month" : "Usual dividend months", months.join(" and "), `Each of the last 3 years`)
    : tile("Usual dividend month", "No pattern", dividend ? `Paid in ${dividend.years_paid} of the last 5 years` : "No dividend on record");
  const income = tile("Dividend yield", dividend ? pct(dividend.yield_12m) : DASH, "Paid over the last 12 months");
  const splits = found.splits.length
    ? tile("Recent split", splitRatio(found.splits[found.splits.length - 1].ratio), longDate(found.splits[found.splits.length - 1].date))
    : tile("Recent split", "None", "In the last 3 years");
  const warning = found.soon
    ? `<p class="eventwarn">${esc(found.soon)}. Results can move the price sharply either way, so think about whether to buy before or after them.</p>`
    : "";
  return `<section class="panel${width}">${heading}${warning}
      <div class="eventgrid">${nextReport}${lastReport}${lastDividend}${habit}${income}${splits}</div>
      <p class="note">Buying before the ex-date earns the dividend, but the price usually drops by about the dividend that morning.</p>
    </section>`;
}

const safeLink = (url) => (/^https?:\/\//.test(url || "") ? url : null);
const TONES = { 1: ["up", "Positive"], 0: ["flat", "Neutral"], "-1": ["down", "Negative"] };

function newsPanel(stock) {
  const found = stock.news;
  const days = (settings && settings.news_days) || 7;
  const heading = `<h2>News, last ${days} days${help("News tone")}</h2>`;
  if (!found) return `<section class="panel full">${heading}<p class="note">No headlines naming ${esc(stock.ticker)} in the last ${days} days.</p></section>`;
  const word = newsWord(found);
  const share = (count) => `${((count / found.count) * 100).toFixed(1)}%`;
  const items = found.items
    .map((item) => {
      const [kind, label] = TONES[item.tone];
      const link = safeLink(item.link);
      const title = link ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>` : esc(item.title);
      const when = new Date(item.published).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      return `<li><i class="dot ${kind}" title="${label} tone" aria-label="${label} tone"></i><span>${title}<small>${esc(item.source || "")} · ${when}</small></span></li>`;
    })
    .join("");
  return `<section class="panel full">${heading}
      <div class="newshead"><b class="toneword">${word.html}</b>
        <span>${found.positive} positive, ${found.neutral} neutral, ${found.negative} negative, from ${found.count} ${found.count === 1 ? "headline" : "headlines"}</span></div>
      <div class="oddsbar" role="img" aria-label="${found.positive} positive, ${found.neutral} neutral, ${found.negative} negative headlines">
        <span class="o-target" style="width:${share(found.positive)}"></span><span class="o-neither" style="width:${share(found.neutral)}"></span><span class="o-stop" style="width:${share(found.negative)}"></span>
      </div>
      <ul class="headlines">${items}</ul>
      <p class="note">${found.count > found.items.length ? `The newest ${found.items.length} of ${found.count} are listed. ` : ""}The tone counts rising and falling words in each headline, so it misreads some. Read the article before acting on it.</p>
    </section>`;
}

// Label above, figure below, and one short line of context: the five answers a buyer looks for first
function tile(label, value, sub, helpKey) {
  return `<div class="tile"><span>${label}${helpKey ? help(helpKey, label) : ""}</span><b>${value}</b><small>${sub}</small></div>`;
}

function summaryTiles(stock) {
  const play = stock.plays[0];
  const mc = play && play.monte_carlo;
  const insights = stock.insights || {};
  const odds = insights.long_odds;
  const similar = insights.similar;
  const untested = odds && odds.check && !odds.check.edge ? ", no tested edge" : "";
  return `<div class="tiles">
      ${tile("Today's play", play ? KINDS[play.kind] : "None", play ? `Buy ${price(play.entry_low)} to ${price(play.entry_high)}` : "No setup qualifies today", play ? PLAY_HELP[play.kind] : null)}
      ${tile("Combined score", missing(stock.scores.composite) ? DASH : Math.round(stock.scores.composite), "out of 100", "Combined score")}
      ${tile("Monte Carlo chance", mc ? pct(mc.target_prob, 0) : DASH, mc ? "of reaching the target" : "No play to simulate", ENDINGS)}
      ${tile("ML odds, long term", odds ? pct(odds.prob, 0) : DASH, odds ? `Usual ${pct(odds.base_rate, 0)}${untested}` : "Not enough history", "ML odds")}
      ${tile("After similar setups", similar ? signedPct(similar.median_3m) : DASH, similar ? `Median over 3 months, ${pct(similar.up_3m, 0)} rose` : "Not enough history", "Similar past setups")}
    </div>`;
}

const RETURN_FEATURES = new Set(["ret_1m", "ret_3m", "mom_12_1", "from_high", "vs_ma200", "ihsg_3m"]);

function featureValue(driver) {
  if (RETURN_FEATURES.has(driver.feature)) return signedPct(driver.value);
  if (driver.feature === "activity") return `${Math.exp(driver.value).toFixed(1)}x its 6-month average`;
  return `${pct(driver.value, 0)} a year`;
}

function percentileWords(share) {
  if (missing(share)) return "";
  return share >= 0.5 ? `, higher than ${pct(share, 0)} of past setups` : `, lower than ${pct(1 - share, 0)} of past setups`;
}

const points = (value) => `${value > 0 ? "+" : ""}${Math.round(value * 100)} pts`;

// Each measure's push on the odds, drawn out from a centre line: right raised them, left lowered them
function driverRows(drivers) {
  const widest = Math.max(0.05, ...drivers.map((d) => Math.abs(d.effect)));
  return drivers
    .map(
      (d) => `<div class="driver">
        <span>${esc(d.label)}<small>${featureValue(d)}${percentileWords(d.percentile)}</small></span>
        <div class="diverge" role="img" aria-label="${esc(d.label)} moved the odds ${points(d.effect)}">
          <i class="${d.effect >= 0 ? "raise" : "lower"}" style="width:${((Math.abs(d.effect) / widest) * 50).toFixed(1)}%"></i>
        </div>
        <b>${points(d.effect)}</b>
      </div>`,
    )
    .join("");
}

function oddsCard(title, odds) {
  if (!odds) return "";
  const check = odds.check || {};
  const auc = missing(check.auc) ? DASH : check.auc.toFixed(2);
  const verdict = check.edge
    ? `On years it hadn't seen, its most hopeful fifth of setups worked ${pct(check.top_rate, 0)} of the time and its least hopeful fifth ${pct(check.bottom_rate, 0)} (AUC ${auc}).`
    : `It showed no edge on years it hadn't seen (AUC ${auc}), so treat this as no information.`;
  const width = (value) => `${(value * 100).toFixed(1)}%`;
  return `<div class="mlcard${check.edge ? "" : " weak"}">
      <h3>${title}${help("ML odds")}</h3>
      <div class="compare">
        <span>This setup</span><div class="track"><div class="fill" style="width:${width(odds.prob)}"></div></div><b>${pct(odds.prob, 0)}</b>
        <span>Usual</span><div class="track"><div class="fill base" style="width:${width(odds.base_rate)}"></div></div><b>${pct(odds.base_rate, 0)}</b>
      </div>
      <h4>What moved the odds${help("What moved the odds")}</h4>
      ${driverRows(odds.drivers)}
      <p class="note">${verdict} Learned from ${odds.samples.toLocaleString("en-US")} past setups.</p>
    </div>`;
}

function similarCard(similar) {
  if (!similar) return "";
  const check = similar.check || {};
  const ic = missing(check.rank_ic) ? DASH : check.rank_ic.toFixed(2);
  const verdict = check.edge
    ? `In testing they sorted stocks by their next 3 months with a rank IC of ${ic}.`
    : `In testing they didn't sort stocks into winners and losers (rank IC ${ic}), so read this as history, not a forecast.`;
  const cell = (median, up) => (missing(median) ? DASH : `${signedPct(median)}<small>${pct(up, 0)} rose</small>`);
  const base = similar.baseline;
  const examples = similar.examples
    .map((e) => `<tr><td><a class="tk" href="#/stock/${esc(e.ticker)}">${esc(e.ticker)}</a></td><td>${esc(e.date)}</td>
      <td class="n">${signedPct(e.ret_3m)}</td><td class="n">${signedPct(e.ret_12m)}</td></tr>`)
    .join("");
  return `<div class="mlcard${check.edge ? "" : " weak"}">
      <h3>${similar.count} similar past setups${help("Similar past setups")}</h3>
      <table class="mini"><thead><tr><th></th><th class="n">3 months later</th><th class="n">12 months later</th></tr></thead><tbody>
        <tr><td>Similar setups</td><td class="n">${cell(similar.median_3m, similar.up_3m)}</td><td class="n">${cell(similar.median_12m, similar.up_12m)}</td></tr>
        <tr><td>All setups</td><td class="n">${cell(base.median_3m, base.up_3m)}</td><td class="n">${cell(base.median_12m, base.up_12m)}</td></tr>
      </tbody></table>
      <h4>Closest matches</h4>
      <table class="mini"><thead><tr><th>Stock</th><th>From</th><th class="n">3 months</th><th class="n">12 months</th></tr></thead><tbody>${examples}</tbody></table>
      <p class="note">Medians of the price change, with dividends, before costs. ${verdict}</p>
    </div>`;
}

function modelsPanel(stock) {
  const insights = stock.insights || {};
  const heading = `<h2>What the models see${topicHelp("ml", "machine learning")}</h2>`;
  if (!insights.long_odds && !insights.similar) {
    return `<section class="panel full">${heading}<p class="note">Not enough price history for the models yet.</p></section>`;
  }
  const levels = settings ? `+${pct(settings.long_target_cap, 0)} before -${pct(settings.long_stop, 0)}` : "Target before stop";
  return `<section class="panel full">${heading}
      <p class="note chartnote">Trained on about ten years of every stock's prices. For information only: they don't change the picks.</p>
      <div class="mlgrid">
        ${oddsCard(`ML odds: ${levels} within 12 months`, insights.long_odds)}
        ${oddsCard("ML odds: this short-term breakout", insights.short_odds)}
        ${similarCard(insights.similar)}
      </div>
    </section>`;
}

// Revenue and net income per year as paired columns; a loss hangs below the zero line
function yearlyChart(stock) {
  const years = (stock.years || []).filter((y) => !missing(y.revenue) || !missing(y.net_income));
  if (!years.length) return "";
  const values = years.flatMap((y) => [y.revenue, y.net_income]).filter((v) => !missing(v));
  const top = Math.max(0, ...values);
  const span = top - Math.min(0, ...values) || 1;
  const zero = (top / span) * 100;
  const place = (value) => {
    if (missing(value)) return "display:none";
    const height = (Math.abs(value) / span) * 100;
    return `top:${(value >= 0 ? zero - height : zero).toFixed(1)}%;height:${height.toFixed(1)}%`;
  };
  const columns = years
    .map(
      (y) => `<div class="ycol" title="${esc(y.year)}: revenue ${money(y.revenue)}, net income ${money(y.net_income)}, ROE ${pct(y.roe, 0)}">
        <div class="ybars"><i class="yrev" style="${place(y.revenue)}"></i><i class="yinc${y.net_income < 0 ? " loss" : ""}" style="${place(y.net_income)}"></i></div>
        <span>${esc(y.year)}</span>
      </div>`,
    )
    .join("");
  const key = (name, kind) => `<span class="key"><i class="swatch box ${kind}"></i>${name}</span>`;
  return `<section class="panel yearly"><h2>Revenue and net income${help("Yearly history", "yearly history")}</h2>
      <div class="legend">${key("Revenue", "yrev")}${key("Net income", "yinc")}</div>
      <div class="ychart" role="img" aria-label="Revenue and net income for ${years.length} years. Hover a year for its figures.">
        <div class="yzero" style="top:${zero.toFixed(1)}%"></div>${columns}
      </div>
      <details class="more"><summary>Yearly figures</summary>${yearlyHistory(stock)}</details>
    </section>`;
}

function starButton(ticker, withWord = false) {
  const on = watchedStocks().includes(ticker);
  const word = on ? "Watching" : "Watch";
  return `<button type="button" class="star${withWord ? " worded" : ""}" data-watch="${esc(ticker)}" aria-pressed="${on}"
      aria-label="${on ? "Stop watching" : "Watch"} ${esc(ticker)}">${on ? "★" : "☆"}${withWord ? ` ${word}` : ""}</button>`;
}

// Redraws only the button, so pressing a star doesn't move the page
function bindStars(root, after = () => {}) {
  root.querySelectorAll("[data-watch]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation(); // In a table, the row behind it opens the stock
      toggleWatched(button.dataset.watch);
      const holder = document.createElement("div");
      holder.innerHTML = starButton(button.dataset.watch, button.classList.contains("worded"));
      const next = holder.firstElementChild;
      button.replaceWith(next);
      bindStars(next.parentElement, after);
      next.focus();
      after();
    });
  });
}

const CHECK_WORDS = { good: ["up", "Good"], careful: ["down", "Careful"], neutral: ["flat", "Neutral"] };

function checklistPanel(stock) {
  const items = stock.checklist || [];
  if (!items.length) return "";
  const count = (status) => items.filter((item) => item.status === status).length;
  const rows = items
    .map((item) => {
      const [dot, word] = CHECK_WORDS[item.status];
      return `<li><span class="checklabel">${esc(item.label)}</span><span>${esc(item.text)}</span>
        <span class="toneword"><i class="dot ${dot}" aria-hidden="true"></i>${word}</span></li>`;
    })
    .join("");
  return `<section class="panel full"><h2>Before you buy${help("Checklist")}</h2>
      <p class="note chartnote">${count("careful")} to be careful about, ${count("good")} good, ${count("neutral")} neutral.</p>
      <ul class="checklist">${rows}</ul>
      <p class="note">This gathers what the page already knows. The items don't weigh the same, so don't add them up into a yes or no.</p>
    </section>`;
}

function renderStock(stock, today) {
  const v = stock.valuation;
  const plays = stock.plays.length
    ? stock.plays.map((play) => playBlock(play, today.backtest)).join("")
    : `<p class="note">No play for this stock today.</p>`;
  const dated = v.as_of
    ? `Financials from ${esc(v.as_of)}${v.stale ? ", which is out of date" : ""}.`
    : "No financial data available.";
  const pairs = stock.pairs.length
    ? `<table><thead><tr><th>Paired with</th><th>Gap, last ${settings ? settings.z_window : 60} days</th><th class="n">Gap now${help("Gap", "gap")}</th>
        <th class="n">Half-life${help("Half-life")}</th><th>Signal${help("Signal")}</th></tr></thead>
        <tbody>${pairRows(stock.pairs)}</tbody></table>`
    : `<p class="note pad">No statistically sound pair today.</p>`;

  const yearly = yearlyChart(stock);
  app.innerHTML = `<div class="head">
      <div><h1>${esc(stock.ticker)} <span class="sub">${esc(stock.name)}</span></h1>
      <span class="note">${esc(stock.sector)}</span></div>
      <div class="headright">${starButton(stock.ticker, true)}<span class="price">Rp ${price(stock.close)}</span></div>
    </div>
    ${summaryTiles(stock)}
    <div class="grid">
      ${priceSection(stock)}
      ${stock.plays.length ? `<section class="panel full"><h2>The playbook${topicHelp("picks", "how picks are chosen")}</h2>${plays}
        ${performance(stock.plays.map((p) => p.kind), today.backtest)}</section>` : ""}
      ${checklistPanel(stock)}
      ${eventsPanel(stock)}
      ${newsPanel(stock)}
      ${leadersPanel(stock, today)}
      ${modelsPanel(stock)}
      <section class="panel${yearly ? "" : " full"} factors"><h2>Factor scores${topicHelp("factors", "factor scores")}</h2>
        ${bar("Combined score", stock.scores.composite)}
        ${bar("Value", stock.scores.value)}${bar("Quality", stock.scores.quality)}
        ${bar("Momentum", stock.scores.momentum)}${bar("Size", stock.scores.size)}
        <p class="note">0 to 100 against the stock list. Size is shown for information and isn't in the combined score.</p>
      </section>
      ${yearly}
      ${valuationDetails(stock, dated, today)}
      ${dcfPanel(stock)}
      ${stock.plays.map(chartSection).join("")}
      <section class="panel flat full"><h2>Statistical arbitrage with other stocks${topicHelp("arbitrage", "statistical arbitrage")}</h2>${pairs}</section>
    </div>`;
  bindStars(app);
  chartPlays = stock.plays;
  priceStock = stock;
  app.querySelectorAll("[data-range]").forEach((button) => {
    button.addEventListener("click", () => {
      priceDays = Number(button.dataset.range);
      app.querySelectorAll("[data-range]").forEach((other) => other.setAttribute("aria-pressed", other === button));
      drawCharts();
    });
  });
  drawCharts();
}

// ---- Price chart: the last year with its averages, and today's play drawn on top

const PRICE_RANGES = [["3M", 63], ["6M", 126], ["1Y", 252]];
const VOLUME_AVERAGE_DAYS = 20;

const compactNumber = (value) => {
  if (missing(value)) return DASH;
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(0)}K`;
  return String(Math.round(value));
};

// The average of each value and the ones before it; blank until there are enough
function rollingMean(values, window) {
  return values.map((_, i) => {
    if (i + 1 < window) return null;
    const recent = values.slice(i + 1 - window, i + 1).filter((value) => !missing(value));
    return recent.length === window ? recent.reduce((sum, value) => sum + value, 0) / window : null;
  });
}
let priceStock = null;
let priceDays = 252;

function priceSection(stock) {
  const history = stock.history;
  if (!history || history.close.length < 2) return "";
  const play = stock.plays[0];
  const key = (name, kind) => `<span class="key"><i class="swatch ${kind}"></i>${name}</span>`;
  const levels = play ? `${key("Buy zone", "box s-zone")}${key("Target", "s-target")}${key("Stop", "s-stopline")}` : "";
  const buttons = PRICE_RANGES.map(
    ([label, days]) => `<button type="button" data-range="${days}" aria-pressed="${days === priceDays}">${label}</button>`,
  ).join("");
  return `<section class="panel full">
      <div class="charthead"><h2>Price${help("Price chart")}</h2><div class="filters ranges">${buttons}</div></div>
      <p class="note chartnote" id="price-change"></p>
      <div class="legend">${key("Price", "s-price")}${key("50-day average", "s-ma50")}${key("200-day average", "s-ma200")}${levels}</div>
      <div class="mc-chart price-chart"></div>
    </section>`;
}

// One path through the values, broken wherever a value is missing (an average before it has enough days)
function linePath(values, x, y) {
  let path = "";
  let drawing = false;
  values.forEach((value, i) => {
    if (missing(value)) {
      drawing = false;
      return;
    }
    path += `${drawing ? "L" : "M"}${x(i).toFixed(1)} ${y(value).toFixed(1)}`;
    drawing = true;
  });
  return path;
}

function drawPriceChart(holder, stock) {
  const full = stock.history;
  const start = Math.max(0, full.close.length - priceDays);
  const pick = (values) => values.slice(start);
  const dates = pick(full.dates);
  const close = pick(full.close);
  const ma50 = pick(full.ma50);
  const ma200 = pick(full.ma200);
  const fullVolume = full.volume || [];
  const volume = pick(fullVolume);
  const volumeAverage = pick(rollingMean(fullVolume, VOLUME_AVERAGE_DAYS));
  const play = stock.plays[0];
  const width = holder.clientWidth;
  const hasVolume = volume.some((value) => !missing(value) && value > 0);
  const volumeHeight = hasVolume ? 60 : 0;
  const height = 300 + (hasVolume ? volumeHeight + 14 : 0);
  const margin = { top: 12, right: play ? 104 : 16, bottom: 28, left: 58 };
  const plotRight = width - margin.right;
  // The price takes the top; volume, when Yahoo has it, sits in its own band underneath on the same days
  const volumeBottom = height - margin.bottom;
  const volumeTop = volumeBottom - volumeHeight;
  const plotBottom = hasVolume ? volumeTop - 14 : volumeBottom;
  const levels = play ? [play.entry_low, play.entry_high, play.target, play.stop] : [];
  const values = [...close, ...ma50, ...ma200, ...levels].filter((value) => !missing(value));
  const pad = (Math.max(...values) - Math.min(...values)) * 0.06 || 1;
  const low = Math.min(...values) - pad;
  const high = Math.max(...values) + pad;
  const x = (i) => margin.left + (i / Math.max(close.length - 1, 1)) * (plotRight - margin.left);
  const y = (value) => margin.top + ((high - value) / (high - low)) * (plotBottom - margin.top);

  const grid = niceTicks(low, high, 4)
    .map((tick) => `<line class="grid" x1="${margin.left}" x2="${plotRight}" y1="${y(tick)}" y2="${y(tick)}"></line>
      <text class="axis" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${price(tick)}</text>`)
    .join("");
  // A label on the first trading day of each month, every other month when the chart is long or narrow
  const step = priceDays > 126 && width < 720 ? 2 : 1;
  const months = dates
    .flatMap((day, i) => (i && day.slice(0, 7) !== dates[i - 1].slice(0, 7) ? [i] : []))
    .filter((_, i) => i % step === 0)
    .map((i) => {
      const day = new Date(`${dates[i]}T00:00:00`);
      const label = day.getMonth() === 0 ? String(day.getFullYear()) : day.toLocaleDateString("en-GB", { month: "short" });
      return `<text class="axis" x="${x(i)}" y="${volumeBottom + 18}" text-anchor="middle">${label}</text>`;
    })
    .join("");
  // Bars coloured by whether the price closed up or down that day; the line is the 20-day average volume
  const most = hasVolume ? Math.max(...volume.filter((value) => !missing(value))) : 1;
  const barWidth = Math.max(1, ((plotRight - margin.left) / Math.max(close.length, 1)) * 0.7);
  const volumeY = (value) => volumeBottom - (value / most) * volumeHeight;
  const previousClose = (i) => (i > 0 ? close[i - 1] : full.close[start - 1]);
  const volumeBars = hasVolume
    ? volume
        .map((value, i) => {
          if (missing(value) || value <= 0) return "";
          const rising = missing(previousClose(i)) || close[i] >= previousClose(i);
          return `<rect class="${rising ? "vol-up" : "vol-down"}" x="${(x(i) - barWidth / 2).toFixed(1)}" y="${volumeY(value).toFixed(1)}"
            width="${barWidth.toFixed(1)}" height="${(volumeBottom - volumeY(value)).toFixed(1)}"></rect>`;
        })
        .join("") +
      `<path class="vol-average" d="${linePath(volumeAverage, x, volumeY)}"></path>
       <line class="grid" x1="${margin.left}" x2="${plotRight}" y1="${volumeBottom}" y2="${volumeBottom}"></line>
       <text class="axis" x="${margin.left - 8}" y="${volumeTop + 8}" text-anchor="end">${compactNumber(most)}</text>
       <text class="axis" x="${margin.left - 8}" y="${volumeBottom}" text-anchor="end">Vol</text>`
    : "";
  const level = (name, value, kind) => `<line class="level ${kind}" x1="${margin.left}" x2="${plotRight}" y1="${y(value)}" y2="${y(value)}"></line>
    <text class="levelname" x="${plotRight + 8}" y="${y(value) + 4}">${name} ${price(value)}</text>`;
  const zone = play
    ? `<rect class="zone" x="${margin.left}" y="${y(play.entry_high)}" width="${Math.max(plotRight - margin.left, 0)}"
        height="${Math.max(y(play.entry_low) - y(play.entry_high), 2)}"></rect>
       ${level("Target", play.target, "l-target")}${level("Stop", play.stop, "l-stop")}`
    : "";
  const first = close[0];
  const last = close[close.length - 1];
  const label = `${stock.ticker} price over the last ${dates.length} trading days, from ${price(first)} to ${price(last)}.`;

  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="${label}">
      ${grid}${zone}
      <path class="ma200" d="${linePath(ma200, x, y)}"></path>
      <path class="ma50" d="${linePath(ma50, x, y)}"></path>
      <path class="price-line" d="${linePath(close, x, y)}"></path>
      ${volumeBars}${months}
      <line class="cross" y1="${margin.top}" y2="${volumeBottom}" visibility="hidden"></line>
      <circle class="hover-dot" r="3.5" visibility="hidden"></circle>
      <rect class="hit" x="${margin.left}" y="${margin.top}" width="${Math.max(plotRight - margin.left, 0)}" height="${volumeBottom - margin.top}"></rect>
    </svg><div class="tip" hidden></div>`;

  const change = last / first - 1;
  const span = PRICE_RANGES.find(([, days]) => days === priceDays);
  app.querySelector("#price-change").textContent =
    `${change >= 0 ? "Up" : "Down"} ${pct(Math.abs(change))} over ${dates.length < priceDays ? `${dates.length} trading days` : span[0] === "1Y" ? "the last year" : `the last ${span[0].replace("M", " months")}`}, from Rp ${price(first)} to Rp ${price(last)}.`;

  const cross = holder.querySelector(".cross");
  const dot = holder.querySelector(".hover-dot");
  const tip = holder.querySelector(".tip");
  const hit = holder.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => {
    const box = holder.getBoundingClientRect();
    const share = (event.clientX - box.left - margin.left) / (plotRight - margin.left);
    const i = Math.max(0, Math.min(close.length - 1, Math.round(share * (close.length - 1))));
    const left = x(i);
    cross.setAttribute("x1", left);
    cross.setAttribute("x2", left);
    cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", left);
    dot.setAttribute("cy", y(close[i]));
    dot.setAttribute("visibility", "visible");
    tip.hidden = false;
    const traded = hasVolume ? `<br>Volume ${compactNumber(volume[i])} shares<br>20-day average ${compactNumber(volumeAverage[i])}` : "";
    tip.innerHTML = `<b>${longDate(dates[i])}</b><br>Price ${price(close[i])}<br>50-day ${price(ma50[i])}<br>200-day ${price(ma200[i])}${traded}`;
    tip.style.left = `${Math.min(left + 10, Math.max(width - 150, 0))}px`;
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
    dot.setAttribute("visibility", "hidden");
  });
}

function detailTable(title, rows, withSector = false) {
  const head = withSector ? `<th class="n">Stock</th><th class="n">Sector</th>` : `<th class="n">Stock</th>`;
  const body = rows
    .map(([label, key, value, sector]) => `<tr><td>${label}${help(key, label)}</td><td class="n">${value}</td>
      ${withSector ? `<td class="n">${sector}</td>` : ""}</tr>`)
    .join("");
  return `<div class="detail"><table><thead><tr><th>${title}</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

const PEER_MEASURES = [
  ["PE", "PE (price to earnings)", "pe", times, true, "Cheaper", "Pricier"],
  ["PBV", "PBV (price to book value)", "pbv", times, true, "Cheaper", "Pricier"],
  ["Dividend yield", "Dividend yield", "dividend_yield", pct, false, "Lower", "Higher"],
  ["ROE", "ROE (return on equity)", "roe", pct, false, "Lower", "Higher"],
];

const quantile = (sorted, share) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(share * (sorted.length - 1))))];

// Each sector peer is a grey dot, the median a dark line, and this stock the blue dot
function peerStrip(stock, peers, [label, helpKey, field, format, ratioScale, lowWord, highWord]) {
  const usable = (value) => !missing(value) && Number.isFinite(value) && (!ratioScale || value > 0);
  const own = stock.valuation[field];
  const others = peers.filter((peer) => usable(peer.valuation[field]));
  if (!usable(own) || others.length < 2) return "";
  const values = [own, ...others.map((peer) => peer.valuation[field])].sort((a, b) => a - b);
  const scale = ratioScale ? Math.log : (value) => value;
  // The middle 90% sets the scale, so one extreme peer doesn't squash the rest; outliers sit on the edges
  const low = scale(values.length >= 8 ? quantile(values, 0.05) : values[0]);
  const high = scale(values.length >= 8 ? quantile(values, 0.95) : values[values.length - 1]);
  const at = (value) => (high === low ? 50 : Math.max(0, Math.min(100, ((scale(value) - low) / (high - low)) * 100))).toFixed(1);
  const median = stock.sector_medians[field];
  const dots = others
    .map((peer) => `<i class="peer" style="left:${at(peer.valuation[field])}%" title="${esc(peer.ticker)} ${format(peer.valuation[field])}"></i>`)
    .join("");
  const medianMark = usable(median) ? `<i class="median-mark" style="left:${at(median)}%" title="Sector median ${format(median)}"></i>` : "";
  return `<div class="peerrow">
      <span class="mlabel">${label}${help(helpKey, label)}</span>
      <div class="strip" role="img" aria-label="${label} ${format(own)} against ${others.length} sector peers, median ${format(median)}">
        <div class="strip-line"></div>${dots}${medianMark}
        <i class="own" style="left:${at(own)}%" title="${esc(stock.ticker)} ${format(own)}"></i>
        <span class="strip-end">${lowWord}</span><span class="strip-end right">${highWord}</span>
      </div>
      <b>${format(own)}</b>
    </div>`;
}

function peerStrips(stock, today) {
  const peers = Object.values((today && today.stocks) || {}).filter(
    (peer) => peer.sector === stock.sector && peer.ticker !== stock.ticker && peer.valuation,
  );
  const rows = PEER_MEASURES.map((measure) => peerStrip(stock, peers, measure)).join("");
  if (!rows) return "";
  return `<div class="peers">${rows}
      <p class="note">Against ${peers.length} other ${esc(stock.sector)} stocks. Grey dots are peers, the upright line is the sector median and blue is ${esc(stock.ticker)}. Hover a dot for its figure.</p>
    </div>`;
}

// Reasons to trust this stock's fair value less than usual
const DCF_DOUBTS = {
  loss: () => "The company made a loss last year, so its past cash flow may not last.",
  mismatch: (stock) =>
    `Its free cash flow (${rupiah(stock.dcf.cash)} a share) and its profit (${rupiah(stock.valuation.eps_idr)}) are far apart, so one of them isn't a normal year. Treat this value as weak.`,
  runs_out: () => "The sum assumes cash keeps coming forever, but mines and wells run out and commodity prices swing.",
};

const dcfWarnings = (stock) => (stock.dcf.doubts || []).map((code) => `<p class="eventwarn">${DCF_DOUBTS[code](stock)}</p>`).join("");

// The DCF run backwards: how fast cash has to grow to be worth today's price
function neededGrowth(d) {
  if (d.implied_growth === undefined) return DASH; // Saved before this was measured
  if (d.implied_growth === null) return d.upside > 0 ? "Under -50% a year" : "Over 50% a year";
  return `${signedPct(d.implied_growth)} a year`;
}

function dcfPanel(stock) {
  const d = stock.dcf;
  const heading = `<h2>Fair value from cash flow (DCF)${help("DCF fair value")}</h2>`;
  if (!d) return "";
  if (missing(d.base)) return `<section class="panel full">${heading}<p class="note">No DCF value for this stock. ${esc(d.reason)}</p></section>`;
  const gap = `${pct(Math.abs(d.upside), 0)} ${d.upside >= 0 ? "above" : "below"} today's price`;
  const cash = d.method === "dividends" ? "Dividends over the last 12 months" : "Middle year of the last 4 reports";
  return `<section class="panel full">${heading}${dcfWarnings(stock)}
      <div class="eventgrid">
        ${tile("Fair value", rupiah(Math.round(d.base)), gap)}
        ${tile("Low to high", `${price(d.low)} to ${price(d.high)}`, "If growth and rates turn out worse or better")}
        ${tile(d.method === "dividends" ? "Dividends a share" : "Free cash a share", rupiah(d.cash), cash)}
        ${tile("Growth used", `${pct(d.growth)} a year`, `For 5 years, moving to ${pct(settings.dcf_terminal_growth, 0)} by year 10, at a ${pct(settings.dcf_discount, 0)} discount rate`)}
        ${tile("Growth the price needs", neededGrowth(d), "For 5 years, to be worth today's price", "Growth the price needs")}
        ${tile("After year 10", pct(d.later_share, 0), "Share of the value, and the hardest part to know")}
      </div>
      <p class="note">An estimate for information only. It doesn't change the picks or their targets.</p>
    </section>`;
}

function valuationDetails(stock, dated, today) {
  const v = stock.valuation;
  const m = stock.sector_medians;
  const row = (label, key, format, field) => [label, key, format(v[field]), format(m[field])];
  const prices = [
    row("PE", "PE (price to earnings)", times, "pe"),
    row("PBV", "PBV (price to book value)", times, "pbv"),
    row("P/S", "P/S (price to sales)", times, "ps"),
    row("EV/EBITDA", "EV/EBITDA", times, "ev_ebitda"),
    row("Earnings yield", "Earnings yield", pct, "earnings_yield"),
    row("Free cash flow yield", "Free cash flow yield", pct, "fcf_yield"),
    row("Dividend yield", "Dividend yield", pct, "dividend_yield"),
  ];
  const profit = [
    row("Gross margin", "Margins", pct, "gross_margin"),
    row("Operating margin", "Margins", pct, "operating_margin"),
    row("Net margin", "Margins", pct, "net_margin"),
    row("ROE", "ROE (return on equity)", pct, "roe"),
    row("ROA", "ROA (return on assets)", pct, "roa"),
  ];
  const growth = [
    ["Revenue, latest year", "Growth", signedPct(v.revenue_growth)],
    ["EPS, latest year", "Growth", signedPct(v.eps_growth)],
    ["EPS per year", "Growth", signedPct(v.eps_cagr)],
  ];
  const health = [
    ["Debt to equity", "Market cap and debt to equity", times(v.debt_to_equity)],
    ["Net debt to EBITDA", "Net debt to EBITDA", times(v.net_debt_ebitda)],
    ["Current ratio", "Current ratio", times(v.current_ratio)],
    ["Interest cover", "Interest cover", times(v.interest_cover)],
  ];
  const perShare = [
    ["Earnings", "PE (price to earnings)", rupiah(v.eps_idr)],
    ["Book value", "PBV (price to book value)", rupiah(v.book_value_per_share)],
    ["Dividends, last year", "Dividend yield", rupiah(v.dividend_per_share)],
    ["Payout ratio", "Payout ratio", pct(v.payout_ratio, 0)],
    ["Graham value", "Graham value", rupiah(v.graham_value)],
    ["Market cap", "Market cap and debt to equity", money(v.market_cap)],
  ];
  return `<section class="panel full"><h2>Valuation${topicHelp("valuation", "valuation")}</h2>
    ${peerStrips(stock, today)}
    <details class="more"><summary>All valuation figures</summary>
    <div class="detailgrid">
      ${detailTable("Price", prices, true)}${detailTable("Profitability", profit, true)}
      ${detailTable("Per share and size", perShare)}${detailTable("Financial health", health)}
      ${detailTable("Growth", growth)}
    </div>
    <p class="note">The sector column is the median of the stock's peers${help("Sector median")}. A dash means the figure is missing or doesn't apply to this company.</p>
    </details>
    <p class="note">${dated}</p>
  </section>`;
}

function yearlyHistory(stock) {
  const years = (stock.years || []).slice().reverse();
  if (!years.length) return "";
  const rows = years
    .map((y) => `<tr><td>${esc(y.year)}</td><td class="n">${price(y.price)}</td><td class="n">${rupiah(y.eps)}</td><td class="n">${times(y.pe)}</td>
      <td class="n">${times(y.pbv)}</td><td class="n">${pct(y.roe, 0)}</td><td class="n">${pct(y.net_margin)}</td>
      <td class="n">${money(y.revenue)}</td><td class="n">${money(y.net_income)}</td></tr>`)
    .join("");
  return `<div class="detail"><table><thead><tr><th>Year</th><th class="n">Price</th><th class="n">EPS</th><th class="n">PE</th><th class="n">PBV</th>
    <th class="n">ROE</th><th class="n">Net margin</th><th class="n">Revenue</th><th class="n">Net income</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function winBar(share) {
  if (missing(share)) return DASH;
  return `<div class="chance" title="${pct(share, 0)} of trades made money after costs">
      <div class="track"><div class="fill" style="width:${(share * 100).toFixed(1)}%"></div></div><span>${pct(share, 0)}</span>
    </div>`;
}

function resultRow(label, result) {
  if (!result) return `<tr><td>${label}</td><td class="n">${DASH}</td><td class="n">${DASH}</td><td class="n">${DASH}</td><td class="n">${DASH}</td></tr>`;
  return `<tr><td>${label}</td><td class="n">${result.trades}</td><td class="n">${winBar(result.win_rate)}</td>
    <td class="n">${signedPct(result.avg_return)}</td><td class="n">${signedPct(result.max_drawdown)}</td></tr>`;
}

function calibrationRows(label, check) {
  if (!check || !check.samples) return `<tr><td>${label}</td><td colspan="3">Not enough past cases</td></tr>`;
  return check.buckets
    .map(
      (b) => `<tr><td>${label}</td><td>${pct(b.low, 0)} to ${pct(b.high, 0)}</td>
        <td class="n">${b.count.toLocaleString("en-US")}</td>
        <td class="n">${pct(b.predicted, 0)}</td><td class="n">${pct(b.actual, 0)}</td></tr>`,
    )
    .join("");
}

function calibrationPanel(calibration) {
  if (!calibration) return "";
  return `<section class="panel flat full"><h2>Monte Carlo accuracy check${help("Accuracy check", "the accuracy check")}</h2>
    <table><thead><tr><th>Play</th><th>Predicted odds of hitting target</th><th class="n">Past cases</th><th class="n">Predicted</th><th class="n">Actually hit</th></tr></thead>
    <tbody>${calibrationRows("Short term", calibration.short)}${calibrationRows("Long term price levels", calibration.long)}
    <tr><td>Pair trade</td><td colspan="4">Not checked: too few past trades</td></tr></tbody></table>
    <p class="note pad">Each past prediction used only the data available at that date, and the two right-hand columns should be close.
    The long-term row tests the +${pct(calibration.long.target, 0)} and -${pct(calibration.long.stop, 0)} levels on every stock each quarter, not the factor score, and its cases overlap in time.</p>
  </section>`;
}

function regimeRows(label, split) {
  if (!split) return "";
  return ["calm", "stressed"]
    .map((state) => {
      const r = split[state];
      return `<tr><td>${label}</td><td>${state === "calm" ? "Calm" : "Stressed"}</td><td class="n">${r.trades}</td>
        <td class="n">${pct(r.win_rate, 0)}</td><td class="n">${signedPct(r.avg_return)}</td><td class="n">${signedPct(r.max_drawdown)}</td></tr>`;
    })
    .join("");
}

const EQUITY_LINES = [
  ["short", "Short term", "e-short"],
  ["pair", "Pair trade", "e-pair"],
  ["momentum", "Momentum", "e-momentum"],
];

function equityPanel(equity) {
  if (!equity || !EQUITY_LINES.some(([key]) => (equity[key] || []).length > 1)) return "";
  const key = (name, kind) => `<span class="key"><i class="swatch ${kind}"></i>${name}</span>`;
  return `<section class="panel full"><h2>Growth of Rp 1 in the backtest${help("Backtest")}</h2>
      <p class="note chartnote">Each month's average trade is compounded, so overlapping trades count once. Log scale: equal steps are equal percentage moves.</p>
      <div class="legend">${EQUITY_LINES.map(([, name, kind]) => key(name, kind)).join("")}</div>
      <div class="mc-chart equity-chart"></div>
    </section>`;
}

function drawEquityChart(holder, equity) {
  const series = EQUITY_LINES.map(([field, name, kind]) => [name, kind, equity[field] || []]).filter(([, , points]) => points.length > 1);
  const months = [...new Set(series.flatMap(([, , points]) => points.map(([month]) => month)))].sort();
  const width = holder.clientWidth;
  const height = 260;
  const margin = { top: 12, right: 16, bottom: 28, left: 52 };
  const plotRight = width - margin.right;
  const plotBottom = height - margin.bottom;
  const values = [1, ...series.flatMap(([, , points]) => points.map(([, value]) => value))].filter((value) => value > 0);
  const low = Math.log(Math.min(...values) * 0.95);
  const high = Math.log(Math.max(...values) * 1.05);
  const index = new Map(months.map((month, i) => [month, i]));
  const x = (i) => margin.left + (i / Math.max(months.length - 1, 1)) * (plotRight - margin.left);
  const y = (value) => margin.top + ((high - Math.log(Math.max(value, 1e-6))) / (high - low)) * (plotBottom - margin.top);
  // Doubling steps, so the gridlines are evenly spaced on the log scale
  const ticks = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64].filter((tick) => Math.log(tick) >= low && Math.log(tick) <= high);
  const grid = ticks
    .map((tick) => `<line class="grid${tick === 1 ? " base" : ""}" x1="${margin.left}" x2="${plotRight}" y1="${y(tick)}" y2="${y(tick)}"></line>
      <text class="axis" x="${margin.left - 8}" y="${y(tick) + 4}" text-anchor="end">${tick}x</text>`)
    .join("");
  const yearStep = width < 520 ? 2 : 1;
  const years = months
    .flatMap((month, i) => (i && month.slice(0, 4) !== months[i - 1].slice(0, 4) ? [i] : []))
    .filter((_, i) => i % yearStep === 0)
    .map((i) => `<text class="axis" x="${x(i)}" y="${plotBottom + 18}" text-anchor="middle">${months[i].slice(0, 4)}</text>`)
    .join("");
  const lines = series
    .map(([, kind, points]) => `<path class="equity ${kind}" d="${points
      .map(([month, value], i) => `${i ? "L" : "M"}${x(index.get(month)).toFixed(1)} ${y(value).toFixed(1)}`)
      .join("")}"></path>`)
    .join("");
  holder.innerHTML = `<svg width="${width}" height="${height}" role="img" aria-label="Growth of Rp 1 for each backtested signal over time">
      ${grid}${lines}${years}
      <line class="cross" y1="${margin.top}" y2="${plotBottom}" visibility="hidden"></line>
      <rect class="hit" x="${margin.left}" y="${margin.top}" width="${Math.max(plotRight - margin.left, 0)}" height="${plotBottom - margin.top}"></rect>
    </svg><div class="tip" hidden></div>`;

  const lookup = series.map(([name, , points]) => [name, new Map(points)]);
  const cross = holder.querySelector(".cross");
  const tip = holder.querySelector(".tip");
  const hit = holder.querySelector(".hit");
  hit.addEventListener("pointermove", (event) => {
    const box = holder.getBoundingClientRect();
    const share = (event.clientX - box.left - margin.left) / (plotRight - margin.left);
    const nearest = Math.max(0, Math.min(months.length - 1, Math.round(share * (months.length - 1))));
    const month = months[nearest];
    const left = x(nearest);
    cross.setAttribute("x1", left);
    cross.setAttribute("x2", left);
    cross.setAttribute("visibility", "visible");
    tip.hidden = false;
    // Each line shows its latest value up to this month, since signals don't trade every month
    const rows = lookup.map(([name, points]) => {
      const seen = [...points.keys()].filter((m) => m <= month);
      return seen.length ? `${name} ${points.get(seen[seen.length - 1]).toFixed(2)}x` : `${name} ${DASH}`;
    });
    tip.innerHTML = `<b>${month}</b><br>${rows.join("<br>")}`;
    tip.style.left = `${Math.min(left + 10, Math.max(width - 160, 0))}px`;
  });
  hit.addEventListener("pointerleave", () => {
    tip.hidden = true;
    cross.setAttribute("visibility", "hidden");
  });
}

const OUTCOME_ORDER = [
  ["Target hit", "o-target"],
  ["Stop hit", "o-stop"],
  ["Time limit", "o-neither"],
  ["Open", "o-open"],
];

function recordSummary(record) {
  if (!record.length) return "";
  const counts = OUTCOME_ORDER.map(([outcome, kind]) => [outcome, kind, record.filter((r) => r.outcome === outcome).length]).filter(
    ([, , count]) => count,
  );
  const keys = counts.map(([outcome, kind, count]) => `<span class="key"><i class="swatch box ${kind}"></i>${outcome} ${count}</span>`).join("");
  return `<div class="recordbar">
      <div class="oddsbar" role="img" aria-label="${counts.map(([outcome, , count]) => `${outcome} ${count}`).join(", ")}">
        ${counts.map(([, kind, count]) => `<span class="${kind}" style="width:${((count / record.length) * 100).toFixed(1)}%"></span>`).join("")}
      </div>
      <div class="legend">${keys}</div>
    </div>`;
}

function regimePanels(regime, splits) {
  if (!regime) return "";
  const key = (name, kind) => `<span class="key"><i class="swatch ${kind}"></i>${name}</span>`;
  const table = splits
    ? `<section class="panel flat full"><h2>Signals by market regime${help("Signals by market regime")}</h2>
        <table><thead><tr><th>Signal</th><th>Market</th><th class="n">Trades</th><th class="n">Winners</th><th class="n">Average</th><th class="n">Worst drawdown</th></tr></thead>
        <tbody>${regimeRows("Short term", splits.short)}${regimeRows("Pair trade", splits.pair)}${regimeRows("Momentum, per month held", splits.momentum)}</tbody></table>
        <p class="note pad">Each trade is labelled by the state known on its signal day. The earliest years are left out, because the model needs 2 years of data to start.</p>
      </section>`
    : "";
  return `<section class="panel full"><h2>Market regime history${help("Market regime")}</h2>
      <p class="note chartnote">Now ${esc(regime.label.toLowerCase())}. Calm spells have lasted about ${Math.round(regime.calm_days)} trading days, and stressed spells about ${Math.round(regime.stressed_days)}. The market was stressed on ${pct(regime.stressed_share, 0)} of days.</p>
      <div class="legend">${key("IHSG", "s-ihsg")}${key("Stressed", "s-stress")}</div>
      <div class="mc-chart regime-chart"></div>
    </section>${table}`;
}

function typeRows(signal, split) {
  return MARKET_TYPES.filter((label) => split && split[label])
    .map((label) => {
      const r = split[label];
      const measured = r.trades >= settings.cluster_min_trades;
      const results = measured
        ? `<td class="n">${pct(r.win_rate, 0)}</td><td class="n">${signedPct(r.avg_return)}</td>`
        : `<td colspan="2" class="n">Too few trades</td>`;
      return `<tr><td>${signal}</td><td>${label}</td><td class="n">${r.trades}</td>${results}</tr>`;
    })
    .join("");
}

function marketTypePanels(type, splits) {
  if (!type) return "";
  const key = (label) => `<span class="key"><i class="swatch box mt-${label.toLowerCase()}"></i>${label}</span>`;
  const present = MARKET_TYPES.filter((label) => type.groups.some((group) => group.label === label));
  const groups = present
    .map((label) => type.groups.find((group) => group.label === label))
    .map((g) => `<tr><td>${esc(g.label)}</td><td class="n">${g.weeks}</td><td class="n">${pct(g.share, 0)}</td>
      <td class="n">${signedPct(change(g.ret))}</td><td class="n">${pct(g.vol, 0)}</td><td class="n">${pct(g.breadth, 0)}</td>
      <td class="n">${signedPct(change(g.rupiah))}</td><td class="n">${g.corr.toFixed(2)}</td></tr>`)
    .join("");
  const signals = splits
    ? `<section class="panel flat full"><h2>Signals by market type${help("Signals by market type")}</h2>
        <table><thead><tr><th>Signal</th><th>Market type</th><th class="n">Trades</th><th class="n">Winners</th><th class="n">Average</th></tr></thead>
        <tbody>${typeRows("Short term", splits.short)}${typeRows("Pair trade", splits.pair)}${typeRows("Momentum, per month held", splits.momentum)}</tbody></table>
        <p class="note pad">Results with fewer than ${settings.cluster_min_trades} trades are hidden, because they'd mostly be noise. Market types are for information and don't change the picks.</p>
      </section>`
    : "";
  return `<section class="panel full"><h2>Market type history${help("Market type")}</h2>
      <p class="note chartnote">Now ${esc(type.label)}. Each stripe is one week, judged using only earlier weeks.</p>
      <div class="legend">${present.map(key).join("")}</div>
      <div class="mc-chart type-chart"></div>
    </section>
    <section class="panel flat full"><h2>What each market type looks like${help("Market type measures")}</h2>
      <table><thead><tr><th>Market type</th><th class="n">Weeks</th><th class="n">Share</th><th class="n">IHSG, 21 days</th><th class="n">Volatility</th>
      <th class="n">Above 50-day</th><th class="n">USD/IDR, 21 days</th><th class="n">Correlation</th></tr></thead><tbody>${groups}</tbody></table>
    </section>${signals}`;
}

const verdict = (grade) => (grade && grade.edge ? "Edge" : "No edge");

function oddsCheckRow(label, check, grade) {
  if (!check) return `<tr><td>${label}</td><td colspan="6">Not enough finished setups to test</td></tr>`;
  return `<tr><td>${label}</td><td class="n">${check.samples.toLocaleString("en-US")}</td><td class="n">${check.years[0]} to ${check.years[1]}</td>
    <td class="n">${missing(check.auc) ? DASH : check.auc.toFixed(2)}</td><td class="n">${pct(check.top_rate, 0)}</td>
    <td class="n">${pct(check.bottom_rate, 0)}</td><td>${verdict(grade)}</td></tr>`;
}

// What the latest test year says each measure was worth: how far AUC fell when it was shuffled
function importanceBars(importance) {
  if (!importance || !importance.length) return "";
  const widest = Math.max(0.005, ...importance.map((item) => item.drop));
  return importance
    .map(
      (item) => `<div class="bar"><span>${esc(item.label)}</span>
        <div class="track"><div class="fill" style="width:${((Math.max(item.drop, 0) / widest) * 100).toFixed(1)}%"></div></div>
        <span>${item.drop.toFixed(3)}</span></div>`,
    )
    .join("");
}

function modelCheckPanel(models) {
  if (!models) return "";
  const grades = models.grades || {};
  const similar = models.similar;
  const similarRow = similar
    ? `<tr><td>Similar setups, next 3 months</td><td class="n">${similar.samples.toLocaleString("en-US")}</td><td class="n">${similar.months} months</td>
        <td class="n">${missing(similar.rank_ic) ? DASH : similar.rank_ic.toFixed(2)}</td><td class="n">${signedPct(similar.top_return)}</td>
        <td class="n">${signedPct(similar.bottom_return)}</td><td>${verdict(grades.similar)}</td></tr>`
    : `<tr><td>Similar setups</td><td colspan="6">Not enough history to test</td></tr>`;
  const long = models.long;
  return `<section class="panel flat full"><h2>Machine learning, tested on unseen years${help("Model test")}</h2>
      <table><thead><tr><th>Model</th><th class="n">Tested setups</th><th class="n">Tested on</th><th class="n">AUC or rank IC${help("AUC")}</th>
        <th class="n">Most hopeful fifth</th><th class="n">Least hopeful fifth</th><th>Verdict</th></tr></thead>
      <tbody>${oddsCheckRow("ML odds, long term", long, grades.long)}${oddsCheckRow("ML odds, short term", models.short, grades.short)}${similarRow}</tbody></table>
      <p class="note pad">For the odds models, the fifths show how often their most and least hopeful setups actually worked.
        For similar setups, they show the average 3-month return of the stocks they ranked highest and lowest${help("Rank IC")}.
        Each year was predicted by a model trained only on results known before it began.</p>
      ${long && long.importance.length ? `<div class="importance"><h3>What the long-term odds model leaned on</h3>${importanceBars(long.importance)}
        <p class="note">How much the AUC fell when each measure was shuffled, in the latest test year. Bigger means the model relied on it more.</p></div>` : ""}
    </section>`;
}

// ---- Stocks page: sector rotation and a screener over every stock analysed today

const ROTATION_FULL = 0.08; // A weekly move this big gets full colour; most sector weeks are well inside it
const shortDate = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function rotationCell(value, sector, week) {
  if (missing(value)) return `<td class="empty-cell" title="${esc(sector)}, week to ${esc(week)}: no data"></td>`;
  const strength = Math.min(1, Math.abs(value) / ROTATION_FULL);
  return `<td class="${value >= 0 ? "rise" : "fall"}" style="--heat:${(strength * 100).toFixed(0)}%"
    title="${esc(sector)}, week to ${esc(week)}: ${signedPct(value)}"></td>`;
}

function rotationPanel(rotation) {
  if (!rotation) return "";
  const weeks = rotation.weeks;
  const heads = weeks
    .map((week, i) => `<th scope="col">${i === weeks.length - 1 && rotation.partial ? "This week" : shortDate(week)}</th>`)
    .join("");
  const row = (r, total) => `<tr class="${total ? "total" : ""}"><th scope="row">${esc(r.sector)}<small>${r.stocks} ${r.stocks === 1 ? "stock" : "stocks"}</small></th>
      ${r.returns.map((value, i) => rotationCell(value, r.sector, weeks[i])).join("")}
      <td class="n">${signedPct(r.recent)}</td><td class="n">${signedPct(r.total)}</td></tr>`;
  return `<section class="panel flat full"><h2>Sector rotation, last ${weeks.length} weeks${help("Sector rotation")}</h2>
      <div class="rotationwrap"><table class="rotation">
        <thead><tr><th></th>${heads}<th class="n">Last 4 weeks</th><th class="n">${weeks.length} weeks</th></tr></thead>
        <tbody>${rotation.rows.map((r) => row(r, false)).join("")}${row(rotation.all, true)}</tbody>
      </table></div>
      <div class="heatscale pad"><span>Falling</span><i class="diverging"></i><span>Rising, full colour at ${pct(ROTATION_FULL, 0)} a week</span></div>
      <p class="note pad">Each square is the average stock's return in that sector for the week, so a large company counts the same as a small one.
        Sorted by the ${weeks.length}-week return. Hover a square for its value.${rotation.partial ? ` This week runs to ${esc(rotation.last_day)} so far.` : ""}</p>
    </section>`;
}

const NEWS_LEAN = 0.3; // A balance of headlines this far either way reads as leaning, not mixed

// The colour goes on a dot beside the word, so the text itself stays plain and readable
function newsWord(found) {
  if (!found) return { text: DASH, kind: "", html: DASH };
  const [text, kind] = found.tone >= NEWS_LEAN ? ["Positive", "up"] : found.tone <= -NEWS_LEAN ? ["Negative", "down"] : ["Mixed", "flat"];
  return { text, kind, html: `<i class="dot ${kind}" aria-hidden="true"></i>${text}` };
}

const screener = { query: "", sector: "", filters: new Set(), sort: "score", direction: -1 };

const SCREENER_COLUMNS = [
  ["ticker", "Stock", (s) => s.ticker, false],
  ["sector", "Sector", (s) => s.sector, false],
  ["close", "Price", (s) => s.close, true],
  ["score", "Score", (s) => s.scores.composite, true, "Combined score"],
  ["odds", "ML odds", (s) => s.insights && s.insights.long_odds && s.insights.long_odds.prob, true, "ML odds"],
  ["pe", "PE", (s) => s.valuation.pe, true, "PE (price to earnings)"],
  ["pbv", "PBV", (s) => s.valuation.pbv, true, "PBV (price to book value)"],
  ["dividend", "Dividend yield", (s) => s.valuation.dividend_yield, true, "Dividend yield"],
  ["dcf", "DCF gap", (s) => s.dcf && s.dcf.upside, true, "DCF fair value"],
  ["report", "Next report", (s) => s.events && s.events.earnings && s.events.earnings.days, true, "Earnings and dividends"],
  ["news", "News, 7 days", (s) => s.news && s.news.tone, true, "News tone"],
];

const SCREENER_FILTERS = [
  ["watch", "Watching", (s) => watchedStocks().includes(s.ticker)],
  ["play", "Has a play today", (s) => s.plays.length > 0],
  ["report", "Report within 2 weeks", (s) => s.events && s.events.earnings && s.events.earnings.days !== null && s.events.earnings.days <= (settings ? settings.event_warn_days : 14)],
  ["news", "In the news this week", (s) => s.news && s.news.count > 0],
];

const rounded = (value) => (missing(value) ? null : Number(value.toPrecision(6)));
const SCREENER_CSV = [
  ["Ticker", (s) => s.ticker],
  ["Name", (s) => s.name],
  ["Sector", (s) => s.sector],
  ["Price", (s) => s.close],
  ["Score", (s) => rounded(s.scores.composite)],
  ["ML odds", (s) => rounded(s.insights && s.insights.long_odds && s.insights.long_odds.prob)],
  ["PE", (s) => rounded(s.valuation.pe)],
  ["PBV", (s) => rounded(s.valuation.pbv)],
  ["Dividend yield", (s) => rounded(s.valuation.dividend_yield)],
  ["ROE", (s) => rounded(s.valuation.roe)],
  ["DCF value", (s) => rounded(s.dcf && s.dcf.base)],
  ["DCF gap", (s) => rounded(s.dcf && s.dcf.upside)],
  ["DCF weak estimate", (s) => (s.dcf ? (s.dcf.weak ? "Yes" : "No") : null)],
  ["Next report", (s) => s.events && s.events.earnings && s.events.earnings.next],
  ["News tone", (s) => rounded(s.news && s.news.tone)],
  ["Play today", (s) => s.plays.map((play) => KINDS[play.kind]).join(" and ")],
];

function screenerRow(s) {
  const odds = s.insights && s.insights.long_odds;
  const earnings = s.events && s.events.earnings;
  const report = earnings && earnings.next ? `${earnings.estimated ? "~" : ""}${shortDate(earnings.next)}` : DASH;
  const word = newsWord(s.news);
  const play = s.plays[0];
  return `<tr data-href="#/stock/${esc(s.ticker)}">
      <td>${starButton(s.ticker)}<a class="tk" href="#/stock/${esc(s.ticker)}">${esc(s.ticker)}</a><span class="nm">${esc(s.name)}</span>${play ? tag(play.kind) : ""}</td>
      <td>${esc(s.sector)}</td>
      <td class="n">${price(s.close)}</td>
      <td class="n">${missing(s.scores.composite) ? DASH : Math.round(s.scores.composite)}</td>
      <td class="n">${odds ? pct(odds.prob, 0) : DASH}</td>
      <td class="n">${times(s.valuation.pe)}</td>
      <td class="n">${times(s.valuation.pbv)}</td>
      <td class="n">${pct(s.valuation.dividend_yield)}</td>
      <td class="n">${s.dcf ? `${signedPct(s.dcf.upside)}${s.dcf.weak ? "<small>Weak</small>" : ""}` : DASH}</td>
      <td class="n">${report}</td>
      <td class="n"><span class="toneword">${word.html}</span>${s.news ? `<small>${s.news.count} ${s.news.count === 1 ? "headline" : "headlines"}</small>` : ""}</td>
    </tr>`;
}

function screenedStocks(all) {
  const query = screener.query.trim().toLowerCase();
  const column = SCREENER_COLUMNS.find(([key]) => key === screener.sort);
  const rows = all.filter(
    (s) =>
      (!query || s.ticker.toLowerCase().includes(query) || s.name.toLowerCase().includes(query)) &&
      (!screener.sector || s.sector === screener.sector) &&
      SCREENER_FILTERS.every(([key, , test]) => !screener.filters.has(key) || test(s)),
  );
  // Blanks always go last, whichever way the column is sorted
  return rows.sort((a, b) => {
    const x = column[2](a);
    const y = column[2](b);
    if (missing(x) || missing(y)) return missing(x) - missing(y);
    return (typeof x === "string" ? x.localeCompare(y) : x - y) * screener.direction;
  });
}

function drawScreener(all) {
  const rows = screenedStocks(all);
  const empty =
    screener.filters.has("watch") && !watchedStocks().length
      ? "You're not watching any stocks yet. Press the star beside one to add it."
      : "No stock matches. Clear a filter or the search.";
  app.querySelector("#screener-body").innerHTML = rows.length
    ? rows.map(screenerRow).join("")
    : `<tr><td colspan="${SCREENER_COLUMNS.length}" class="emptyrow">${empty}</td></tr>`;
  app.querySelector("#screener-count").textContent = `Showing ${rows.length} of ${all.length} stocks`;
  app.querySelectorAll("[data-sort]").forEach((th) => {
    const active = th.dataset.sort === screener.sort;
    th.setAttribute("aria-sort", active ? (screener.direction > 0 ? "ascending" : "descending") : "none");
  });
  bindStars(app.querySelector("#screener-body"), () => {
    if (screener.filters.has("watch")) drawScreener(all);
  });
  app.querySelectorAll("#screener-body tr[data-href]").forEach((row) => {
    row.addEventListener("click", () => {
      location.hash = row.dataset.href;
    });
  });
}

function renderStocks(today) {
  const all = Object.values(today.stocks || {});
  if (!all.length) {
    app.innerHTML = `<h1>All stocks</h1><div class="empty">No data yet.</div>`;
    return;
  }
  const sectors = [...new Set(all.map((s) => s.sector))].sort();
  const heads = SCREENER_COLUMNS.map(
    ([key, label, , numeric, helpKey]) =>
      `<th class="${numeric ? "n" : ""}" data-sort="${key}" aria-sort="none"><button type="button" class="sortbutton">${label}</button>${helpKey ? help(helpKey, label) : ""}</th>`,
  ).join("");
  const filters = SCREENER_FILTERS.map(
    ([key, label]) => `<button type="button" data-screen="${key}" aria-pressed="${screener.filters.has(key)}">${label}</button>`,
  ).join("");
  app.innerHTML = `<h1>All stocks</h1>
    <p class="sub">Every stock the app analysed today, and below it where each sector has been heading. Click a row for the stock's page.</p>
    <div class="screenbar">
      <input type="search" id="screener-search" placeholder="Search by ticker or name" aria-label="Search stocks" value="${esc(screener.query)}">
      <select id="screener-sector" aria-label="Sector"><option value="">All sectors</option>
        ${sectors.map((s) => `<option value="${esc(s)}"${s === screener.sector ? " selected" : ""}>${esc(s)}</option>`).join("")}</select>
      <div class="filters">${filters}</div>
    </div>
    <div class="countrow"><p class="note" id="screener-count"></p><button type="button" class="textbutton" id="screener-csv">Download as CSV</button></div>
    <div class="tablewrap screener"><table>
      <thead><tr>${heads}</tr></thead><tbody id="screener-body"></tbody></table></div>
    <div class="grid rotationrow">${rotationPanel(today.rotation)}</div>`;

  app.querySelector("#screener-search").addEventListener("input", (event) => {
    screener.query = event.target.value;
    drawScreener(all);
  });
  app.querySelector("#screener-sector").addEventListener("change", (event) => {
    screener.sector = event.target.value;
    drawScreener(all);
  });
  app.querySelector("#screener-csv").addEventListener("click", () => {
    const rows = screenedStocks(all).map((s) => SCREENER_CSV.map(([, read]) => read(s)));
    downloadCsv(`idx-stocks-${today.data_date}.csv`, SCREENER_CSV.map(([label]) => label), rows);
  });
  app.querySelectorAll("[data-screen]").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.dataset.screen;
      if (screener.filters.has(key)) screener.filters.delete(key);
      else screener.filters.add(key);
      button.setAttribute("aria-pressed", screener.filters.has(key));
      drawScreener(all);
    });
  });
  // A first click shows the useful end: cheapest PE and PBV, soonest report, A to Z, otherwise highest first
  const lowFirst = new Set(["ticker", "sector", "pe", "pbv", "report"]);
  app.querySelectorAll(".sortbutton").forEach((button) => {
    button.addEventListener("click", () => {
      const key = button.closest("th").dataset.sort;
      screener.direction = screener.sort === key ? -screener.direction : lowFirst.has(key) ? 1 : -1;
      screener.sort = key;
      drawScreener(all);
    });
  });
  drawScreener(all);
}

function renderResults(results) {
  const backtest = results.backtest || {};
  const tested = results.backtest_at ? `Tested ${esc(results.backtest_at)}, on up to 10 years of prices. ` : "";
  const newest = results.track_record.slice().reverse();
  const shown = showAllRecord ? newest : newest.slice(0, RECORD_ROWS);
  const viewAll =
    newest.length > RECORD_ROWS && !showAllRecord
      ? `<p class="note pad">Showing ${RECORD_ROWS} of ${newest.length.toLocaleString("en-US")}.
          <button type="button" class="textbutton" data-view-all>View all</button></p>`
      : "";
  const record = newest.length
    ? `<table><thead><tr><th>Picked</th><th>Stock</th><th>Play</th><th class="n">Entry</th><th>Outcome</th><th class="n">Return</th></tr></thead>
        <tbody>${shown
          .map(
            (r) => `<tr><td>${esc(r.picked_on)}</td><td class="tk">${esc(r.ticker)}</td><td>${tag(r.kind)}</td>
              <td class="n">${price(r.entry)}</td><td>${esc(r.outcome)}</td><td class="n">${signedPct(r.return)}</td></tr>`,
          )
          .join("")}</tbody></table>${viewAll}`
    : `<p class="note pad">Picks are saved each day, and their real outcomes will appear here.</p>`;
  const reasons = [...new Set(results.skipped.map((s) => s.reason))];
  const skipped = results.skipped.length
    ? `<p class="note">Left out of the latest run, ${results.skipped.length} stocks. ${reasons
        .map((reason) => `${esc(reason)}: ${results.skipped.filter((s) => s.reason === reason).map((s) => esc(s.ticker)).join(", ")}.`)
        .join(" ")}</p>`
    : "";

  app.innerHTML = `<h1>Results</h1>
    <p class="sub">How each kind of signal did in past data, and how real picks turned out.</p>
    <div class="grid">
      <section class="panel flat full"><h2>Backtest, after costs${help("Backtest")}</h2>
        <table><thead><tr><th>Signal</th><th class="n">Trades</th><th class="n">Winners</th><th class="n">Average</th><th class="n">Worst drawdown</th></tr></thead>
        <tbody>${resultRow("Short term", backtest.short)}${resultRow("Pair trade, buying the cheap stock only", backtest.pair)}
        ${resultRow("Momentum, per month held", backtest.momentum)}
        <tr><td>Long term, value and quality</td><td colspan="4">Not backtested: free data has too little financial history</td></tr></tbody></table>
        <p class="note pad">${tested}The stock list is today's index members, which flatters past results because
        companies that collapsed aren't in it. Drawdown compounds each month's average trade. Past results don't predict future ones.</p>
      </section>
      ${equityPanel(backtest.equity)}
      ${regimePanels(results.regime, backtest.regimes)}
      ${marketTypePanels(results.market_type, backtest.market_types)}
      ${calibrationPanel(backtest.calibration)}
      ${modelCheckPanel(results.models)}
      ${diffusionCheckPanel(results.diffusion)}
      <section class="panel flat full"><h2>Track record of real picks</h2>${recordSummary(results.track_record)}${record}</section>
    </div>${skipped}`;
  app.querySelector("[data-view-all]")?.addEventListener("click", () => {
    showAllRecord = true;
    renderResults(results);
  });
  regimeData = results.regime;
  marketTypeData = results.market_type;
  equityData = backtest.equity;
  drawCharts();
}

// Green for a gain, orange for a loss, so the page reads at a glance
const gainLoss = (value) => `<span class="${value > 0 ? "up" : value < 0 ? "down" : ""}">${signedPct(value)}</span>`;
const rupiahChange = (value) =>
  missing(value)
    ? DASH
    : `<span class="${value > 0 ? "up" : value < 0 ? "down" : ""}">${value > 0 ? "+" : value < 0 ? "−" : ""}Rp ${Math.round(Math.abs(value)).toLocaleString("en-US")}</span>`;
// Short form for a tile, such as -Rp 1.41m or +Rp 566k, so it fits on one line on a phone
const shortRupiahChange = (value) => {
  if (missing(value)) return DASH;
  const size = Math.abs(value);
  const amount = size >= 1e6 ? `${(size / 1e6).toFixed(2)}m` : `${Math.round(size / 1e3)}k`;
  return `<span class="${value > 0 ? "up" : value < 0 ? "down" : ""}">${value > 0 ? "+" : value < 0 ? "−" : ""}Rp ${amount}</span>`;
};
const PNL_KINDS = { all: "All picks", ...KINDS };

function pnlRow(g) {
  return `<tr><td>${esc(PNL_KINDS[g.kind] || g.kind)}</td><td class="n">${g.picks}</td><td class="n">${g.open}</td>
    <td class="n">${g.targets} / ${g.stops} / ${g.timeouts}</td><td class="n">${g.winners}</td>
    <td class="n">${gainLoss(g.closed_avg)}</td><td class="n">${gainLoss(g.open_avg)}</td><td class="n"><b>${gainLoss(g.avg)}</b></td>
    <td class="n">${signedPct(g.index_avg)}</td><td class="n">${rupiahChange(g.rupiah)}</td></tr>`;
}

// Reads the two-by-two table out loud: what the exits cost, then what the signal adds
function shortVerdict(short) {
  const gap = (value) => `${Math.abs(value * 100).toFixed(1)} points`;
  const exits = short.avg_return - short.held.avg_return;
  const signal = short.held.avg_return - short.any_day_held.avg_return;
  const tested = short.avg_return > 0 ? "The rule made money in past data, so the real picks may be a rough patch." : "The rule lost money in past data too, so this isn't only bad luck.";
  const exitWords = exits < 0 ? `Its stop and target cost ${gap(exits)} a trade` : `Its stop and target added ${gap(exits)} a trade`;
  const signalWords = signal > 0 ? `the signal itself added ${gap(signal)} over buying on any day` : `the signal itself added nothing over buying on any day`;
  const caution =
    exits < 0 && short.held.win_rate < 0.5
      ? ` Dropping them isn't a fix on its own: only ${pct(short.held.win_rate, 0)} of those trades made money, so the average rests on a few big winners, and nothing would limit a fall.`
      : "";
  return `${tested} ${exitWords}, while ${signalWords}.${caution}`;
}

// Whether the short-term losses are bad luck or the rule itself: real picks, the backtest, and buying on any day
function shortCheckPanel(pnl, backtest) {
  const short = backtest && backtest.short;
  const real = pnl.groups.find((g) => g.kind === "short");
  const { held, any_day: any, any_day_held: anyHeld } = short || {};
  if (!real || !real.closed || [short, held, any, anyHeld].some((part) => !part || missing(part.avg_return))) return "";
  const row = (label, exits, without, trades) => `<tr><td>${label}<span class="nm">${trades.toLocaleString("en-US")} trades</span></td>
    <td class="n">${gainLoss(exits)}</td><td class="n">${gainLoss(without)}</td></tr>`;
  return `<section class="panel flat full"><h2>Are the short-term picks unlucky, or is the rule weak?${help("Any-day check")}</h2>
      <table class="shortcheck"><thead><tr><th>Average per trade, after fees</th><th class="n">With the stop and target</th><th class="n">Held 2 weeks without them</th></tr></thead><tbody>
        ${row("Real picks that ended", real.closed_avg, null, real.closed)}
        ${row("The rule in past data", short.avg_return, held.avg_return, short.trades)}
        ${row("Buying on any day in past data", any.avg_return, anyHeld.avg_return, any.trades)}
      </tbody></table>
      <p class="note pad">${shortVerdict(short)}</p>
      <p class="note pad">Real picks are bought at the top of the buy zone and the past ones at the next day's open, so the real ones start a little behind.
        ${real.closed} picks is also a small sample, and many of them overlapped in time.</p>
    </section>`;
}

const PNL_CSV = [
  ["Picked", "picked_on"], ["Ticker", "ticker"], ["Play", "kind"], ["Bought at", "entry"], ["Target", "target"], ["Stop", "stop"],
  ["Outcome", "outcome"], ["Ended or latest day", "exit_on"], ["Latest close", "latest_close"], ["Return after fees", "return"], ["IHSG, same days", "index_return"],
];

function pnlCsvRows(pnl) {
  const rows = pnl.closed.concat(pnl.open).sort((a, b) => a.picked_on.localeCompare(b.picked_on));
  return rows.map((r) => PNL_CSV.map(([, key]) => (key === "kind" ? KINDS[r.kind] : typeof r[key] === "number" ? rounded(r[key]) : r[key])));
}

function renderPnl(results) {
  const pnl = results.pnl;
  setNav("pnl");
  if (!pnl.groups.length) {
    app.innerHTML = `<h1>Profit and loss</h1><p class="note">Picks are saved each day, and their profit and loss will appear here.</p>`;
    return;
  }
  const all = pnl.groups[0];
  const stake = `Rp ${(pnl.stake / 1e6).toLocaleString("en-US")} million`;
  const ahead = missing(all.avg) || missing(all.index_avg) ? null : all.avg - all.index_avg;
  const openRows = pnl.open
    .map(
      (r) => `<tr><td>${esc(r.picked_on)}</td><td class="tk">${esc(r.ticker)}</td><td>${tag(r.kind)}</td>
        <td class="n">${price(r.entry)}</td><td class="n">${price(r.latest_close)}</td><td class="n">${gainLoss(r.return)}</td>
        <td class="n">${signedPct(r.index_return)}</td></tr>`,
    )
    .join("");
  const closedRows = pnl.closed
    .map(
      (r) => `<tr><td>${esc(r.picked_on)}</td><td class="tk">${esc(r.ticker)}</td><td>${tag(r.kind)}</td>
        <td>${esc(r.outcome)}</td><td>${esc(r.exit_on || DASH)}</td><td class="n">${gainLoss(r.return)}</td>
        <td class="n">${signedPct(r.index_return)}</td></tr>`,
    )
    .join("");
  app.innerHTML = `<h1>Profit and loss</h1>
    <p class="sub">How the app's real picks have done so far, after fees. Each pick is bought at the top of its buy zone,
      and open picks are valued at the latest close.</p>
    <div class="tiles">
      ${tile("Average per pick", gainLoss(all.avg), `${all.picks} picks since ${esc(pnl.closed.concat(pnl.open).map((r) => r.picked_on).sort()[0])}`)}
      ${tile(`With ${stake} in each`, shortRupiahChange(all.rupiah), `on Rp ${(all.staked / 1e6).toLocaleString("en-US")} million`)}
      ${tile("IHSG over the same days", signedPct(all.index_avg), ahead === null ? "No index data" : `Picks ${ahead >= 0 ? "ahead" : "behind"} by ${Math.abs(ahead * 100).toFixed(1)} points`)}
      ${tile("Making money", `${all.winners} of ${all.picks}`, "after fees")}
      ${tile("Still open", `${all.open}`, `${all.closed} closed`)}
    </div>
    <div class="grid">
      <section class="panel flat full"><h2>By play</h2>
        <table><thead><tr><th>Play</th><th class="n">Picks</th><th class="n">Open</th><th class="n">Target / stop / time</th>
          <th class="n">Up</th><th class="n">Closed avg</th><th class="n">Open avg</th><th class="n">All avg</th>
          <th class="n">IHSG</th><th class="n">Rp ${(pnl.stake / 1e6).toLocaleString("en-US")}m each</th></tr></thead>
        <tbody>${pnl.groups.map(pnlRow).join("")}</tbody></table>
        <p class="note pad">Up is how many picks are making money after fees. Each stock counts once per play until that pick ends, so a stock picked several days running isn't counted again.
          IHSG is the index's average move over each pick's own days, a fair yardstick for whether the picks beat simply holding the market.
          <button type="button" class="textbutton" id="pnl-csv">Download every pick as CSV</button></p>
      </section>
      ${shortCheckPanel(pnl, results.backtest)}
      <section class="panel flat full"><h2>Open picks, best first</h2>
        ${openRows ? `<table><thead><tr><th>Picked</th><th>Stock</th><th>Play</th><th class="n">Bought at</th><th class="n">Latest close</th>
          <th class="n">Now</th><th class="n">IHSG, same days</th></tr></thead><tbody>${openRows}</tbody></table>` : `<p class="note pad">No open picks.</p>`}
      </section>
      <section class="panel flat full"><h2>Closed picks, newest first</h2>
        ${closedRows ? `<table><thead><tr><th>Picked</th><th>Stock</th><th>Play</th><th>Outcome</th><th>Ended</th>
          <th class="n">Return</th><th class="n">IHSG, same days</th></tr></thead><tbody>${closedRows}</tbody></table>` : `<p class="note pad">No pick has ended yet.</p>`}
      </section>
    </div>
    <p class="note">These are the app's picks, not your own trades. A few weeks of picks in one kind of market says little about the long run.</p>`;
  app.querySelector("#pnl-csv").addEventListener("click", () => {
    downloadCsv("idx-picks.csv", PNL_CSV.map(([label]) => label), pnlCsvRows(pnl));
  });
}

function helpContent(key) {
  if (key.startsWith("topic:")) {
    const topic = helpTopics.find((item) => item.id === key.slice(6));
    return `<h4>${topic.title}</h4><p>${topic.intro}</p><a href="#/how/${topic.id}">Read the full explanation</a>`;
  }
  for (const topic of helpTopics) {
    const item = topic.items.find((entry) => entry.name === key);
    if (item) {
      return `<h4>${item.name}</h4><p>${item.means}</p><pre>${item.formula}</pre>
        <p><b>How to read it:</b> ${item.read}</p><p><b>Watch out:</b> ${item.caution}</p>
        <a href="#/how/${topic.id}">Read more</a>`;
    }
  }
  return "";
}

function hideHelp() {
  clearTimeout(helpTimer);
  helpBox.hidden = true;
}

function showHelp(button) {
  clearTimeout(helpTimer);
  const content = helpTopics.length ? helpContent(button.dataset.help) : "";
  if (!content) return;
  helpBox.innerHTML = content;
  helpBox.hidden = false;
  const gap = 8;
  const anchor = button.getBoundingClientRect();
  const box = helpBox.getBoundingClientRect();
  const left = Math.max(gap, Math.min(anchor.left, window.innerWidth - box.width - gap));
  const below = anchor.bottom + gap;
  const top = below + box.height <= window.innerHeight ? below : Math.max(gap, anchor.top - box.height - gap);
  helpBox.style.left = `${left}px`;
  helpBox.style.top = `${top}px`;
}

function hideHelpSoon() {
  clearTimeout(helpTimer);
  helpTimer = setTimeout(hideHelp, HELP_HIDE_DELAY);
}

const helpButton = (event) => event.target.closest?.(".help");

document.addEventListener("pointerover", (event) => {
  if (event.pointerType !== "touch" && helpButton(event)) showHelp(helpButton(event));
  else if (helpBox.contains(event.target)) clearTimeout(helpTimer);
});
document.addEventListener("pointerout", (event) => {
  if (event.pointerType !== "touch" && (helpButton(event) || helpBox.contains(event.target))) hideHelpSoon();
});
document.addEventListener("focusin", (event) => {
  if (helpButton(event)) showHelp(helpButton(event));
});
document.addEventListener("focusout", (event) => {
  if (helpButton(event)) hideHelpSoon();
});
document.addEventListener("click", (event) => {
  if (helpButton(event)) {
    event.stopPropagation();
    showHelp(helpButton(event));
  } else if (!helpBox.contains(event.target)) {
    hideHelp();
  }
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideHelp();
});
window.addEventListener("scroll", hideHelp, { passive: true });

// The page's final shape in flat grey, shown while data loads. No shimmer.
function placeholder() {
  const rows = Array.from({ length: 6 }, () => `<div class="sk sk-row"></div>`).join("");
  return `<div class="sk sk-title"></div><div class="sk sk-line"></div><div class="panel sk-panel">${rows}</div>`;
}

function loadError() {
  const when = lastDataDate ? ` The last data loaded was from ${esc(lastDataDate)}.` : "";
  return `<div class="empty">Couldn't load this page.${when}
    <button type="button" class="textbutton" data-retry>Retry</button></div>`;
}

async function route() {
  const hash = location.hash || "#/";
  hideHelp();
  if (!hash.startsWith("#/results")) showAllRecord = false;
  const waiting = setTimeout(() => {
    app.innerHTML = placeholder();
  }, LOADING_DELAY);
  try {
    if (!helpTopics.length) {
      settings = await getJson("/api/methods");
      helpTopics = methodTopics(settings);
    }
    const today = await getJson("/api/today");
    lastDataDate = today.data_date;
    showStatus(today);
    const match = hash.match(/^#\/stock\/(.+)$/);
    const how = hash.match(/^#\/how(?:\/(\w+))?$/);
    if (how) {
      setNav("how");
      renderMethods(app, await getJson("/api/methods"), how[1]);
    } else if (match) {
      setNav("");
      renderStock(await getJson(`/api/stock/${encodeURIComponent(match[1])}`), today);
    } else if (hash === "#/results") {
      setNav("results");
      renderResults(await getJson("/api/results"));
    } else if (hash === "#/pnl") {
      renderPnl(await getJson("/api/results"));
    } else if (hash === "#/stocks") {
      setNav("stocks");
      renderStocks(today);
    } else {
      setNav("today");
      renderToday(today);
    }
  } catch (error) {
    clearTimeout(waiting);
    app.innerHTML = loadError();
    app.querySelector("[data-retry]").addEventListener("click", route);
  }
  clearTimeout(waiting);
  window.scrollTo(0, 0);
}

refreshButton.addEventListener("click", async () => {
  refreshButton.disabled = true;
  refreshButton.textContent = "Refreshing…";
  await fetch("/api/refresh", { method: "POST" });
  pollRefresh();
});

// Light or dark: follows the device until the reader picks one, and the choice is remembered on this browser
const themeButton = document.getElementById("theme");
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");
const currentTheme = () => document.documentElement.dataset.theme || (systemDark.matches ? "dark" : "light");

function showThemeButton() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  themeButton.textContent = next === "dark" ? "Dark" : "Light";
  themeButton.setAttribute("aria-label", `Switch to the ${next} theme`);
}

themeButton.addEventListener("click", () => {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem("idx-theme", next);
  } catch (error) {
    // Private windows can block storage; the switch still works for this visit
  }
  showThemeButton();
  drawCharts();
});
systemDark.addEventListener("change", showThemeButton);
showThemeButton();

window.addEventListener("hashchange", route);
window.addEventListener("resize", drawCharts);
route();
