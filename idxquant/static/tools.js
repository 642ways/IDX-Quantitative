// Small helpers that don't draw anything: the CSV download and the watchlist kept in this browser.

const WATCH_KEY = "idx-watchlist";
let watchedHere = null; // Read once, then kept here too, so it still works when storage is blocked

function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  // Text starting like this would run as a formula when a spreadsheet opens the file
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvText(header, rows) {
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

function downloadCsv(name, header, rows) {
  // The mark at the start tells Excel the file is UTF-8
  const url = URL.createObjectURL(new Blob(["\ufeff", csvText(header, rows)], { type: "text/csv" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function watchedStocks() {
  if (watchedHere) return watchedHere;
  try {
    const saved = JSON.parse(localStorage.getItem(WATCH_KEY));
    watchedHere = Array.isArray(saved) ? saved.filter((ticker) => typeof ticker === "string") : [];
  } catch (error) {
    watchedHere = [];
  }
  return watchedHere;
}

// Adds or removes a stock, and returns whether it's watched now
function toggleWatched(ticker) {
  const watched = watchedStocks().includes(ticker);
  watchedHere = watched ? watchedHere.filter((other) => other !== ticker) : [...watchedHere, ticker];
  try {
    localStorage.setItem(WATCH_KEY, JSON.stringify(watchedHere));
  } catch (error) {
    // Private windows can block storage; the list still works for this visit
  }
  return !watched;
}
