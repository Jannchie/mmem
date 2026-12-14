import assert from "node:assert/strict"
import { test } from "node:test"

import { isNewer } from "../src/update.ts"

test("only a later release counts as newer", () => {
  assert.equal(isNewer("0.1.2", "0.1.1"), true)
  assert.equal(isNewer("0.2.0", "0.1.9"), true)
  assert.equal(isNewer("1.0.0", "0.10.0"), true)
  assert.equal(isNewer("0.1.1", "0.1.1"), false)
  assert.equal(isNewer("0.1.0", "0.1.1"), false)
  assert.equal(isNewer("0.2.0-beta.1", "0.1.1"), false)
  assert.equal(isNewer("0.2.0", "0.2.0-beta.1"), true)
})
