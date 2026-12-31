// The browser helpers that don't need a page. Run with: node --test tests/tools.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

function load(localStorage) {
  const context = vm.createContext({ localStorage });
  vm.runInContext(readFileSync(new URL("../idxquant/static/tools.js", import.meta.url), "utf8"), context);
  return context;
}

function memory(start = {}) {
  const data = { ...start };
  return { data, getItem: (key) => data[key] ?? null, setItem: (key, value) => { data[key] = value; } };
}

const list = (value) => JSON.parse(JSON.stringify(value)); // Arrays from the other context aren't "strictly" equal

test("CSV has one line per row, with blanks for missing values", () => {
  const { csvText } = load(memory());
  assert.equal(csvText(["Ticker", "PE"], [["ASII", 6.8], ["GOTO", null], ["BBCA", undefined]]), "Ticker,PE\r\nASII,6.8\r\nGOTO,\r\nBBCA,");
});

test("CSV quotes commas, quotes and line breaks", () => {
  const { csvText } = load(memory());
  assert.equal(csvText(["Name"], [['Bank "A", Tbk'], ["two\nlines"]]), 'Name\r\n"Bank ""A"", Tbk"\r\n"two\nlines"');
});

test("CSV text that a spreadsheet would run as a formula is made plain, but negative numbers stay numbers", () => {
  const { csvText } = load(memory());
  assert.equal(csvText(["A", "B"], [["=SUM(1)", -0.04]]), "A,B\r\n'=SUM(1),-0.04");
});

test("watching a stock is remembered in the browser, and a second press stops it", () => {
  const storage = memory();
  const { toggleWatched, watchedStocks } = load(storage);
  assert.equal(toggleWatched("ASII"), true);
  toggleWatched("BBCA");
  assert.deepEqual(list(watchedStocks()), ["ASII", "BBCA"]);
  assert.deepEqual(list(load(storage).watchedStocks()), ["ASII", "BBCA"]);
  assert.equal(toggleWatched("ASII"), false);
  assert.deepEqual(list(watchedStocks()), ["BBCA"]);
});

test("damaged or blocked storage gives a watchlist that still works for this visit", () => {
  assert.deepEqual(list(load(memory({ "idx-watchlist": "{oops" })).watchedStocks()), []);
  assert.deepEqual(list(load(memory({ "idx-watchlist": '{"a":1}' })).watchedStocks()), []);
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  const { toggleWatched, watchedStocks } = load(blocked);
  assert.equal(toggleWatched("ASII"), true);
  assert.deepEqual(list(watchedStocks()), ["ASII"]);
});
