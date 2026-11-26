import assert from "node:assert/strict";
import { test } from "node:test";
import { add } from "../src/math.ts";

test("adds positive numbers", () => {
  assert.equal(add(2, 3), 5);
});

test("adds negative numbers", () => {
  assert.equal(add(-2, -3), -5);
});

test("adds a negative and a positive", () => {
  assert.equal(add(-2, 3), 1);
});