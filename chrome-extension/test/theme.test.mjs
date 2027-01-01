import assert from "node:assert/strict";
import test from "node:test";

import { otherTheme, themeAt } from "../theme.js";

const at = (day, hour) => new Date(2027, 0, day, hour, 30);

test("dark at night, light by day", () => {
  for (const [hour, theme] of [[6, "dark"], [7, "light"], [19, "light"], [20, "dark"], [23, "dark"]]) {
    assert.equal(themeAt(null, at(1, hour)), theme, `at ${hour}:30`);
  }
});

test("a choice holds until day and night change", () => {
  for (const [made, holds, over] of [[[1, 12], [1, 19], [1, 20]], [[1, 22], [2, 6], [2, 7]], [[1, 3], [1, 6], [1, 7]]]) {
    const before = themeAt(null, at(...made)), chosen = otherTheme(before, at(...made));
    assert.notEqual(chosen.value, before);
    assert.equal(themeAt(chosen, at(...holds)), chosen.value);
    assert.equal(themeAt(chosen, at(...over)), themeAt(null, at(...over)));
  }
});
