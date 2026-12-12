import { describe, expect, it } from "vitest";
import {
  readResultsTarget,
  resultsTabUrl,
} from "../src/shared/results-tab";

describe("readResultsTarget", () => {
  it("reads the page tab and the initial query", () => {
    expect(
      readResultsTarget("?tabId=42&query=%E5%A6%82%E6%9E%9C"),
    ).toEqual({ tabId: 42, query: "如果" });
  });

  it("opens idle when the query is missing or blank", () => {
    expect(readResultsTarget("?tabId=42")).toEqual({ tabId: 42, query: "" });
    expect(readResultsTarget("?tabId=42&query=%20%20")).toEqual({
      tabId: 42,
      query: "",
    });
  });

  it("falls back to a normal panel without a valid tab", () => {
    expect(readResultsTarget("")).toEqual({ tabId: null, query: "" });
    expect(readResultsTarget("?tabId=abc")).toEqual({
      tabId: null,
      query: "",
    });
    expect(readResultsTarget("?tabId=-1")).toEqual({
      tabId: null,
      query: "",
    });
  });
});

describe("resultsTabUrl", () => {
  it("pins the page tab and trims the query", () => {
    const url = new URL(
      resultsTabUrl({
        baseUrl: "moz-extension://test/sidepanel.html",
        tabId: 7,
        query: "  線  ",
      }),
    );

    expect(url.pathname).toBe("/sidepanel.html");
    expect(url.searchParams.get("tabId")).toBe("7");
    expect(url.searchParams.get("query")).toBe("線");
  });

  it("leaves the query out when there is nothing to search", () => {
    const url = new URL(
      resultsTabUrl({
        baseUrl: "moz-extension://test/sidepanel.html",
        tabId: 7,
        query: "",
      }),
    );

    expect(url.searchParams.has("query")).toBe(false);
  });
});
